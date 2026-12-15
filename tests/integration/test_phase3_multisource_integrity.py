"""Phase 3: Multi-Source Real-Time Integrity Engine E2E Integration Tests.

Verifies:
1. Two simultaneous mobile sources paired via temporary QR sessions with distinct source_ids.
2. >= 20 interleaved frames ingested per mobile source (22 frames each, trigger checkpoints).
3. Separate per-source cryptographic chains (independent genesis links, source_seq 1..N, chain heads).
4. Reconnection continuity preserving source_id and extending the existing per-source chain.
5. Security enforcement:
   - Rejects forged client_frame_hash (400 CLIENT_HASH_MISMATCH) & never trusts client hashes.
   - Rejects unexpected / mismatched session_ids (403) and wrong reconnect tokens (403).
   - Detects missing client sequence numbers (SEQUENCE_GAP_DETECTED).
   - Handles duplicate submissions idempotently and rejects conflicting sequence bytes (409).
   - Handles delayed out-of-order frames cleanly while keeping the chain cryptographically intact.
6. Real-time WebSocket event delivery on /ws/live covering all 10 standardized Phase 3 events.
7. SQLite database persistence across application restarts for Laptop 1 & Secondary Viewer Laptop 2.
"""

from __future__ import annotations

import base64
import hashlib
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

GENESIS_HASH = "0" * 64


def _make_jpeg_bytes(label: str, color: tuple[int, int, int] = (20, 75, 110)) -> bytes:
    img = np.zeros((160, 220, 3), dtype=np.uint8)
    img[:, :] = color
    cv2.putText(img, label, (12, 85), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok
    return bytes(buf)


def _make_test_avi(path: Path, frames: int = 10, fps: float = 10.0) -> Path:
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(path), fourcc, fps, (160, 120))
    assert writer.isOpened()
    try:
        for i in range(frames):
            img = np.zeros((120, 160, 3), dtype=np.uint8)
            img[:, :] = (40 + i * 10, 80, 120)
            cv2.putText(img, f"UP {i + 1}", (15, 65), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
            writer.write(img)
    finally:
        writer.release()
    return path


def _drain_ws_until(ws, stop_event: str, collected: list[dict], max_msgs: int = 200) -> list[dict]:
    """Drain queued WebSocket envelopes until `stop_event` is observed."""
    drained = []
    for _ in range(max_msgs):
        msg = ws.receive_json()
        collected.append(msg)
        drained.append(msg)
        if msg.get("event") == stop_event:
            return drained
    raise AssertionError(f"Did not observe terminal WebSocket event '{stop_event}' within {max_msgs} messages")


def _wait_for_upload_job(client: TestClient, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        resp = client.get(f"/api/videos/jobs/{job_id}")
        assert resp.status_code == 200
        payload = resp.json()
        if payload["status"] in ("COMPLETED", "ERROR", "CANCELLED"):
            return payload
        time.sleep(0.05)
    raise TimeoutError(f"Upload job {job_id} timed out")


def test_phase3_two_sources_separate_chains_security_ws_and_persistence(tmp_path: Path) -> None:
    db_path = tmp_path / "phase3.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"

    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    sample_avi = _make_test_avi(tmp_path / "sample_upload.avi", frames=8, fps=8.0)

    ws_events: list[dict] = []

    with TestClient(app) as client:
        with client.websocket_connect("/ws/live") as ws:
            # 1. Pair two simultaneous mobile camera sources (Phone 1 and Phone 2)
            sess1 = client.post("/api/devices/pairing-session", json={"device_name": "Phone 1", "ttl_seconds": 300}).json()
            sess2 = client.post("/api/devices/pairing-session", json={"device_name": "Phone 2", "ttl_seconds": 300}).json()

            pair1 = client.post(
                f"/api/devices/pairing-session/{sess1['token']}/pair",
                json={"device_name": "Phone 1", "camera_facing": "environment"},
            )
            assert pair1.status_code == 200
            d1 = pair1.json()
            _drain_ws_until(ws, "integrity_update", ws_events)

            pair2 = client.post(
                f"/api/devices/pairing-session/{sess2['token']}/pair",
                json={"device_name": "Phone 2", "camera_facing": "user"},
            )
            assert pair2.status_code == 200
            d2 = pair2.json()
            _drain_ws_until(ws, "integrity_update", ws_events)

            dev1, src1, sid1, rec1 = d1["device_id"], d1["source_id"], d1["session_id"], d1["reconnect_token"]
            dev2, src2, sid2, rec2 = d2["device_id"], d2["source_id"], d2["session_id"], d2["reconnect_token"]

            assert dev1 != dev2
            assert src1 != src2
            assert sid1 != sid2

            # 2. Stream >= 20 interleaved frames from EACH source concurrently (22 per source = 44 frames)
            p1_records = []
            p2_records = []
            for seq in range(1, 23):
                raw1 = _make_jpeg_bytes(f"P1-{seq}", (20, 80, 140))
                h1 = hashlib.sha256(raw1).hexdigest()
                res1 = client.post(
                    f"/api/devices/{dev1}/frames",
                    json={
                        "image_base64": base64.b64encode(raw1).decode("ascii"),
                        "session_id": sid1,
                        "device_id": dev1,
                        "reconnect_token": rec1,
                        "client_seq": seq,
                        "client_frame_hash": h1,
                        "fps": 2.0,
                    },
                )
                assert res1.status_code == 200, res1.text
                body1 = res1.json()
                assert body1["source_id"] == src1
                assert body1["source_seq"] == seq
                assert body1["client_seq"] == seq
                assert body1["frame_hash"] == h1
                assert body1["hash_authority"] == "backend_sha256"
                assert body1["ingestion_status"] == "ok"
                p1_records.append(body1)
                _drain_ws_until(ws, "integrity_update", ws_events)

                raw2 = _make_jpeg_bytes(f"P2-{seq}", (120, 45, 70))
                res2 = client.post(
                    f"/api/devices/{dev2}/frames",
                    json={
                        "image_base64": base64.b64encode(raw2).decode("ascii"),
                        "session_id": sid2,
                        "device_id": dev2,
                        "reconnect_token": rec2,
                        "client_seq": seq,
                        "fps": 2.0,
                    },
                )
                assert res2.status_code == 200, res2.text
                body2 = res2.json()
                assert body2["source_id"] == src2
                assert body2["source_seq"] == seq
                assert body2["frame_hash"] == hashlib.sha256(raw2).hexdigest()
                assert body2["hash_authority"] == "backend_sha256"
                p2_records.append(body2)
                _drain_ws_until(ws, "integrity_update", ws_events)

            # 3. Verify separate cryptographic chain histories for Phone 1 and Phone 2
            assert p1_records[0]["source_previous_hash"] == GENESIS_HASH
            assert p2_records[0]["source_previous_hash"] == GENESIS_HASH
            for idx in range(1, 22):
                assert p1_records[idx]["source_previous_hash"] == p1_records[idx - 1]["source_chain_hash"]
                assert p2_records[idx]["source_previous_hash"] == p2_records[idx - 1]["source_chain_hash"]
                # Global previous hash differs from source previous hash when sources interleave
                assert p1_records[idx]["source_previous_hash"] != p2_records[idx]["source_previous_hash"]

            sources_resp = client.get("/api/sources")
            assert sources_resp.status_code == 200
            sources_data = sources_resp.json()
            assert sources_data["connected_devices"] >= 2
            by_src = {s["source_id"]: s for s in sources_data["sources"]}
            assert by_src[src1]["total_frames"] == 22
            assert by_src[src1]["latest_source_seq"] == 22
            assert by_src[src1]["chain_head"] == p1_records[-1]["source_chain_hash"]
            assert by_src[src2]["total_frames"] == 22
            assert by_src[src2]["latest_source_seq"] == 22
            assert by_src[src2]["chain_head"] == p2_records[-1]["source_chain_hash"]

            c1 = client.get(f"/api/sources/{src1}/chain").json()
            c2 = client.get(f"/api/sources/{src2}/chain").json()
            assert c1["total_records"] == 22
            assert c2["total_records"] == 22
            assert all(r["source_id"] == src1 for r in c1["records"])
            assert all(r["source_id"] == src2 for r in c2["records"])

            v1 = client.post(f"/api/sources/{src1}/verify")
            assert v1.status_code == 200
            assert v1.json()["is_valid"] is True
            assert v1.json()["status"] == "INTACT"
            assert v1.json()["valid_records"] == 22

            v2 = client.post("/api/verify", json={"source_id": src2})
            assert v2.status_code == 200
            assert v2.json()["is_valid"] is True
            assert v2.json()["valid_records"] == 22

            # 4. Reconnection continuity for Phone 1
            bad_rec = client.post(
                f"/api/devices/{dev1}/reconnect",
                json={"session_id": sid1, "reconnect_token": "rec_wrong_token"},
            )
            assert bad_rec.status_code == 403

            good_rec = client.post(
                f"/api/devices/{dev1}/reconnect",
                json={"session_id": sid1, "reconnect_token": rec1},
            )
            assert good_rec.status_code == 200

            for seq in (23, 24):
                raw_post_rec = _make_jpeg_bytes(f"P1-REC-{seq}", (30, 110, 150))
                r_rec = client.post(
                    f"/api/devices/{dev1}/frames",
                    json={
                        "image_base64": base64.b64encode(raw_post_rec).decode("ascii"),
                        "session_id": sid1,
                        "device_id": dev1,
                        "reconnect_token": rec1,
                        "client_seq": seq,
                        "fps": 2.0,
                    },
                )
                assert r_rec.status_code == 200
                rec_body = r_rec.json()
                assert rec_body["source_seq"] == seq
                assert rec_body["source_previous_hash"] == p1_records[-1]["source_chain_hash"]
                p1_records.append(rec_body)
                _drain_ws_until(ws, "integrity_update", ws_events)

            # 5. Security checks
            # 5a. Reject forged client_frame_hash (never trust client hash!)
            raw_forged = _make_jpeg_bytes("P1-FORGED", (200, 20, 20))
            forged_resp = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_forged).decode("ascii"),
                    "session_id": sid1,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 25,
                    "client_frame_hash": "f" * 64,
                },
            )
            assert forged_resp.status_code == 400
            assert client.get(f"/api/sources/{src1}/chain").json()["total_records"] == 24

            # 5b. Reject unexpected session ID ("default" and cross-device session ID)
            resp_default_sess = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_forged).decode("ascii"),
                    "session_id": "default",
                    "device_id": dev1,
                    "client_seq": 25,
                },
            )
            assert resp_default_sess.status_code == 403

            resp_cross_sess = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_forged).decode("ascii"),
                    "session_id": sid2,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 25,
                },
            )
            assert resp_cross_sess.status_code == 403

            # 5c. Missing sequence numbers detected (jump client_seq 24 -> 27, missing 25 and 26)
            raw_seq27 = _make_jpeg_bytes("P1-SEQ27", (45, 130, 90))
            gap_resp = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_seq27).decode("ascii"),
                    "session_id": sid1,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 27,
                    "fps": 2.0,
                },
            )
            assert gap_resp.status_code == 200
            gap_body = gap_resp.json()
            assert gap_body["missing_sequences"] == [25, 26]
            assert gap_body["source_seq"] == 25
            _drain_ws_until(ws, "integrity_update", ws_events)

            # 5d. Idempotent duplicate (identical bytes) vs conflicting duplicate (409 SEQUENCE_CONFLICT)
            dup_ok = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_seq27).decode("ascii"),
                    "session_id": sid1,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 27,
                },
            )
            assert dup_ok.status_code == 200
            dup_body = dup_ok.json()
            assert dup_body["duplicate"] is True
            assert dup_body["ingestion_status"] == "duplicate"
            assert client.get(f"/api/sources/{src1}/chain").json()["total_records"] == 25

            raw_conflict = _make_jpeg_bytes("P1-CONFLICT27", (220, 120, 10))
            dup_conflict = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_conflict).decode("ascii"),
                    "session_id": sid1,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 27,
                },
            )
            assert dup_conflict.status_code == 409

            # 5e. Delayed out-of-order frame (client_seq 25 arrives after 27)
            raw_delayed25 = _make_jpeg_bytes("P1-DELAY25", (65, 110, 180))
            delay_resp = client.post(
                f"/api/devices/{dev1}/frames",
                json={
                    "image_base64": base64.b64encode(raw_delayed25).decode("ascii"),
                    "session_id": sid1,
                    "device_id": dev1,
                    "reconnect_token": rec1,
                    "client_seq": 25,
                    "fps": 2.0,
                },
            )
            assert delay_resp.status_code == 200
            delay_body = delay_resp.json()
            assert delay_body["delayed"] is True
            assert delay_body["ingestion_status"] == "delayed"
            assert delay_body["source_seq"] == 26
            _drain_ws_until(ws, "integrity_update", ws_events)

            # Isolated source chain for Phone 1 remains cryptographically verifiable
            v1_after = client.post(f"/api/sources/{src1}/verify")
            assert v1_after.status_code == 200
            assert v1_after.json()["is_valid"] is True
            assert v1_after.json()["valid_records"] == 26

            # 6. Trigger processing_progress via background video upload & stream_interrupted via device state/tamper
            with open(sample_avi, "rb") as f:
                up = client.post("/api/videos/upload", files={"file": ("sample_upload.avi", f, "video/x-msvideo")})
            assert up.status_code == 200
            upload_id = up.json()["upload_id"]
            job_req = client.post(
                f"/api/videos/{upload_id}/analyze",
                json={"mode": "inspect_unreferenced", "extract_fps": 4.0, "max_frames": 10},
            )
            assert job_req.status_code == 200
            job_done = _wait_for_upload_job(client, job_req.json()["job_id"])
            assert job_done["status"] == "COMPLETED"

            # Emit explicit stream_interrupted on device 1 state error, then clean disconnect on both devices
            err_state = client.post(
                f"/api/devices/{dev1}/state",
                json={"status": "camera_error", "last_error": "Simulated Wi-Fi camera dropout"},
            )
            assert err_state.status_code == 200

            disc1 = client.delete(f"/api/devices/{dev1}?purge=false")
            assert disc1.status_code == 200
            disc2 = client.delete(f"/api/devices/{dev2}?purge=false")
            assert disc2.status_code == 200

            # Flush final buffered events through Phone 2's disconnect integrity_update sentinel
            # Drain until we've seen at least 2 device_disconnected events followed by integrity_update
            seen_disconnects = sum(1 for e in ws_events if e.get("event") == "device_disconnected")
            while seen_disconnects < 2:
                msg = ws.receive_json()
                ws_events.append(msg)
                if msg.get("event") == "device_disconnected":
                    seen_disconnects += 1
            _drain_ws_until(ws, "integrity_update", ws_events)

            observed_events = {e.get("event") for e in ws_events}
            expected_phase3_events = {
                "device_connected",
                "device_disconnected",
                "frame_captured",
                "frame_sealed",
                "integrity_update",
                "verification_result",
                "incident_created",
                "checkpoint_created",
                "stream_interrupted",
                "processing_progress",
            }
            missing = expected_phase3_events - observed_events
            assert not missing, f"Missing expected Phase 3 WebSocket events: {missing}. Observed: {sorted(observed_events)}"

            # Verify consistent envelope & key telemetry fields on WS payloads
            for env in ws_events:
                assert "event" in env and "timestamp" in env and "data" in env
            sealed_sample = next(e["data"] for e in ws_events if e["event"] == "frame_sealed")
            for k in ("source_id", "source_seq", "frame_hash", "source_chain_hash", "ingestion_status", "verification_state"):
                assert k in sealed_sample

            integrity_with_sources = [e["data"] for e in ws_events if e["event"] == "integrity_update" and "sources" in e["data"]]
            assert integrity_with_sources, "Expected integrity_update broadcasts with per-source summaries"

            # Verify incidents recorded in DB
            incidents = client.get("/api/incidents").json()["incidents"]
            inc_types = {i["incident_type"] for i in incidents}
            assert "CLIENT_HASH_MISMATCH" in inc_types
            assert "SEQUENCE_GAP_DETECTED" in inc_types
            assert "SEQUENCE_CONFLICT" in inc_types
            assert "DELAYED_FRAME_RECEIVED" in inc_types

    # 7. Verify database persistence across fresh server restart (Laptop 1 & Laptop 2 reload)
    app_restarted = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    with TestClient(app_restarted) as client2:
        persisted_sources = {s["source_id"]: s for s in client2.get("/api/sources").json()["sources"]}
        assert src1 in persisted_sources
        assert src2 in persisted_sources
        assert persisted_sources[src1]["total_frames"] == 26
        assert persisted_sources[src1]["missing_seq_count"] >= 2
        assert persisted_sources[src1]["duplicate_count"] >= 1
        assert persisted_sources[src1]["delayed_count"] >= 1
        assert persisted_sources[src2]["total_frames"] == 22

        c1_persisted = client2.get(f"/api/sources/{src1}/chain").json()
        c2_persisted = client2.get(f"/api/sources/{src2}/chain").json()
        assert c1_persisted["total_records"] == 26
        assert c2_persisted["total_records"] == 22
        assert c1_persisted["chain_head"] == persisted_sources[src1]["chain_head"]
        assert c2_persisted["chain_head"] == persisted_sources[src2]["chain_head"]

        v1_reloaded = client2.post(f"/api/sources/{src1}/verify").json()
        v2_reloaded = client2.post(f"/api/sources/{src2}/verify").json()
        assert v1_reloaded["is_valid"] is True and v1_reloaded["valid_records"] == 26
        assert v2_reloaded["is_valid"] is True and v2_reloaded["valid_records"] == 22
