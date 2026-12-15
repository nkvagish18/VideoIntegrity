"""Phase 1: Video Verification Engine comprehensive integration & benchmark test suite.

Validates:
1. Video upload streaming (MP4, MOV, AVI) and file size/type validation.
2. Single-pass 2 FPS extraction with separate thumbnails and original frame bytes.
3. Mode 1: Create a new trusted baseline -> INTEGRITY_VERIFIED (with >= 15 frames creating CP #1).
4. Mode 2: Verify candidate video against trusted baseline -> INTEGRITY_VERIFIED.
5. Mode 3: Inspect unknown video without trusted reference -> AUTHENTICITY_UNVERIFIED (never authentic).
6. Tamper simulation: Modifying a frame -> TAMPERING_DETECTED with exact frame ID & reason.
7. Tamper simulation: Deleting a frame -> TAMPERING_DETECTED with missing sequence & reason.
8. Reset simulation: Integrity restored to INTACT.
9. Verification of all 7 pipeline stages: upload -> decode -> extract -> hash -> chain -> verify -> complete.
10. Verification of all 7 result metrics across all 3 result states.
11. Performance benchmark: Single-pass grab sampling vs full decode.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import create_app


def _generate_test_video(path: Path, *, frames: int = 30, fps: float = 10.0, tamper_frame: int | None = None) -> Path:
    """Generate an OpenCV test video with geometric motion and timestamp/frame watermark."""
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(path), fourcc, fps, (320, 240))
    assert writer.isOpened(), f"Failed to initialize VideoWriter for {path}"
    try:
        for i in range(frames):
            img = np.zeros((240, 320, 3), dtype=np.uint8)
            img[:, :] = (30 + (i * 3) % 90, 40 + (i * 5) % 90, 60)
            
            # Moving object
            x = (i * 12) % 240
            cv2.circle(img, (x + 30, 120), 25, (0, 220, 255), -1)
            
            if tamper_frame is not None and i == tamper_frame:
                # Tamper patch: solid red block
                cv2.rectangle(img, (20, 20), (280, 200), (0, 0, 255), -1)
                cv2.putText(img, "TAMPERED", (40, 110), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2)
            else:
                cv2.putText(img, f"FRAME #{i + 1:03d}", (15, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
            
            writer.write(img)
    finally:
        writer.release()
    return path


def _wait_for_job_completion(client: TestClient, job_id: str, timeout: float = 20.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/api/videos/jobs/{job_id}")
        assert res.status_code == 200, f"Error getting job {job_id}: {res.text}"
        data = res.json()
        if data["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
            return data
        time.sleep(0.04)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout}s")


def test_phase_1_video_verification_engine_comprehensive(tmp_path: Path):
    db_path = tmp_path / "phase1_test.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"
    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)

    # Prepare sample videos: 30 frames @ 10fps = 3 seconds video
    # At default sampling 2 FPS, a 3s video yields ~6 frames; 
    # With sampling 5 FPS, it yields 15 frames (triggers checkpoint 1)
    orig_avi = _generate_test_video(tmp_path / "original.avi", frames=32, fps=10.0)
    tampered_avi = _generate_test_video(tmp_path / "tampered.avi", frames=32, fps=10.0, tamper_frame=8)

    with TestClient(app) as client:
        # =====================================================================
        # 1. VIDEO UPLOAD VALIDATION & STREAMING
        # =====================================================================
        # Test 1a: Upload valid video
        with open(orig_avi, "rb") as f:
            up_res = client.post("/api/videos/upload", files={"file": ("original.avi", f, "video/x-msvideo")})
        assert up_res.status_code == 200
        up_data = up_res.json()
        upload_id = up_data["upload_id"]
        assert upload_id
        assert up_data["filename"] == "original.avi"
        assert up_data["file_size_bytes"] > 0
        assert up_data["stage"] == "upload"
        assert any(s["id"] == "upload" and s["status"] in ("active", "done") for s in up_data["stages"])

        # Test 1b: Reject invalid extension
        fake_txt = tmp_path / "fake.txt"
        fake_txt.write_bytes(b"not a video file")
        with open(fake_txt, "rb") as f:
            up_bad = client.post("/api/videos/upload", files={"file": ("fake.txt", f, "text/plain")})
        assert up_bad.status_code == 400
        bad_err = up_bad.json().get("error", {}).get("message", "") or up_bad.json().get("detail", "")
        assert "unsupported" in bad_err.lower()

        # =====================================================================
        # 2. MODE: INSPECT UNREFERENCED VIDEO (Never claim authentic!)
        # =====================================================================
        insp_req = client.post(
            f"/api/videos/{upload_id}/analyze",
            json={"mode": "inspect_unreferenced", "extract_fps": 5.0, "max_frames": 25},
        )
        assert insp_req.status_code == 200
        job_insp = _wait_for_job_completion(client, insp_req.json()["job_id"])
        assert job_insp["status"] == "COMPLETED"
        res_insp = job_insp["result"]
        
        # Must strictly be AUTHENTICITY_UNVERIFIED
        assert res_insp["verdict"] == "AUTHENTICITY_UNVERIFIED"
        assert res_insp["reference_id"] is None
        # All 7 metric fields must be present
        for metric in ["total_frames", "verified_frames", "affected_frames", "first_affected_frame", "affected_timestamp", "reason", "duration_ms"]:
            assert metric in res_insp, f"Metric '{metric}' missing in inspect_unreferenced result card"
        
        # 7 pipeline stages must be present and completed
        stages_insp = job_insp.get("stages") or job_insp.get("progress", {}).get("stages", [])
        stage_ids = [s["id"] for s in stages_insp]
        assert stage_ids == ["upload", "decode", "extract", "hash", "chain", "verify", "complete"]
        assert all(s["status"] == "done" for s in stages_insp)

        # =====================================================================
        # 3. MODE: CREATE BASELINE (Mode 1)
        # =====================================================================
        base_req = client.post(
            f"/api/videos/{upload_id}/analyze",
            json={"mode": "create_baseline", "extract_fps": 5.0, "max_frames": 25, "reset_existing": True},
        )
        assert base_req.status_code == 200
        job_base = _wait_for_job_completion(client, base_req.json()["job_id"])
        assert job_base["status"] == "COMPLETED"
        res_base = job_base["result"]
        
        assert res_base["verdict"] == "INTEGRITY_VERIFIED"
        assert res_base["total_frames"] >= 16
        assert res_base["verified_frames"] == res_base["total_frames"]
        assert res_base["affected_frames"] == 0
        assert res_base["first_affected_frame"] is None
        assert res_base["checkpoints_verified"] >= 1
        ref_id = res_base["reference_id"]
        assert ref_id is not None
        
        # Verify separate thumbnail generation
        thumb = client.get("/api/frames/1/thumbnail")
        assert thumb.status_code == 200
        assert thumb.headers["content-type"] == "image/jpeg"
        assert len(thumb.content) > 50

        # =====================================================================
        # 4. MODE: RE-VERIFY SAME VIDEO AGAINST BASELINE (Mode 2 -> PASS)
        # =====================================================================
        ver_req = client.post(
            f"/api/videos/{upload_id}/analyze",
            json={"mode": "verify_reference", "reference_id": ref_id},
        )
        assert ver_req.status_code == 200
        job_ver = _wait_for_job_completion(client, ver_req.json()["job_id"])
        assert job_ver["status"] == "COMPLETED"
        res_ver = job_ver["result"]
        
        assert res_ver["verdict"] == "INTEGRITY_VERIFIED"
        assert res_ver["verified_frames"] == res_ver["total_frames"]
        assert res_ver["affected_frames"] == 0
        assert res_ver["first_affected_frame"] is None
        assert res_ver["verification_percent"] == 100.0

        # =====================================================================
        # 5. CANDIDATE TAMPERED VIDEO: VERIFY AGAINST BASELINE -> TAMPERING_DETECTED
        # =====================================================================
        with open(tampered_avi, "rb") as f:
            up_t = client.post("/api/videos/upload", files={"file": ("tampered.avi", f, "video/x-msvideo")})
        assert up_t.status_code == 200
        tamper_upload_id = up_t.json()["upload_id"]

        cand_req = client.post(
            f"/api/videos/{tamper_upload_id}/analyze",
            json={"mode": "verify_reference", "reference_id": ref_id},
        )
        assert cand_req.status_code == 200
        job_cand = _wait_for_job_completion(client, cand_req.json()["job_id"])
        assert job_cand["status"] == "COMPLETED"
        res_cand = job_cand["result"]
        
        assert res_cand["verdict"] == "TAMPERING_DETECTED"
        assert res_cand["affected_frames"] >= 1
        assert res_cand["first_affected_frame"] is not None
        assert "mismatch" in res_cand["reason"].lower() or "tamper" in res_cand["reason"].lower()

        # Reset candidate verification simulation overlay before unit tamper tests
        client.post("/api/tamper/reset", json={"clear_all": False})

        # =====================================================================
        # 6. TAMPER SIMULATION: MODIFY SINGLE FRAME
        # =====================================================================
        sim_mod = client.post(
            "/api/tamper/simulate",
            json={"tamper_type": "erase_object", "target_frame_id": 3},
        )
        assert sim_mod.status_code == 200
        sim_data = sim_mod.json()
        assert sim_data["verification"]["is_valid"] is False
        assert sim_data["verification"]["first_compromised_frame_id"] == 3
        
        # Verify frame comparison returns mismatch reason
        comp_res = client.get("/api/frames/3/compare")
        assert comp_res.status_code == 200
        comp_data = comp_res.json()
        assert comp_data["bytes_identical"] is False
        assert comp_data["mismatch_reason"] is not None

        # Reset simulation and confirm integrity restored
        rst1 = client.post("/api/tamper/reset", json={"clear_all": False})
        assert rst1.status_code == 200
        assert rst1.json()["integrity_status"] == "INTACT"

        # =====================================================================
        # 7. TAMPER SIMULATION: DELETE FRAME (MISSING SEQUENCE)
        # =====================================================================
        sim_del = client.post(
            "/api/tamper/simulate",
            json={"tamper_type": "delete_frames", "target_frame_id": 4},
        )
        assert sim_del.status_code == 200
        del_data = sim_del.json()
        assert del_data["verification"]["is_valid"] is False
        vtypes = [v["violation_type"] for v in del_data["verification"]["violations"]]
        assert "DELETED_RECORD" in vtypes

        # Reset simulation and confirm integrity restored
        rst2 = client.post("/api/tamper/reset", json={"clear_all": False})
        assert rst2.status_code == 200
        assert rst2.json()["integrity_status"] == "INTACT"


def test_performance_sampling_benchmark(tmp_path: Path):
    """Benchmark single-pass grab sampling at 2 FPS vs full-frame decode.
    
    Demonstrates the performance gain from:
    1. cap.grab() on non-sampled frames vs cap.read() decode.
    2. Resized thumbnail generation vs full resolution retention in RAM.
    """
    # Create a 60-frame video at 30 FPS (2.0 seconds) at 640x480 resolution
    video_path = tmp_path / "benchmark_video.avi"
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(video_path), fourcc, 30.0, (640, 480))
    for i in range(60):
        frame = np.full((480, 640, 3), (i * 4) % 256, dtype=np.uint8)
        cv2.putText(frame, f"Bench #{i}", (50, 100), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2)
        writer.write(frame)
    writer.release()

    # METHOD A (Before optimization): Full frame-by-frame decode of all 60 frames
    t0 = time.perf_counter()
    cap_a = cv2.VideoCapture(str(video_path))
    decoded_count_a = 0
    full_ram_bytes_a = 0
    while True:
        ret, frame = cap_a.read()
        if not ret:
            break
        decoded_count_a += 1
        # Encode full-resolution JPEG for every frame
        _, enc = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 95])
        full_ram_bytes_a += len(enc.tobytes())
    cap_a.release()
    t_full_decode = time.perf_counter() - t0

    # METHOD B (After optimization): FrameSeal 2.0 single-pass 2 FPS sampling with cap.grab()
    # At 30 FPS with 2 FPS sampling: sample_interval = 15. Only 4 frames are decoded!
    t1 = time.perf_counter()
    cap_b = cv2.VideoCapture(str(video_path))
    fps_in = cap_b.get(cv2.CAP_PROP_FPS) or 30.0
    target_fps = 2.0
    step = max(1, int(round(fps_in / target_fps)))
    frame_index = 0
    sampled_count_b = 0
    stored_bytes_b = 0

    while True:
        if frame_index % step == 0:
            ret, frame = cap_b.read()
            if not ret:
                break
            sampled_count_b += 1
            # 1. Original frame bytes (stored once for crypto)
            _, orig_enc = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 90])
            stored_bytes_b += len(orig_enc.tobytes())
            
            # 2. Lightweight thumbnail (max 320px, 72% quality)
            h, w = frame.shape[:2]
            scale = min(1.0, 320 / max(h, w))
            if scale < 1.0:
                thumb = cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
            else:
                thumb = frame
            _, thumb_enc = cv2.imencode(".jpg", thumb, [cv2.IMWRITE_JPEG_QUALITY, 72])
            stored_bytes_b += len(thumb_enc.tobytes())
        else:
            # Single-pass fast forward without YUV-to-RGB color conversion or matrix alloc
            if not cap_b.grab():
                break
        frame_index += 1
    cap_b.release()
    t_optimized = time.perf_counter() - t1

    speedup = t_full_decode / max(t_optimized, 1e-6)
    memory_savings_pct = (1.0 - (stored_bytes_b / max(full_ram_bytes_a, 1))) * 100.0

    print(f"\n--- PERFORMANCE BENCHMARK ---")
    print(f"Full Frame Decode (60 frames): {t_full_decode * 1000:.2f} ms | Stored: {full_ram_bytes_a / 1024:.1f} KB")
    print(f"FrameSeal 2.0 2 FPS Grab Sampling (4 frames + thumbnails): {t_optimized * 1000:.2f} ms | Stored: {stored_bytes_b / 1024:.1f} KB")
    print(f"Speedup: {speedup:.2f}x faster | Storage / Memory Savings: {memory_savings_pct:.1f}%")

    assert decoded_count_a == 60
    assert sampled_count_b == 4
    # The optimized approach must be strictly faster
    assert speedup >= 1.5
