"""Integration tests for the simplified FrameSeal guided verification workflow (TESTS 1–8)."""

from __future__ import annotations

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


def _make_test_video(dest: Path, *, num_frames: int = 20, fps: float = 10.0, alter_frame: int | None = None) -> Path:
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(dest), fourcc, fps, (320, 240))
    assert writer.isOpened(), "Failed to create sample OpenCV video"
    try:
        for i in range(num_frames):
            frame = np.zeros((240, 320, 3), dtype=np.uint8)
            frame[:, :] = (20 + (i * 4) % 80, 32 + (i * 3) % 80, 48)
            x = (i * 10) % 240
            cv2.rectangle(frame, (x, 80), (x + 60, 150), (25, 220, 255), -1)
            if alter_frame is not None and i == alter_frame:
                # Draw a high-contrast tampering patch on the target frame
                cv2.rectangle(frame, (10, 10), (300, 220), (0, 0, 255), -1)
            cv2.putText(
                frame,
                f"FS #{i + 1:02d}",
                (16, 42),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.8,
                (255, 255, 255),
                2,
            )
            writer.write(frame)
    finally:
        writer.release()
    return dest


def _wait_for_job(client: TestClient, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"/api/videos/jobs/{job_id}")
        assert r.status_code == 200
        data = r.json()
        if data["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
            return data
        time.sleep(0.05)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout}s")


def test_guided_workflow_tests_1_through_8(tmp_path: Path) -> None:
    app = create_app(
        db_path=tmp_path / "guided.db",
        keys_dir=tmp_path / "keys",
        uploads_dir=tmp_path / "uploads",
    )

    orig_video = _make_test_video(tmp_path / "orig.avi", num_frames=20, fps=10.0)
    tampered_video = _make_test_video(tmp_path / "tampered.avi", num_frames=20, fps=10.0, alter_frame=4)

    with TestClient(app) as client:
        # ------------------------------------------------------------------
        # TEST 1: Upload a video without a trusted reference -> AUTHENTICITY_UNVERIFIED
        # ------------------------------------------------------------------
        with open(orig_video, "rb") as f:
            up1 = client.post("/api/videos/upload", files={"file": ("orig.avi", f, "video/x-msvideo")})
        assert up1.status_code == 200
        upload_id_1 = up1.json()["upload_id"]

        start_unref = client.post(
            f"/api/videos/{upload_id_1}/analyze",
            json={"mode": "verify_reference", "extract_fps": 10.0, "max_frames": 20},
        )
        assert start_unref.status_code == 200
        job_unref = _wait_for_job(client, start_unref.json()["job_id"])
        assert job_unref["status"] == "COMPLETED"
        assert job_unref["result"]["verdict"] == "AUTHENTICITY_UNVERIFIED"
        assert job_unref["result"]["reference_id"] is None

        start_inspect = client.post(
            f"/api/videos/{upload_id_1}/analyze",
            json={"mode": "inspect_unreferenced", "extract_fps": 10.0, "max_frames": 20},
        )
        assert start_inspect.status_code == 200
        job_inspect = _wait_for_job(client, start_inspect.json()["job_id"])
        assert job_inspect["status"] == "COMPLETED"
        assert job_inspect["result"]["verdict"] == "AUTHENTICITY_UNVERIFIED"

        # ------------------------------------------------------------------
        # TEST 2: Create a baseline (>=15 frames -> CP #1) and verify it -> INTEGRITY_VERIFIED
        # ------------------------------------------------------------------
        start_base = client.post(
            f"/api/videos/{upload_id_1}/analyze",
            json={"mode": "create_baseline", "extract_fps": 10.0, "max_frames": 20, "reset_existing": True},
        )
        assert start_base.status_code == 200
        job_base = _wait_for_job(client, start_base.json()["job_id"])
        assert job_base["status"] == "COMPLETED"
        res_base = job_base["result"]
        assert res_base["verdict"] == "INTEGRITY_VERIFIED"
        assert res_base["total_frames"] >= 16
        assert res_base["verified_frames"] == res_base["total_frames"]
        assert res_base["checkpoints_verified"] >= 1
        ref_id = res_base["reference_id"]
        assert ref_id

        # Confirm trusted reference & verification history endpoints populated
        refs_resp = client.get("/api/references")
        assert refs_resp.status_code == 200
        assert refs_resp.json()["total"] >= 1

        hist_resp = client.get("/api/verifications/history")
        assert hist_resp.status_code == 200
        assert hist_resp.json()["total"] >= 3

        # Confirm lightweight thumbnail endpoint serves JPEG cleanly
        thumb_resp = client.get("/api/frames/1/thumbnail")
        assert thumb_resp.status_code == 200
        assert thumb_resp.headers["content-type"] == "image/jpeg"
        assert len(thumb_resp.content) > 100

        # Verify against the trusted reference -> INTEGRITY_VERIFIED
        start_ver = client.post(
            f"/api/videos/{upload_id_1}/analyze",
            json={"mode": "verify_reference", "reference_id": ref_id},
        )
        assert start_ver.status_code == 200
        job_ver = _wait_for_job(client, start_ver.json()["job_id"])
        assert job_ver["result"]["verdict"] == "INTEGRITY_VERIFIED"
        assert job_ver["result"]["verification_percent"] == 100.0

        # ------------------------------------------------------------------
        # TEST 3: Modify one frame (isolated copy AND modified video upload) -> TAMPERING_DETECTED
        # ------------------------------------------------------------------
        sim_mod = client.post(
            "/api/tamper/simulate",
            json={"tamper_type": "erase_object", "target_frame_id": 5},
        )
        assert sim_mod.status_code == 200
        assert sim_mod.json()["verification"]["is_valid"] is False
        assert sim_mod.json()["verification"]["first_compromised_frame_id"] == 5

        cmp_resp = client.get("/api/frames/5/compare")
        assert cmp_resp.status_code == 200
        cmp_data = cmp_resp.json()
        assert cmp_data["bytes_identical"] is False
        assert cmp_data["mismatch_reason"] is not None
        assert cmp_data["previous_hash"] is not None
        assert cmp_data["chain_hash"] is not None

        # Reset isolated copy and verify original vault was untouched
        reset1 = client.post("/api/tamper/reset", json={"clear_all": False})
        assert reset1.status_code == 200
        assert reset1.json()["integrity_status"] == "INTACT"

        # Upload a tampered candidate video and verify against trusted reference
        with open(tampered_video, "rb") as f:
            up2 = client.post("/api/videos/upload", files={"file": ("tampered.avi", f, "video/x-msvideo")})
        assert up2.status_code == 200
        upload_id_2 = up2.json()["upload_id"]

        start_cand = client.post(
            f"/api/videos/{upload_id_2}/analyze",
            json={"mode": "verify_reference", "reference_id": ref_id},
        )
        assert start_cand.status_code == 200
        job_cand = _wait_for_job(client, start_cand.json()["job_id"])
        assert job_cand["result"]["verdict"] == "TAMPERING_DETECTED"
        assert job_cand["result"]["first_affected_frame"] == 5
        assert job_cand["result"]["affected_frames"] >= 1
        assert "hash mismatch" in job_cand["result"]["reason"].lower()

        # Reset isolated overlay created during candidate comparison
        assert client.post("/api/tamper/reset", json={"clear_all": False}).status_code == 200

        # ------------------------------------------------------------------
        # TEST 4: Remove or reorder a frame in isolated test copy -> exact failure reason
        # ------------------------------------------------------------------
        sim_del = client.post(
            "/api/tamper/simulate",
            json={"tamper_type": "delete_frames", "target_frame_id": 6},
        )
        assert sim_del.status_code == 200
        del_vtypes = {v["violation_type"] for v in sim_del.json()["verification"]["violations"]}
        assert "DELETED_RECORD" in del_vtypes
        assert client.post("/api/tamper/reset", json={"clear_all": False}).status_code == 200

        sim_swap = client.post(
            "/api/tamper/simulate",
            json={"tamper_type": "swap_frames", "target_frame_id": 4, "swap_with_frame_id": 5},
        )
        assert sim_swap.status_code == 200
        swap_vtypes = {v["violation_type"] for v in sim_swap.json()["verification"]["violations"]}
        assert "REORDERED_RECORD" in swap_vtypes
        assert client.post("/api/tamper/reset", json={"clear_all": False}).status_code == 200

        # ------------------------------------------------------------------
        # TEST 5: Verify a valid signed checkpoint -> valid
        # ------------------------------------------------------------------
        cp_ok = client.post("/api/checkpoints/verify")
        assert cp_ok.status_code == 200
        cp_ok_data = cp_ok.json()
        assert cp_ok_data["total_checkpoints"] >= 1
        assert cp_ok_data["is_valid"] is True
        assert cp_ok_data["all_signatures_valid"] is True
        assert cp_ok_data["all_chain_heads_consistent"] is True

        # ------------------------------------------------------------------
        # TEST 6: Alter checkpoint signature/data -> checkpoint verification failure + auto incident
        # ------------------------------------------------------------------
        ctx = app.state.ctx
        ctx.db.ensure_simulation_copy()
        with ctx.db._connect() as conn:
            conn.execute(
                "UPDATE sim_signed_checkpoints SET signature_hex = ? WHERE checkpoint_number = 1",
                ("00" * 64,),
            )
            ctx.db._set_state_value(conn, "tamper_active", "1")
            conn.commit()

        cp_bad = client.post("/api/checkpoints/verify")
        assert cp_bad.status_code == 200
        cp_bad_data = cp_bad.json()
        assert cp_bad_data["is_valid"] is False
        assert cp_bad_data["all_signatures_valid"] is False

        incs_after_cp = client.get("/api/incidents").json()["incidents"]
        assert any(i["incident_type"] == "CHECKPOINT_SIGNATURE_INVALID" for i in incs_after_cp)
        assert client.post("/api/tamper/reset", json={"clear_all": False}).status_code == 200

        # ------------------------------------------------------------------
        # TEST 7: Live monitoring start, capture, clean stop (NO false stream-cut incident)
        # ------------------------------------------------------------------
        assert client.post("/api/tamper/reset", json={"clear_all": True}).status_code == 200
        st_start = client.post(
            "/api/stream/start",
            json={"source": "synthetic", "fps": 5.0, "reset_existing": True},
        )
        assert st_start.status_code == 200
        time.sleep(0.8)
        st_stop = client.post("/api/stream/stop", json={})
        assert st_stop.status_code == 200
        assert st_stop.json()["frames_captured"] >= 2

        ver_live = client.post("/api/verify", json={})
        assert ver_live.status_code == 200
        assert ver_live.json()["is_valid"] is True

        # Confirm clean manual stop did NOT log a STREAM_INTERRUPTED incident
        incs_clean = client.get("/api/incidents").json()["incidents"]
        assert not any(i["incident_type"] in ("STREAM_INTERRUPTED", "STREAM_CUT_DETECTED") for i in incs_clean)

        # ------------------------------------------------------------------
        # TEST 8: Unexpected live stream interruption -> STREAM_INTERRUPTED incident generated
        # ------------------------------------------------------------------
        ctx.capture._handle_stream_error("Simulated unexpected camera disconnect")
        incs_cut = client.get("/api/incidents").json()["incidents"]
        assert any(i["incident_type"] == "STREAM_INTERRUPTED" for i in incs_cut)
        status_cut = client.get("/api/stream/status").json()
        assert status_cut["heartbeat_ok"] is False
