"""Phase 5: Synchronized Forensic Video Replay & Large Collection Integration Tests.

Tests:
1. Video playback & HTTP Range seeking (/api/videos/{upload_id}/stream).
2. Monotonic media_timestamp_ms alignment & frame-by-frame / checkpoint / incident synchronization.
3. Original frame bytes vs scaled display thumbnails separation (byte sizes, dimensions, vault immutability).
4. Incident navigation, first_failed_frame_id, and Original-vs-Modified comparison after pixel tamper.
5. Large frame collections (1,200 frames) paginated across /api/replay/index, /api/chain, and /api/frames.
"""

from __future__ import annotations

import base64
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import create_app


def _make_hd_video(path: Path, *, num_frames: int = 30, fps: float = 10.0) -> Path:
    """Create a 640x360 MJPG AVI video so 320px thumbnails are strictly smaller than original frames."""
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(path), fourcc, fps, (640, 360))
    assert writer.isOpened()
    try:
        for i in range(num_frames):
            frame = np.zeros((360, 640, 3), dtype=np.uint8)
            frame[:, :] = (20 + (i * 4) % 90, 40, 80 + (i * 5) % 90)
            cv2.circle(frame, (50 + (i * 18) % 540, 180), 34, (0, 220, 255), -1)
            cv2.putText(frame, f"REPLAY #{i + 1:03d}", (24, 54), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2)
            writer.write(frame)
    finally:
        writer.release()
    return path


def _wait_job(client: TestClient, job_id: str, timeout: float = 20.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/api/videos/jobs/{job_id}")
        assert res.status_code == 200
        body = res.json()
        if body["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
            return body
        time.sleep(0.05)
    raise TimeoutError(f"Job {job_id} timed out")


def test_phase5_video_playback_timestamps_incidents_and_comparison(tmp_path: Path) -> None:
    db_path = tmp_path / "phase5.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"
    video_path = _make_hd_video(tmp_path / "hd_evidence.avi", num_frames=32, fps=10.0)

    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    with TestClient(app) as client:
        # 1. Upload video & create baseline extracting 16 frames @ 5 FPS -> creates checkpoint #1
        with open(video_path, "rb") as f:
            up = client.post("/api/videos/upload", files={"file": ("hd_evidence.avi", f, "video/x-msvideo")})
        assert up.status_code == 200
        upload_id = up.json()["upload_id"]

        analyze = client.post(
            f"/api/videos/{upload_id}/analyze",
            json={"mode": "create_baseline", "extract_fps": 5.0, "max_frames": 16, "reset_existing": True},
        )
        assert analyze.status_code == 200
        done = _wait_job(client, analyze.json()["job_id"])
        assert done["status"] == "COMPLETED"
        assert done["checkpoints_created"] >= 1

        # 2. Replay session discovery & HTTP Range video playback verification
        sessions = client.get("/api/replay/sessions").json()["sessions"]
        upload_sess = next((s for s in sessions if s.get("upload_id") == upload_id), None)
        assert upload_sess is not None
        assert upload_sess["video_stream_url"] == f"/api/videos/{upload_id}/stream"
        assert upload_sess["frame_count"] >= 15

        r_full = client.get(upload_sess["video_stream_url"])
        assert r_full.status_code == 200
        assert len(r_full.content) > 1000

        r_range = client.get(upload_sess["video_stream_url"], headers={"Range": "bytes=0-1023"})
        assert r_range.status_code == 206
        assert r_range.headers.get("accept-ranges") == "bytes"
        assert r_range.headers.get("content-range", "").startswith("bytes 0-1023/")

        # 3. Synchronized replay index & monotonic timestamp alignment
        idx0 = client.get(f"/api/replay/index?upload_id={upload_id}").json()
        frames = idx0["frames"]
        assert len(frames) >= 15
        assert idx0["verification"]["is_valid"] is True
        assert idx0["first_failed_frame_id"] is None
        assert len(idx0["checkpoints"]) >= 1
        assert idx0["checkpoints"][0]["end_frame_id"] == 15

        timestamps_ms = [f["media_timestamp_ms"] for f in frames]
        assert timestamps_ms[0] == 0.0
        assert timestamps_ms[-1] >= 2000.0
        assert all(timestamps_ms[i] < timestamps_ms[i + 1] for i in range(len(timestamps_ms) - 1))

        # 4. Verify separation of Original Vault Bytes vs Scaled Display Thumbnails
        for item in frames:
            assert item.get("image_base64") is None
            assert item["thumbnail_url"].startswith(f"/api/frames/{item['frame_id']}/thumbnail")
            assert item["original_image_url"].startswith(f"/api/frames/{item['frame_id']}/image?view=original")

        raw_orig_resp = client.get("/api/frames/5/image?view=original")
        thumb_resp = client.get("/api/frames/5/thumbnail?view=original")
        assert raw_orig_resp.status_code == 200 and thumb_resp.status_code == 200
        assert len(thumb_resp.content) < len(raw_orig_resp.content)
        orig_img = cv2.imdecode(np.frombuffer(raw_orig_resp.content, np.uint8), cv2.IMREAD_COLOR)
        thumb_img = cv2.imdecode(np.frombuffer(thumb_resp.content, np.uint8), cv2.IMREAD_COLOR)
        assert orig_img.shape[1] == 640
        assert thumb_img.shape[1] == 320
        assert app.state.ctx.db.read_production_frame_bytes(5) == raw_orig_resp.content

        # 5. Simulate tampering on frame #7 -> verify incident navigation & Original-vs-Modified comparator
        sim = client.post(
            "/api/tamper/simulate",
            json={
                "tamper_type": "pixel_manipulation",
                "upload_id": upload_id,
                "target_frame_id": 7,
                "fresh_snapshot": True,
            },
        )
        assert sim.status_code == 200
        assert sim.json()["verification"]["is_valid"] is False

        idx_tampered = client.get(f"/api/replay/index?upload_id={upload_id}").json()
        assert idx_tampered["verification"]["is_valid"] is False
        assert idx_tampered["first_failed_frame_id"] == 7
        assert 7 in idx_tampered["compromised_frame_ids"]
        assert "7" in idx_tampered["violations_by_frame"]
        assert any(inc.get("frame_id") == 7 for inc in idx_tampered["incidents"])

        frame7 = next(f for f in idx_tampered["frames"] if f["frame_id"] == 7)
        assert frame7["is_compromised"] is True
        assert frame7["verification_state"] == "tampered"

        cmp7 = client.get("/api/frames/7/compare").json()
        assert cmp7["verification_result"] == "MISMATCH_DETECTED"
        assert cmp7["tampered"] is True
        assert cmp7["bytes_identical"] is False
        assert cmp7["hash_verified"] is False
        assert cmp7["original_sha256"] != cmp7["actual_sha256"]
        assert cmp7["original_image_base64"] != cmp7["received_image_base64"]
        # Vault original bytes for frame #7 remain completely unchanged
        assert base64.b64decode(cmp7["original_image_base64"]) == app.state.ctx.db.read_production_frame_bytes(7)

        # Reset restores pristine replay state
        rst = client.post("/api/tamper/reset", json={"clear_all": False})
        assert rst.status_code == 200
        idx_restored = client.get(f"/api/replay/index?upload_id={upload_id}").json()
        assert idx_restored["verification"]["is_valid"] is True
        assert idx_restored["first_failed_frame_id"] is None
        assert idx_restored["compromised_frame_ids"] == []


def test_phase5_large_frame_collection_pagination_and_virtualization_contract(tmp_path: Path) -> None:
    """Verify fast chunked pagination & lightweight index payloads across 1,200 sealed frames."""
    app = create_app(db_path=tmp_path / "phase5_large.db", keys_dir=tmp_path / "keys")

    # Reusable valid JPEG payload (no redundant heavy drawing across 1,200 frames)
    sample_img = np.zeros((90, 160, 3), dtype=np.uint8)
    sample_img[:, :] = (30, 90, 140)
    ok, raw_buf = cv2.imencode(".jpg", sample_img, [cv2.IMWRITE_JPEG_QUALITY, 75])
    assert ok
    raw_bytes = raw_buf.tobytes()
    thumb_bytes = raw_bytes  # 160px wide already <= 320px

    with TestClient(app) as client:
        db = app.state.ctx.db
        base_dt = datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc).timestamp()
        items = []
        for i in range(1200):
            ts_iso = datetime.fromtimestamp(base_dt + i * 0.2, tz=timezone.utc).isoformat().replace("+00:00", "Z")
            items.append((raw_bytes, ts_iso, thumb_bytes, float(i * 200.0)))

        # Write 1,200 frames in 3 batches (creates 80 Ed25519 checkpoints!)
        for start in range(0, 1200, 400):
            db.append_frames_batch_with_checkpoints(
                items=items[start : start + 400],
                session_id="large_replay_session",
                source_type="upload",
                fps=5.0,
            )

        p0 = client.get("/api/replay/index?source_id=src_large_replay_session&limit=400&offset=0&verify=true").json()
        p1 = client.get("/api/replay/index?source_id=src_large_replay_session&limit=400&offset=400&verify=false").json()
        p2 = client.get("/api/replay/index?source_id=src_large_replay_session&limit=400&offset=800&verify=false").json()

        assert p0["pagination"]["total"] == 1200
        assert p0["pagination"]["has_more"] is True
        assert p1["pagination"]["has_more"] is True
        assert p2["pagination"]["has_more"] is False
        assert p0["verification"]["is_valid"] is True
        assert p0["verification"]["total_records"] == 1200
        assert len(p0["checkpoints"]) == 80

        all_fids = [f["frame_id"] for f in (p0["frames"] + p1["frames"] + p2["frames"])]
        assert all_fids == list(range(1, 1201))
        assert all(f.get("image_base64") is None for f in p0["frames"][:10])
        assert p2["frames"][-1]["media_timestamp_ms"] == 1199 * 200.0

        # Verify large /api/chain and /api/frames pagination consistency
        chain_p = client.get("/api/chain?source_id=src_large_replay_session&limit=600&offset=600").json()
        assert chain_p["total_records"] == 1200
        assert len(chain_p["records"]) == 600
        assert chain_p["records"][0]["frame_id"] == 601

        frames_p = client.get("/api/frames?source_id=src_large_replay_session&limit=300&offset=300&order=asc").json()
        assert frames_p["total"] == 1200
        assert frames_p["frames"][0]["frame_id"] == 301
