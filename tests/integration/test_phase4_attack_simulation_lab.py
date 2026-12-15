"""Phase 4: Attack Simulation Lab Comprehensive Integration Tests.

Tests every required attack scenario strictly on isolated copies (sim_*) against
the real verification implementation, verifying original vault immutability,
source & uploaded-video scoping, SHA-256 / chain / checkpoint diffs, incident generation,
honesty on unviolated edge cases, and clean simulation reset.
"""

from __future__ import annotations

import base64
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import create_app
from app.security.signing import verify_checkpoint_signature_with_public_key


def _make_video(path: Path, *, num_frames: int = 24, fps: float = 12.0) -> Path:
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(path), fourcc, fps, (320, 240))
    assert writer.isOpened()
    try:
        for i in range(num_frames):
            frame = np.zeros((240, 320, 3), dtype=np.uint8)
            frame[:, :] = (25 + (i * 5) % 80, 45, 75 + (i * 3) % 80)
            cv2.circle(frame, (40 + (i * 10) % 240, 120), 22, (0, 220, 255), -1)
            cv2.putText(frame, f"LAB #{i + 1:02d}", (16, 42), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2)
            writer.write(frame)
    finally:
        writer.release()
    return path


def _make_jpeg_bytes(label: str) -> bytes:
    img = np.zeros((160, 220, 3), dtype=np.uint8)
    img[:, :] = (30, 80, 130)
    cv2.putText(img, label, (14, 86), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    assert ok
    return bytes(buf)


def _wait_upload_done(client: TestClient, job_id: str, timeout: float = 20.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"/api/videos/jobs/{job_id}")
        assert r.status_code == 200
        data = r.json()
        if data["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
            return data
        time.sleep(0.05)
    raise TimeoutError(f"Upload job {job_id} did not finish")


def test_phase4_all_seven_attacks_upload_scope_vault_immutability_and_reset(tmp_path: Path) -> None:
    db_path = tmp_path / "phase4_upload.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"
    avi_path = _make_video(tmp_path / "attack_lab_clip.avi", num_frames=22, fps=11.0)

    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    with TestClient(app) as client:
        # 1. Create an uploaded video baseline with >= 18 frames so Ed25519 checkpoint #1 exists
        with open(avi_path, "rb") as f:
            up = client.post("/api/videos/upload", files={"file": ("attack_lab_clip.avi", f, "video/x-msvideo")})
        assert up.status_code == 200
        upload_id = up.json()["upload_id"]

        analyze = client.post(
            f"/api/videos/{upload_id}/analyze",
            json={"mode": "create_baseline", "extract_fps": 11.0, "max_frames": 18, "reset_existing": True},
        )
        assert analyze.status_code == 200
        job_done = _wait_upload_done(client, analyze.json()["job_id"])
        assert job_done["status"] == "COMPLETED"
        assert job_done["checkpoints_created"] >= 1

        prod_records_snapshot = app.state.ctx.db.get_production_records()
        prod_checkpoints_snapshot = app.state.ctx.db.get_production_checkpoints()
        prod_frame6_bytes = app.state.ctx.db.read_production_frame_bytes(6)
        pub_pem = client.get("/api/checkpoints/public-key").json()["public_key_pem"]
        assert len(prod_records_snapshot) >= 16
        assert len(prod_checkpoints_snapshot) >= 1
        assert prod_frame6_bytes is not None

        # Test all 7 required Phase 4 attacks scoped to the uploaded video session
        attacks = [
            # (tamper_type, payload_extra, expected_violation, assert_fn)
            ("pixel_manipulation", {"target_frame_id": 6}, "FRAME_HASH_MISMATCH"),
            ("delete_frames", {"target_frame_id": 8}, "DELETED_RECORD"),
            ("insert_fake_frame", {"target_frame_id": 5}, "INSERTED_FAKE_FRAME"),
            ("swap_frames", {"target_frame_id": 3, "swap_with_frame_id": 4}, "REORDERED_RECORD"),
            ("replay_old_footage", {"target_frame_id": 2}, "REPLAY_ATTACK_DETECTED"),
            ("chain_alteration", {"target_frame_id": 7}, "CHAIN_HASH_MISMATCH"),
            ("smart_chain_forgery", {"target_frame_id": 6}, "SMART_CHAIN_FORGERY"),
            ("checkpoint_alteration", {"details": {"field": "chain_head"}}, "CHECKPOINT_SIGNATURE_INVALID"),
            ("checkpoint_alteration", {"details": {"field": "signature_hex"}}, "CHECKPOINT_SIGNATURE_INVALID"),
        ]

        for attack_type, extra, expected_violation in attacks:
            sim_resp = client.post(
                "/api/tamper/simulate",
                json={
                    "tamper_type": attack_type,
                    "upload_id": upload_id,
                    "fresh_snapshot": True,
                    **extra,
                },
            )
            assert sim_resp.status_code == 200, f"{attack_type} failed: {sim_resp.text}"
            body = sim_resp.json()

            # Real verification failure & forensic explanation
            ver = body["verification"]
            assert ver["is_valid"] is False, f"{attack_type} unexpectedly passed verification!"
            assert ver["status"] == "COMPROMISED"
            vtypes = {v["violation_type"] for v in ver["violations"]}
            assert expected_violation in vtypes, f"{attack_type}: expected {expected_violation}, got {vtypes}"
            assert body["snapshot_available"] is True
            assert len(body["incident_ids"]) >= 1
            assert len(body["execution_timeline"]) == 6
            assert body["execution_timeline"][4]["status"] == "error"

            diff = body["forensic_diff"]
            assert diff is not None
            assert diff["failure_explanation"]

            if attack_type == "pixel_manipulation":
                assert diff["hashes_match"] is False
                assert diff["original_sha256"] != diff["recomputed_sha256"]
                assert diff["original_image_url"] and diff["simulated_image_url"]
                # Verify image URLs serve distinct bytes with no-store header
                r_orig = client.get(diff["original_image_url"])
                r_sim = client.get(diff["simulated_image_url"])
                assert r_orig.status_code == 200 and r_sim.status_code == 200
                assert r_orig.content != r_sim.content
                assert "no-store" in r_sim.headers.get("cache-control", "").lower()

            elif attack_type == "delete_frames":
                assert diff["simulated_missing"] is True
                assert diff["recomputed_sha256"] is None

            elif attack_type == "insert_fake_frame":
                assert diff["original_missing"] is True
                assert diff["simulated_missing"] is False
                assert diff["simulated_image_url"] is not None

            elif attack_type == "chain_alteration":
                assert diff["hashes_match"] is True
                assert diff["chain_links_match"] is False
                assert diff["original_chain_hash"] != diff["simulated_chain_hash"]

            elif attack_type == "checkpoint_alteration":
                assert ver["signatures_valid"] is False
                assert diff["original_checkpoint"] is not None
                assert diff["altered_checkpoint"] is not None
                assert diff["original_checkpoint"] != diff["altered_checkpoint"]

            # CRITICAL VAULT INVARIANT: Production frames, records, and signed checkpoints are NEVER modified!
            assert app.state.ctx.db.get_production_records() == prod_records_snapshot
            assert app.state.ctx.db.get_production_checkpoints() == prod_checkpoints_snapshot
            assert app.state.ctx.db.read_production_frame_bytes(6) == prod_frame6_bytes
            for prod_cp in app.state.ctx.db.get_production_checkpoints():
                ok_sig, _ = verify_checkpoint_signature_with_public_key(prod_cp, pub_pem)
                assert ok_sig is True

            # Reset discards isolated sim_* copy and restores clean INTACT state
            rst = client.post("/api/tamper/reset", json={"clear_all": False})
            assert rst.status_code == 200
            assert rst.json()["reset_mode"] == "restore_snapshot"
            assert rst.json()["integrity_status"] == "INTACT"
            assert rst.json()["verification"]["is_valid"] is True

        # Global verify & checkpoints still pass cleanly after all simulations & resets
        assert client.post("/api/verify", json={}).json()["is_valid"] is True
        cp_check = client.get("/api/checkpoints").json()
        assert cp_check["all_signatures_valid"] is True
        assert cp_check["all_chain_heads_consistent"] is True


def test_phase4_mobile_source_scoping_and_honest_unviolated_case(tmp_path: Path) -> None:
    """Test source_id scoping with live mobile source AND verify backend honesty when no violation triggers."""
    app = create_app(db_path=tmp_path / "phase4_mobile.db", keys_dir=tmp_path / "keys")
    with TestClient(app) as client:
        sess = client.post("/api/devices/pairing-session", json={"device_name": "Phone Attack Target"}).json()
        pair = client.post(
            f"/api/devices/pairing-session/{sess['token']}/pair",
            json={"device_name": "Phone Attack Target", "camera_facing": "environment"},
        ).json()
        dev_id = pair["device_id"]
        src_id = pair["source_id"]
        sid = pair["session_id"]
        rec_tok = pair["reconnect_token"]

        for seq in range(1, 6):
            raw = _make_jpeg_bytes(f"SRC-{seq}")
            r = client.post(
                f"/api/devices/{dev_id}/frames",
                json={
                    "image_base64": base64.b64encode(raw).decode("ascii"),
                    "session_id": sid,
                    "device_id": dev_id,
                    "reconnect_token": rec_tok,
                    "client_seq": seq,
                    "fps": 2.0,
                },
            )
            assert r.status_code == 200

        incidents_before = client.get("/api/incidents").json()["total"]

        # 1. Source-scoped pixel modification fails verification & creates incident
        sim_pix = client.post(
            "/api/tamper/simulate",
            json={
                "tamper_type": "pixel_manipulation",
                "source_id": src_id,
                "target_frame_id": 3,
                "fresh_snapshot": True,
            },
        )
        assert sim_pix.status_code == 200
        assert sim_pix.json()["verification"]["is_valid"] is False
        assert sim_pix.json()["source_id"] == src_id
        assert len(sim_pix.json()["incident_ids"]) >= 1

        # 2. Honesty rule: deleting the uncheckpointed final trailing frame (#5 of 5 with 0 checkpoints)
        #    cannot be detected without downstream frames or checkpoints -> backend returns is_valid=True,
        #    and endpoint MUST NOT falsely claim tampering was detected or log fake incidents.
        sim_tail = client.post(
            "/api/tamper/simulate",
            json={
                "tamper_type": "delete_frames",
                "source_id": src_id,
                "target_frame_id": 5,
                "fresh_snapshot": True,
            },
        )
        assert sim_tail.status_code == 200
        tail_body = sim_tail.json()
        assert tail_body["verification"]["is_valid"] is True
        assert tail_body["verification"]["status"] == "INTACT"
        assert tail_body["incident_ids"] == []
        assert tail_body["execution_timeline"][4]["title"] == "No Violation Detected"

        # Checkpoint alteration on a 5-frame stream without checkpoints rejects cleanly with 409
        sim_no_cp = client.post(
            "/api/tamper/simulate",
            json={
                "tamper_type": "checkpoint_alteration",
                "source_id": src_id,
                "fresh_snapshot": True,
            },
        )
        assert sim_no_cp.status_code == 409

        # Reset restores pristine mobile source chain
        rst = client.post("/api/tamper/reset", json={"clear_all": False})
        assert rst.status_code == 200
        assert client.post(f"/api/sources/{src_id}/verify").json()["is_valid"] is True
        # No extra incident was added by the unviolated tail check
        assert client.get("/api/incidents").json()["total"] == incidents_before + len(sim_pix.json()["incident_ids"])
