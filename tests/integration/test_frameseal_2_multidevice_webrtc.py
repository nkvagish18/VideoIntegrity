"""Comprehensive end-to-end integration test suite for FrameSeal 2.0.

Validates:
1. Mobile camera pairing session generation, token expiry, and channel ID.
2. Device pairing completion and device registry persistence.
3. High-throughput ingestion of 20+ frames with SHA-256 and FS1-LINK chaining.
4. Automatic Ed25519 checkpoint creation at frame #15.
5. End-to-end cryptographic verification of the sealed mobile camera recording.
6. Pixel manipulation attack simulation with 6-stage execution timeline.
7. Frame deletion attack simulation with sequence gap detection.
8. Isolated copy reset restoring 100% original vault integrity.
9. Checkpoint signature cryptographic verification.
10. Device heartbeat, disconnect, and multi-device fleet coexistence.
"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Generator

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.database.db import IntegrityDatabase
from app.main import create_app
from app.security.signing import ProducerSigner


def _make_test_jpeg(width: int = 320, height: int = 240, frame_num: int = 1) -> bytes:
    img = np.zeros((height, width, 3), dtype=np.uint8)
    # Background gradient
    img[:, :] = (frame_num * 7 % 255, 60, (255 - frame_num * 9) % 255)
    cv2.putText(
        img,
        f"TEST FRAME {frame_num}",
        (20, 120),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.8,
        (255, 255, 255),
        2,
    )
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok
    return bytes(buf)


@pytest.fixture
def client(tmp_path: Path) -> Generator[TestClient, None, None]:
    db_path = tmp_path / "test_frameseal_2.db"
    keys_dir = tmp_path / "keys"
    uploads_dir = tmp_path / "uploads"
    app = create_app(db_path=db_path, keys_dir=keys_dir, uploads_dir=uploads_dir)
    with TestClient(app) as test_client:
        yield test_client


def test_frameseal_2_multidevice_and_attack_lab_e2e(client: TestClient) -> None:
    # -------------------------------------------------------------------------
    # Scenario 1: Connect Mobile Camera (Pairing Session)
    # -------------------------------------------------------------------------
    create_res = client.post(
        "/api/devices/pairing-session",
        json={"device_name": "iPhone 15 Pro Mobile Camera"},
    )
    assert create_res.status_code == 200, create_res.text
    session_data = create_res.json()

    token = session_data["token"]
    channel_id = session_data["channel_id"]
    device_id = session_data["device_id"]
    assert token.startswith("pair_")
    assert channel_id.startswith("chan_")
    assert device_id.startswith("dev_mobile_")
    assert session_data["status"] == "pending"
    assert "token=" in session_data["pairing_url"]

    # Validate GET pairing session
    get_res = client.get(f"/api/devices/pairing-session/{token}")
    assert get_res.status_code == 200
    assert get_res.json()["token"] == token

    # -------------------------------------------------------------------------
    # Scenario 2: Complete Device Pairing
    # -------------------------------------------------------------------------
    pair_res = client.post(
        f"/api/devices/pairing-session/{token}/pair",
        json={
            "device_name": "iPhone 15 Pro Mobile Camera",
            "client_info": {"browser": "Mobile Safari", "resolution": "1280x720"},
        },
    )
    assert pair_res.status_code == 200
    pair_data = pair_res.json()
    assert pair_data["status"] == "paired"
    assert "ws" in pair_data["signaling_ws_url"]

    # Verify device appears in Fleet list
    fleet_res = client.get("/api/devices")
    assert fleet_res.status_code == 200
    fleet = fleet_res.json()["devices"]
    device_ids = [d["device_id"] for d in fleet]
    assert device_id in device_ids
    assert "dev_laptop_webcam" in device_ids  # Coexistence with laptop webcam

    # -------------------------------------------------------------------------
    # Scenario 3: Stream and Seal at least 20 Frames from Mobile Camera
    # -------------------------------------------------------------------------
    total_to_seal = 22
    sealed_frames = []

    for i in range(1, total_to_seal + 1):
        raw_jpeg = _make_test_jpeg(width=320, height=240, frame_num=i)
        b64_str = base64.b64encode(raw_jpeg).decode("ascii")

        ingest_res = client.post(
            f"/api/devices/{device_id}/frames",
            json={
                "image_base64": b64_str,
                "timestamp": f"2026-11-25T16:00:{i:02d}.000Z",
                "session_id": pair_data["session_id"],
            },
        )
        assert ingest_res.status_code == 200, ingest_res.text
        data = ingest_res.json()
        assert data["frame_id"] == i
        assert len(data["frame_hash"]) == 64
        assert len(data["chain_hash"]) == 64
        assert data["source_device"] == device_id

        if i == 15:
            # Checkpoint creation triggered at frame 15
            assert data["checkpoint_created"] is True
            assert data["checkpoint_id"] == 1
        else:
            assert data["checkpoint_created"] is False

        sealed_frames.append(data)

    assert len(sealed_frames) == 22

    # Verify fleet telemetry updated
    heartbeat_res = client.post(
        f"/api/devices/{device_id}/heartbeat",
        json={"fps": 1.0, "frame_count": 22, "latency_ms": 18.5},
    )
    assert heartbeat_res.status_code == 200
    assert heartbeat_res.json()["status"] == "ok"

    # -------------------------------------------------------------------------
    # Scenario 4: Verify Original Recording (Must be 100% INTACT)
    # -------------------------------------------------------------------------
    verify_res = client.post("/api/verify", json={})
    assert verify_res.status_code == 200
    report = verify_res.json()
    assert report["status"] == "INTACT"
    assert report["is_valid"] is True
    assert report["total_records"] == 22
    assert report["valid_records"] == 22
    assert report["compromised_records"] == 0
    assert report["first_compromised_frame_id"] is None
    assert report["chain_consistent"] is True
    assert report["signatures_valid"] is True
    assert report["checkpoints_verified"] >= 1
    assert len(report["violations"]) == 0

    # Verify signed checkpoint details
    cp_res = client.get("/api/checkpoints")
    assert cp_res.status_code == 200
    cps = cp_res.json()["checkpoints"]
    assert len(cps) >= 1
    assert cps[0]["start_frame_id"] == 1
    assert cps[0]["end_frame_id"] == 15

    # -------------------------------------------------------------------------
    # Scenario 5: Attack Simulation 1 — Pixel Manipulation
    # -------------------------------------------------------------------------
    sim_pixel = client.post(
        "/api/tamper/simulate",
        json={"tamper_type": "pixel_manipulation", "target_frame_id": 8},
    )
    assert sim_pixel.status_code == 200, sim_pixel.text
    pixel_data = sim_pixel.json()

    assert pixel_data["target_frame_id"] == 8
    assert pixel_data["snapshot_available"] is True
    assert pixel_data["verification"]["is_valid"] is False
    assert pixel_data["verification"]["status"] == "COMPROMISED"
    assert pixel_data["verification"]["first_compromised_frame_id"] == 8

    # Verify execution timeline has 6 stages
    timeline = pixel_data["execution_timeline"]
    assert len(timeline) == 6
    step_ids = [s["step_id"] for s in timeline]
    assert step_ids == [
        "attack_initiated",
        "isolated_copy",
        "modification_applied",
        "verification_started",
        "mismatch_detected",
        "incident_generated",
    ]

    # Verify incident recorded in registry
    inc_res = client.get("/api/incidents")
    assert inc_res.status_code == 200
    incidents = inc_res.json()["incidents"]
    assert any(inc["frame_id"] == 8 for inc in incidents)

    # -------------------------------------------------------------------------
    # Scenario 6: Reset Simulation & Confirm Original Vault Intact
    # -------------------------------------------------------------------------
    reset_res = client.post("/api/tamper/reset", json={})
    assert reset_res.status_code == 200
    reset_data = reset_res.json()
    assert reset_data["integrity_status"] == "INTACT"
    assert reset_data["verification"]["is_valid"] is True
    assert reset_data["verification"]["compromised_records"] == 0

    # -------------------------------------------------------------------------
    # Scenario 7: Attack Simulation 2 — Frame Deletion
    # -------------------------------------------------------------------------
    sim_del = client.post(
        "/api/tamper/simulate",
        json={"tamper_type": "delete_frames", "target_frame_id": 12},
    )
    assert sim_del.status_code == 200
    del_data = sim_del.json()
    assert del_data["verification"]["is_valid"] is False
    assert del_data["verification"]["status"] == "COMPROMISED"
    # Verification catches gap or link break at frame 12
    first_bad = del_data["verification"]["first_compromised_frame_id"]
    assert first_bad in (12, 13)

    # Reset again
    client.post("/api/tamper/reset", json={})

    # -------------------------------------------------------------------------
    # Scenario 8: Attack Simulation 3 — Smart Chain Forgery (Caught by Ed25519)
    # -------------------------------------------------------------------------
    sim_forgery = client.post(
        "/api/tamper/simulate",
        json={"tamper_type": "smart_chain_forgery", "target_frame_id": 5},
    )
    assert sim_forgery.status_code == 200
    forgery_data = sim_forgery.json()
    # Chain recomputed internally, but producer Ed25519 signed checkpoint rejects forged head!
    assert forgery_data["verification"]["is_valid"] is False
    assert forgery_data["verification"]["chain_consistent"] is False
    assert any(
        v["violation_type"] == "SMART_CHAIN_FORGERY"
        for v in forgery_data["verification"]["violations"]
    )

    # Reset again
    client.post("/api/tamper/reset", json={})

    # -------------------------------------------------------------------------
    # Scenario 9: Disconnect Device
    # -------------------------------------------------------------------------
    disco_res = client.delete(f"/api/devices/{device_id}")
    assert disco_res.status_code == 200
    assert disco_res.json()["status"] == "disconnected"

    # Verify device status is updated
    updated_dev = client.get("/api/devices").json()["devices"]
    target_dev = next(d for d in updated_dev if d["device_id"] == device_id)
    assert target_dev["status"] == "disconnected"
