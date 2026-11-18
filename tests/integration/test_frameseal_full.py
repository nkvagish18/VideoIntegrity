"""Comprehensive integration tests for FrameSeal v2.0 (FS1-LINK, Ed25519 checkpoints,
video upload & extraction, 7 attack scenarios, cropping, authenticity assessment, persistence).
"""

from __future__ import annotations

import time
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.main import create_app
from app.services.hashing import compute_dhash, compute_frame_hash, compute_fs1_chain_hash


def _create_sample_video(dest: Path, num_frames: int = 36, fps: float = 12.0) -> Path:
    """Create a real playable AVI/MP4 video file with OpenCV containing distinct animated frames."""
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(dest), fourcc, fps, (320, 240))
    assert writer.isOpened(), "Failed to initialize OpenCV VideoWriter"
    try:
        for i in range(num_frames):
            frame = np.zeros((240, 320, 3), dtype=np.uint8)
            frame[:, :] = (20 + (i * 4) % 100, 30 + (i * 3) % 80, 45)
            x = (i * 8) % 240
            cv2.rectangle(frame, (x, 90), (x + 60, 150), (0, 220, 255), -1)
            cv2.putText(
                frame,
                f"FRAME {i + 1:03d}",
                (20, 50),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.8,
                (255, 255, 255),
                2,
            )
            writer.write(frame)
    finally:
        writer.release()
    return dest


def test_frameseal_upload_checkpoints_seven_attacks_cropping_and_assessment(tmp_path: Path) -> None:
    db_path = tmp_path / "frameseal.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"

    sample_video = _create_sample_video(tmp_path / "demo_evidence.avi", num_frames=40, fps=10.0)
    unsealed_video = _create_sample_video(tmp_path / "unsealed_clip.avi", num_frames=16, fps=10.0)

    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)

    with TestClient(app) as client:
        # 1. Public key identity exposed cleanly (private key NEVER exposed)
        r_pk = client.get("/api/checkpoints/public-key")
        assert r_pk.status_code == 200
        pk_data = r_pk.json()
        assert pk_data["algorithm"] == "Ed25519"
        assert "BEGIN PUBLIC KEY" in pk_data["public_key_pem"]
        assert "PRIVATE" not in str(pk_data)
        fp_initial = pk_data["public_key_fingerprint"]

        # 2. Upload real video via multipart streaming endpoint
        with open(sample_video, "rb") as f:
            r_up = client.post(
                "/api/videos/upload",
                files={"file": ("demo_evidence.avi", f, "video/x-msvideo")},
            )
        assert r_up.status_code == 200, r_up.text
        up_data = r_up.json()
        upload_id = up_data["upload_id"]
        assert up_data["width"] == 320
        assert up_data["height"] == 240
        assert up_data["total_frames"] >= 18

        # Confirm HTTP video preview stream endpoint works
        r_stream = client.get(up_data["stream_url"], headers={"Range": "bytes=0-1023"})
        assert r_stream.status_code in (200, 206)

        # 3. Extract >= 18 frames so Ed25519 checkpoint #1 (frame 15) is signed automatically
        r_ext = client.post(
            f"/api/videos/{upload_id}/extract",
            json={"extract_fps": 10.0, "max_frames": 18, "reset_existing": True},
        )
        assert r_ext.status_code == 200, r_ext.text

        for _ in range(40):
            prog = client.get(f"/api/videos/{upload_id}/progress").json()
            if prog["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
                break
            time.sleep(0.15)
        assert prog["status"] == "COMPLETED", prog
        assert prog["extracted_frames"] >= 16
        assert prog["checkpoints_created"] >= 1

        # 4. Verify FS1-LINK chain + dHash + Ed25519 signed checkpoints
        chain_resp = client.get("/api/chain?limit=200").json()
        assert chain_resp["chain_protocol"] == "FS1-LINK"
        records = chain_resp["records"]
        assert len(records) >= 16
        for rec in records:
            assert len(rec["frame_hash"]) == 64
            assert len(rec["dhash"]) == 16
            assert (
                compute_fs1_chain_hash(
                    rec["previous_hash"],
                    rec["frame_hash"],
                    rec["dhash"],
                    rec["frame_id"],
                    rec["timestamp"],
                )
                == rec["chain_hash"]
            )

        r_cps = client.get("/api/checkpoints")
        assert r_cps.status_code == 200
        cps_data = r_cps.json()
        assert cps_data["total_checkpoints"] >= 1
        assert cps_data["all_signatures_valid"] is True
        assert cps_data["all_chain_heads_consistent"] is True
        assert cps_data["checkpoints"][0]["end_frame_id"] == 15

        r_ver = client.post("/api/verify", json={})
        assert r_ver.status_code == 200
        ver = r_ver.json()
        assert ver["status"] == "INTACT"
        assert ver["is_valid"] is True
        assert ver["signatures_valid"] is True
        assert ver["checkpoints_verified"] >= 1

        # 5. Video Authenticity Assessment:
        #    (a) Sealed video -> MATCHES TRUSTED REFERENCE
        r_ass_ok = client.post("/api/assessment/analyze", json={"upload_id": upload_id})
        assert r_ass_ok.status_code == 200
        assert r_ass_ok.json()["category"] == "MATCHES TRUSTED REFERENCE"

        #    (b) Standalone unsealed video -> UNVERIFIABLE – NO TRUSTED REFERENCE (or FORENSIC INDICATORS)
        with open(unsealed_video, "rb") as f:
            r_up2 = client.post(
                "/api/videos/upload",
                files={"file": ("unsealed_clip.avi", f, "video/x-msvideo")},
            )
        unsealed_id = r_up2.json()["upload_id"]
        r_ass_un = client.post("/api/assessment/analyze", json={"upload_id": unsealed_id})
        assert r_ass_un.status_code == 200
        assert r_ass_un.json()["has_trusted_reference"] is False
        assert r_ass_un.json()["category"] in (
            "UNVERIFIABLE – NO TRUSTED REFERENCE",
            "FORENSIC INDICATORS REQUIRE REVIEW",
        )

        # 6. Non-destructive cropping (must NEVER alter original frame bytes!)
        orig_frame5 = app.state.ctx.db.read_production_frame_bytes(5)
        r_crop = client.post(
            "/api/frames/5/crop",
            json={"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5, "normalized": True},
        )
        assert r_crop.status_code == 200, r_crop.text
        crop_data = r_crop.json()
        assert crop_data["is_derived_copy"] is True
        assert crop_data["original_preserved"] is True
        assert app.state.ctx.db.read_production_frame_bytes(5) == orig_frame5
        assert client.get(crop_data["image_url"]).status_code == 200

        # 7. Test ALL 7 FrameSeal Attack Scenarios + Reset (verifying original vault untouched!)
        attack_expectations = [
            ("erase_object", {"target_frame_id": 5}, "FRAME_HASH_MISMATCH"),
            ("delete_frames", {"target_frame_id": 6}, "DELETED_RECORD"),
            ("insert_fake_frame", {"target_frame_id": 4}, "INSERTED_FAKE_FRAME"),
            ("swap_frames", {"target_frame_id": 3, "swap_with_frame_id": 4}, "REORDERED_RECORD"),
            ("replay_old_footage", {"target_frame_id": 2}, "REPLAY_ATTACK_DETECTED"),
            ("smart_chain_forgery", {"target_frame_id": 5}, "SMART_CHAIN_FORGERY"),
            ("cut_video_stream", {}, "STREAM_CUT_DETECTED"),
        ]
        for attack_name, extra_payload, expected_violation in attack_expectations:
            r_atk = client.post(
                "/api/tamper/simulate",
                json={"tamper_type": attack_name, **extra_payload},
            )
            assert r_atk.status_code == 200, f"{attack_name} failed: {r_atk.text}"
            atk_ver = r_atk.json()["verification"]
            assert atk_ver["is_valid"] is False, f"{attack_name} should fail verification"
            vtypes = {v["violation_type"] for v in atk_ver["violations"]}
            assert expected_violation in vtypes, f"{attack_name}: expected {expected_violation}, got {vtypes}"

            if attack_name == "erase_object":
                # Verify side-by-side comparison shows mismatch
                cmp_data = client.get("/api/frames/5/compare").json()
                assert cmp_data["bytes_identical"] is False
                assert cmp_data["verification_result"] == "MISMATCH_DETECTED"

            # Original frame 5 bytes MUST remain completely untouched
            assert app.state.ctx.db.read_production_frame_bytes(5) == orig_frame5

            # Reset simulation restores INTACT
            r_rst = client.post("/api/tamper/reset", json={"clear_all": False})
            assert r_rst.status_code == 200
            assert r_rst.json()["integrity_status"] == "INTACT"
            assert r_rst.json()["verification"]["is_valid"] is True

        # 8. Incidents persisted & report export works
        r_inc = client.get("/api/incidents")
        assert r_inc.status_code == 200
        assert r_inc.json()["total"] >= 7

        r_exp = client.get("/api/reports/export")
        assert r_exp.status_code == 200
        assert r_exp.json()["product"] == "FrameSeal"
        assert r_exp.json()["verification_report"]["is_valid"] is True

    # 9. Confirm Ed25519 keypair + SQLite chain + checkpoints persist across server restart!
    app2 = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    with TestClient(app2) as client2:
        assert client2.get("/api/checkpoints/public-key").json()["public_key_fingerprint"] == fp_initial
        st2 = client2.get("/api/stream/status").json()
        assert st2["frames_captured"] >= 16
        assert st2["checkpoints_count"] >= 1
        assert client2.post("/api/verify", json={}).json()["is_valid"] is True
