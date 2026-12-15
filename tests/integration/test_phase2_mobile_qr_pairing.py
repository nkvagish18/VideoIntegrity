"""Phase 2: Mobile Camera QR Pairing, WebRTC Signaling, Reconnect & Session Isolation Tests."""

from __future__ import annotations

import base64
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import CERTS_DIR
from app.main import create_app
from app.services.network import ensure_local_https_certs


def _make_jpeg(label: str) -> bytes:
    img = np.zeros((180, 240, 3), dtype=np.uint8)
    img[:, :] = (25, 65, 95)
    cv2.putText(img, label, (15, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok
    return bytes(buf)


def test_phase2_two_phones_simultaneous_multi_viewer_and_session_isolation(tmp_path: Path) -> None:
    app = create_app(
        db_path=tmp_path / "phase2.db",
        keys_dir=tmp_path / "keys",
        uploads_dir=tmp_path / "uploads",
    )
    ensure_local_https_certs(CERTS_DIR)

    with TestClient(app) as client:
        # 1. Network discovery + public Dev CA download (never private key)
        net = client.get("/api/devices/network-info")
        assert net.status_code == 200
        net_data = net.json()
        assert net_data["https_configured"] is True
        if net_data["detected_lan_ips"]:
            assert "localhost" not in net_data["recommended_pairing_origin"]
            assert net_data["recommended_pairing_origin"].startswith("https://")

        ca = client.get("/api/devices/ca-cert")
        assert ca.status_code == 200
        assert b"BEGIN CERTIFICATE" in ca.content
        assert b"PRIVATE KEY" not in ca.content

        # 2. Generate temporary pairing sessions for Phone 1 and Phone 2
        p1_sess = client.post("/api/devices/pairing-session", json={"device_name": "Phone 1", "ttl_seconds": 300}).json()
        p2_sess = client.post("/api/devices/pairing-session", json={"device_name": "Phone 2", "ttl_seconds": 300}).json()

        assert p1_sess["device_id"] != p2_sess["device_id"]
        assert p1_sess["source_id"] != p2_sess["source_id"]
        assert p1_sess["channel_id"] != p2_sess["channel_id"]
        assert p1_sess["token"] != p2_sess["token"]
        assert p1_sess["https_enabled"] is True
        # Ensure device_id does not leak pairing token secret
        assert p1_sess["token"][5:13] not in p1_sess["device_id"]

        # 3. Complete pairing for BOTH phones simultaneously
        pair1 = client.post(
            f"/api/devices/pairing-session/{p1_sess['token']}/pair",
            json={"device_name": "Phone 1", "camera_facing": "environment"},
        )
        assert pair1.status_code == 200
        d1 = pair1.json()
        assert d1["reconnect_token"].startswith("rec_")
        assert d1["source_id"] == p1_sess["source_id"]

        pair2 = client.post(
            f"/api/devices/pairing-session/{p2_sess['token']}/pair",
            json={"device_name": "Phone 2", "camera_facing": "user"},
        )
        assert pair2.status_code == 200
        d2 = pair2.json()
        assert d2["reconnect_token"].startswith("rec_")
        assert d2["session_id"] != d1["session_id"]

        # Single-use QR enforcement: second claim of Phone 1's QR must fail
        reuse = client.post(f"/api/devices/pairing-session/{p1_sess['token']}/pair", json={})
        assert reuse.status_code == 400

        # Both phones visible simultaneously in Device Manager list
        fleet = client.get("/api/devices").json()["devices"]
        fleet_by_id = {d["device_id"]: d for d in fleet}
        assert d1["device_id"] in fleet_by_id
        assert d2["device_id"] in fleet_by_id
        assert fleet_by_id[d1["device_id"]]["source_id"] == d1["source_id"]
        assert fleet_by_id[d2["device_id"]]["source_id"] == d2["source_id"]

        # 4. Session isolation on signaling WebSocket: Phone 2 token CANNOT join Phone 1 sender channel
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(
                f"/ws/signaling/{d1['channel_id']}?role=sender&token={d2['reconnect_token']}"
            ):
                pass

        # 5. Simultaneous multi-viewer WebRTC signaling (Laptop 1 Host + Laptop 2 Viewer on Phone 1 & Phone 2)
        with client.websocket_connect(
            f"/ws/signaling/{d1['channel_id']}?role=sender&peer_id=phone1_sender&token={d1['reconnect_token']}"
        ) as ws_p1, client.websocket_connect(
            f"/ws/signaling/{d2['channel_id']}?role=sender&peer_id=phone2_sender&token={d2['reconnect_token']}"
        ) as ws_p2, client.websocket_connect(
            f"/ws/signaling/{d1['channel_id']}?role=receiver&peer_id=laptop1_view1"
        ) as ws_l1_v1, client.websocket_connect(
            f"/ws/signaling/{d1['channel_id']}?role=receiver&peer_id=laptop2_view1"
        ) as ws_l2_v1, client.websocket_connect(
            f"/ws/signaling/{d2['channel_id']}?role=receiver&peer_id=laptop1_view2"
        ) as ws_l1_v2:
            assert ws_p1.receive_json()["type"] == "welcome"
            assert ws_p2.receive_json()["type"] == "welcome"
            assert ws_l1_v1.receive_json()["type"] == "welcome"
            assert ws_l2_v1.receive_json()["type"] == "welcome"
            assert ws_l1_v2.receive_json()["type"] == "welcome"

            # Sender notifies of viewers joining on channel 1
            j1 = ws_p1.receive_json()
            j2 = ws_p1.receive_json()
            assert {j1["peer_id"], j2["peer_id"]} == {"laptop1_view1", "laptop2_view1"}

            # Targeted SDP offer from Phone 1 ONLY reaches Laptop 2 viewer when to_peer_id=laptop2_view1
            ws_p1.send_json({"type": "offer", "to_peer_id": "laptop2_view1", "sdp": {"type": "offer", "sdp": "v=0-p1-l2"}})
            relayed = ws_l2_v1.receive_json()
            assert relayed["type"] == "offer"
            assert relayed["from_peer_id"] == "phone1_sender"
            assert relayed["sdp"]["sdp"] == "v=0-p1-l2"

            # Remote start/stop control command reaches Phone 1 sender cleanly
            cmd_res = client.post(
                f"/api/devices/{d1['device_id']}/command",
                json={"command": "switch_camera", "camera_facing": "user"},
            )
            assert cmd_res.status_code == 200
            assert cmd_res.json()["delivered"] is True
            cmd_msg = ws_p1.receive_json()
            assert cmd_msg["type"] == "remote_command"
            assert cmd_msg["command"] == "switch_camera"

            # Phone 2 signaling stays isolated on chan 2
            ws_p2.send_json({"type": "offer", "to_peer_id": "laptop1_view2", "sdp": {"type": "offer", "sdp": "v=0-p2-l1"}})
            j_p2 = ws_p2.receive_json()
            assert j_p2["peer_id"] == "laptop1_view2"
            relayed_p2 = ws_l1_v2.receive_json()
            assert relayed_p2["from_peer_id"] == "phone2_sender"
            assert relayed_p2["sdp"]["sdp"] == "v=0-p2-l1"

        # 6. Simultaneous live frame ingestion + session isolation enforcement
        for idx in range(1, 5):
            b64_1 = base64.b64encode(_make_jpeg(f"PHONE1 #{idx}")).decode("ascii")
            r1 = client.post(
                f"/api/devices/{d1['device_id']}/frames",
                json={"image_base64": b64_1, "session_id": d1["session_id"], "reconnect_token": d1["reconnect_token"]},
            )
            assert r1.status_code == 200
            assert r1.json()["source_id"] == d1["source_id"]

            b64_2 = base64.b64encode(_make_jpeg(f"PHONE2 #{idx}")).decode("ascii")
            r2 = client.post(
                f"/api/devices/{d2['device_id']}/frames",
                json={"image_base64": b64_2, "session_id": d2["session_id"], "reconnect_token": d2["reconnect_token"]},
            )
            assert r2.status_code == 200
            assert r2.json()["source_id"] == d2["source_id"]

        # Cross-session injection attempt MUST be blocked (Phone 2 session_id sent to Phone 1)
        cross_bad = client.post(
            f"/api/devices/{d1['device_id']}/frames",
            json={
                "image_base64": base64.b64encode(_make_jpeg("SPOOF")).decode("ascii"),
                "session_id": d2["session_id"],
            },
        )
        assert cross_bad.status_code == 403

        # Fleet verification MUST succeed across BOTH independent mobile sessions
        ver_all = client.post("/api/verify", json={}).json()
        assert ver_all["is_valid"] is True
        assert ver_all["total_records"] == 8
        assert ver_all["valid_records"] == 8

        # Per-device chain filtering & verification
        ver_p1 = client.post("/api/verify", json={"device_id": d1["device_id"]}).json()
        assert ver_p1["is_valid"] is True
        assert ver_p1["total_records"] == 4

        # 7. Camera permission error & Start/Stop state reporting
        perm_res = client.post(
            f"/api/devices/{d1['device_id']}/state",
            json={
                "status": "permission_denied",
                "reconnect_token": d1["reconnect_token"],
                "last_error": "Camera permission blocked on Phone 1",
            },
        )
        assert perm_res.status_code == 200
        assert perm_res.json()["device"]["status"] == "permission_denied"
        assert "blocked" in perm_res.json()["device"]["last_error"].lower()

        pause_res = client.post(
            f"/api/devices/{d1['device_id']}/state",
            json={"status": "paused", "reconnect_token": d1["reconnect_token"], "camera_facing": "user"},
        )
        assert pause_res.status_code == 200
        assert pause_res.json()["device"]["status"] == "paused"
        assert pause_res.json()["device"]["camera_facing"] == "user"

        # 8. Reconnect after temporary network drop (Phone 1 valid token succeeds, wrong token rejected)
        bad_rec = client.post(
            f"/api/devices/{d1['device_id']}/reconnect",
            json={"reconnect_token": d2["reconnect_token"]},
        )
        assert bad_rec.status_code == 403

        ok_rec = client.post(
            f"/api/devices/{d1['device_id']}/reconnect",
            json={"reconnect_token": d1["reconnect_token"]},
        )
        assert ok_rec.status_code == 200
        assert ok_rec.json()["session_id"] == d1["session_id"]
        assert ok_rec.json()["source_id"] == d1["source_id"]

        # 9. Disconnect Phone 1 & verify token revoked + reconnect blocked + cleanup works
        dc1 = client.delete(f"/api/devices/{d1['device_id']}")
        assert dc1.status_code == 200

        after_dc = client.post(
            f"/api/devices/{d1['device_id']}/reconnect",
            json={"reconnect_token": d1["reconnect_token"]},
        )
        assert after_dc.status_code == 410

        # Phone 2 still works independently after Phone 1 disconnected!
        r2_after = client.post(
            f"/api/devices/{d2['device_id']}/frames",
            json={
                "image_base64": base64.b64encode(_make_jpeg("PHONE2 STILL LIVE")).decode("ascii"),
                "session_id": d2["session_id"],
                "reconnect_token": d2["reconnect_token"],
            },
        )
        assert r2_after.status_code == 200

        # Cleanup purges disconnected Phone 1 row while leaving live Phone 2 untouched
        clean_res = client.post("/api/devices/cleanup?purge_disconnected=true").json()
        assert clean_res["purged_devices"] >= 1
        rem_ids = {d["device_id"] for d in client.get("/api/devices").json()["devices"]}
        assert d1["device_id"] not in rem_ids
        assert d2["device_id"] in rem_ids

        # 10. Session expiration cleanup test
        exp_sess = client.post("/api/devices/pairing-session", json={"device_name": "Expiring Node", "ttl_seconds": 60}).json()
        past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        with app.state.ctx.db._connect() as conn:
            conn.execute("UPDATE pairing_sessions SET expires_at = ? WHERE token = ?", (past_iso, exp_sess["token"]))

        exp_get = client.get(f"/api/devices/pairing-session/{exp_sess['token']}")
        assert exp_get.status_code == 200
        assert exp_get.json()["status"] == "expired"
        exp_pair = client.post(f"/api/devices/pairing-session/{exp_sess['token']}/pair", json={})
        assert exp_pair.status_code == 400
