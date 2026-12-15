"""Phase 9: Security Hardening, Server-Enforced RBAC, Observer Auth & Multi-Device Isolation Tests."""

from __future__ import annotations

import base64
import json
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

from app.main import create_app


def _make_jpeg(label: str) -> bytes:
    img = np.zeros((160, 240, 3), dtype=np.uint8)
    img[:, :] = (25, 65, 95)
    cv2.putText(img, label, (15, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok
    return bytes(buf)


def test_phase9_rbac_observer_camera_ws_webrtc_revocation_and_shutdown(tmp_path: Path) -> None:
    app = create_app(
        db_path=tmp_path / "phase9.db",
        keys_dir=tmp_path / "keys",
        uploads_dir=tmp_path / "uploads",
    )

    with TestClient(app) as client:
        # 1. Host bootstrap works on trusted loopback ONLY, blocked from remote LAN
        bad_boot = client.post(
            "/api/auth/host/bootstrap",
            headers={"Host": "192.168.1.50:5173", "X-Real-IP": "192.168.1.88"},
        )
        assert bad_boot.status_code == 403

        boot = client.post("/api/auth/host/bootstrap")
        assert boot.status_code == 200
        host_token = boot.json()["host_token"]
        assert host_token.startswith("fshost_")
        host_hdr = {"Authorization": f"Bearer {host_token}"}

        # 2. Pair Phone 1 & Phone 2 (HOST role)
        p1_sess = client.post(
            "/api/devices/pairing-session",
            json={"device_name": "Phone 1", "ttl_seconds": 300},
            headers=host_hdr,
        ).json()
        p2_sess = client.post(
            "/api/devices/pairing-session",
            json={"device_name": "Phone 2", "ttl_seconds": 300},
            headers=host_hdr,
        ).json()

        d1 = client.post(
            f"/api/devices/pairing-session/{p1_sess['token']}/pair",
            json={"device_name": "Phone 1", "camera_facing": "environment"},
        ).json()
        d2 = client.post(
            f"/api/devices/pairing-session/{p2_sess['token']}/pair",
            json={"device_name": "Phone 2", "camera_facing": "user"},
        ).json()

        # Confirm neither host_token nor reconnect_token is stored plaintext in SQLite
        with app.state.ctx.db._connect() as conn:
            auth_dump = json.dumps([dict(r) for r in conn.execute("SELECT * FROM auth_tokens").fetchall()])
            dev_dump = json.dumps([dict(r) for r in conn.execute("SELECT * FROM devices").fetchall()], default=str)
            ps_dump = json.dumps([dict(r) for r in conn.execute("SELECT * FROM pairing_sessions").fetchall()], default=str)
        assert host_token not in auth_dump
        assert d1["reconnect_token"] not in dev_dump
        assert d1["reconnect_token"] not in ps_dump
        assert d2["reconnect_token"] not in dev_dump

        # Seed valid sealed production frames on Phone 1 so frames/verify endpoints have real data
        for idx in range(1, 5):
            r = client.post(
                f"/api/devices/{d1['device_id']}/frames",
                headers={"Authorization": f"Bearer {d1['reconnect_token']}"},
                json={
                    "image_base64": base64.b64encode(_make_jpeg(f"P1 #{idx}")).decode("ascii"),
                    "session_id": d1["session_id"],
                    "reconnect_token": d1["reconnect_token"],
                    "client_seq": idx,
                },
            )
            assert r.status_code == 200

        # 3. Mint Observer invite & claim once via exchange endpoint
        inv = client.post(
            "/api/auth/observer-session",
            json={"label": "Judge Laptop 2"},
            headers=host_hdr,
        ).json()
        invite_code = inv["invite_code"]
        assert invite_code.startswith("obsinv_")
        assert f"obs={invite_code}" in inv["observer_url"]

        with app.state.ctx.db._connect() as conn:
            obs_dump = json.dumps([dict(r) for r in conn.execute("SELECT * FROM auth_tokens").fetchall()])
        assert invite_code not in obs_dump

        # Claim invite -> returns fsobs_ Bearer + HttpOnly cookie
        exch = client.post(
            "/api/auth/observer/exchange",
            json={"invite_code": invite_code},
        )
        assert exch.status_code == 200, exch.text
        obs_data = exch.json()
        obs_token = obs_data["session_token"]
        observer_id = obs_data["observer_id"]
        assert obs_token.startswith("fsobs_")

        # Ensure raw observer session token is never stored plaintext in SQLite
        with app.state.ctx.db._connect() as conn:
            obs_dump_after = json.dumps([dict(r) for r in conn.execute("SELECT * FROM auth_tokens").fetchall()])
        assert obs_token not in obs_dump_after
        assert invite_code not in obs_dump_after

        # Single-use invite replay protection
        replay_inv = client.post("/api/auth/observer/exchange", json={"invite_code": invite_code})
        assert replay_inv.status_code == 401

        obs_hdr = {"Authorization": f"Bearer {obs_token}"}

        # 4. Observer READ permissions work cleanly & contain zero secrets
        for get_path in (
            "/api/auth/status",
            "/api/system/health",
            "/api/stream/status",
            "/api/frames",
            "/api/chain",
            "/api/sources",
            f"/api/sources/{d1['source_id']}/chain",
            "/api/devices",
            "/api/checkpoints",
            "/api/checkpoints/public-key",
            "/api/incidents",
            "/api/reports/export",
            "/api/replay/sessions",
            "/api/videos",
            "/api/references",
        ):
            resp = client.get(get_path, headers=obs_hdr)
            assert resp.status_code == 200, f"Observer GET {get_path} failed: {resp.status_code} {resp.text}"
            body_txt = resp.text
            assert d1["reconnect_token"] not in body_txt
            assert d2["reconnect_token"] not in body_txt
            assert host_token not in body_txt
            assert "PRIVATE KEY" not in body_txt

        # Verify operational health telemetry omits fake CPU/RAM and exposes real DB + RBAC
        health = client.get("/api/system/health", headers=obs_hdr).json()
        assert health["database"]["ok"] is True
        assert health["principal"]["role"] == "observer"
        assert "cpu" not in json.dumps(health).lower()
        assert "memory" not in json.dumps(health).lower()

        # 5. Direct HTTP mutation & Host-only route rejection for OBSERVER (403 OBSERVER_READ_ONLY)
        observer_forbidden = [
            ("POST", "/api/stream/start", {"source": "synthetic"}),
            ("POST", "/api/stream/stop", {}),
            ("POST", "/api/verify", {}),
            ("POST", f"/api/sources/{d1['source_id']}/verify", {}),
            ("POST", "/api/checkpoints/verify", {}),
            ("POST", "/api/tamper/simulate", {"tamper_type": "pixel_manipulation"}),
            ("POST", "/api/tamper/reset", {}),
            ("POST", "/api/devices/pairing-session", {"device_name": "Rogue"}),
            ("GET", f"/api/devices/pairing-session/{p1_sess['token']}", None),
            ("POST", f"/api/devices/pairing-session/{p1_sess['token']}/pair", {}),
            ("POST", "/api/devices/cleanup", None),
            ("POST", f"/api/devices/{d1['device_id']}/command", {"command": "stop"}),
            ("DELETE", f"/api/devices/{d1['device_id']}", None),
            ("POST", f"/api/devices/{d1['device_id']}/frames", {"image_base64": "ZmFrZQ=="}),
            ("POST", f"/api/devices/{d1['device_id']}/state", {"status": "paused"}),
            ("POST", f"/api/devices/{d1['device_id']}/heartbeat", {"fps": 1.0}),
            ("POST", f"/api/devices/{d1['device_id']}/reconnect", {"reconnect_token": "rec_fake"}),
            ("POST", "/api/videos/vid_fake/analyze", {"mode": "inspect_unreferenced"}),
            ("POST", "/api/videos/vid_fake/extract", {}),
            ("POST", "/api/videos/vid_fake/cancel", {}),
            ("POST", "/api/assessment/analyze", {"upload_id": "vid_fake"}),
            ("POST", "/api/frames/1/crop", {"x": 0, "y": 0, "width": 10, "height": 10}),
            ("POST", "/api/auth/observer-session", {"label": "Rogue Observer"}),
            ("GET", "/api/auth/observers", None),
            ("POST", f"/api/auth/observers/{observer_id}/revoke", {}),
            ("POST", "/api/auth/session", {"label": "Hijack"}),
            ("POST", "/api/auth/session/shutdown", {}),
            ("POST", "/api/auth/host/bootstrap", {}),
            ("POST", "/api/auth/host/lock", {"locked": False}),
        ]
        for method, path, payload in observer_forbidden:
            resp = client.request(method, path, headers=obs_hdr, json=payload)
            assert resp.status_code == 403, f"Expected 403 for Observer {method} {path}, got {resp.status_code}: {resp.text}"

        # File upload also forbidden for Observer
        up_obs = client.post(
            "/api/videos/upload",
            headers=obs_hdr,
            files={"file": ("clip.mp4", b"fakevideo", "video/mp4")},
        )
        assert up_obs.status_code == 403

        # Verify HttpOnly Observer cookie works automatically without Bearer header, then clear cookies for strict anonymous checks
        assert client.get("/api/frames").status_code == 200
        client.cookies.clear()

        # 6. Anonymous remote LAN requests rejected (401); strict host lock enforced even on loopback
        lan_hdr = {"Host": "192.168.1.50:5173", "X-Real-IP": "192.168.1.99"}
        assert client.get("/api/frames", headers=lan_hdr).status_code == 401
        assert client.post("/api/tamper/simulate", headers=lan_hdr, json={"tamper_type": "pixel_manipulation"}).status_code == 401
        # Remote anonymous camera call without token ALSO rejected cleanly
        assert client.post(
            f"/api/devices/{d1['device_id']}/frames",
            headers=lan_hdr,
            json={"image_base64": base64.b64encode(_make_jpeg("ANON")).decode("ascii"), "session_id": d1["session_id"]},
        ).status_code == 401

        assert client.post("/api/auth/host/lock", headers=host_hdr, json={"locked": True}).status_code == 200
        # Loopback request with NO Host header token is now rejected with 401, but explicit Host token passes!
        assert client.get("/api/frames").status_code == 401
        assert client.get("/api/frames", headers=host_hdr).status_code == 200
        assert client.post("/api/auth/host/lock", headers=host_hdr, json={"locked": False}).status_code == 200

        # 7. Camera Source permissions & cross-device isolation
        cam1_hdr = {"Authorization": f"Bearer {d1['reconnect_token']}"}
        assert client.get("/api/frames", headers=cam1_hdr).status_code == 403
        assert client.post("/api/verify", headers=cam1_hdr, json={}).status_code == 403
        assert client.post(
            f"/api/devices/{d2['device_id']}/frames",
            headers=cam1_hdr,
            json={"image_base64": base64.b64encode(_make_jpeg("SPOOF")).decode("ascii"), "session_id": d2["session_id"]},
        ).status_code == 403
        assert client.post(
            f"/api/devices/{d2['device_id']}/state",
            headers=cam1_hdr,
            json={"status": "paused"},
        ).status_code == 403

        # 8. WebSocket /ws/live + WebRTC /ws/signaling authorization & redaction
        # Anonymous LAN WS (empty cookie jar) rejected cleanly
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws/live", headers=lan_hdr):
                pass
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(f"/ws/signaling/{d1['channel_id']}?role=receiver", headers=lan_hdr):
                pass

        # Mint single-use WS tickets for Observer and Host
        t_obs = client.post("/api/auth/ws-ticket", headers=obs_hdr).json()["ticket"]
        t_obs_sig = client.post("/api/auth/ws-ticket", headers=obs_hdr).json()["ticket"]

        # Observer cannot connect as WebRTC sender!
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(
                f"/ws/signaling/{d1['channel_id']}?role=sender&ticket={t_obs_sig}"
            ):
                pass

        # Observer CAN subscribe on /ws/live & /ws/signaling?role=receiver with sanitized pairing broadcasts & command block
        with client.websocket_connect(f"/ws/live?ticket={t_obs}") as ws_obs:
            assert ws_obs.receive_json()["event"] == "stream_status"
            assert ws_obs.receive_json()["event"] == "integrity_update"

            # Minting a new QR must NOT leak raw pairing token/URL over /ws/live
            p3 = client.post(
                "/api/devices/pairing-session",
                json={"device_name": "Phone 3"},
                headers=host_hdr,
            ).json()
            ev = None
            for _ in range(5):
                candidate = ws_obs.receive_json()
                assert p3["token"] not in json.dumps(candidate)
                assert "?token=" not in json.dumps(candidate)
                if candidate.get("event") == "pairing_session_created":
                    ev = candidate
                    break
            assert ev is not None and ev["event"] == "pairing_session_created"

            # Replayed WS ticket rejected cleanly
            with pytest.raises(WebSocketDisconnect):
                with client.websocket_connect(f"/ws/live?ticket={t_obs}", headers=lan_hdr):
                    pass

            # Observer WebRTC receiver cannot send remote_command to phone sender
            t_obs_sig2 = client.post("/api/auth/ws-ticket", headers=obs_hdr).json()["ticket"]
            with client.websocket_connect(
                f"/ws/signaling/{d1['channel_id']}?role=sender&peer_id=p1_snd&token={d1['reconnect_token']}"
            ) as sig_snd, client.websocket_connect(
                f"/ws/signaling/{d1['channel_id']}?role=receiver&peer_id=obs_rx&ticket={t_obs_sig2}"
            ) as sig_rx:
                assert sig_snd.receive_json()["type"] == "welcome"
                assert sig_rx.receive_json()["type"] == "welcome"
                assert sig_snd.receive_json()["type"] == "viewer_joined"

                sig_rx.send_json({"type": "remote_command", "command": "stop", "to_peer_id": "p1_snd"})
                err_msg = sig_rx.receive_json()
                assert err_msg["type"] == "error"
                assert err_msg["code"] == "RECEIVER_CONTROL_FORBIDDEN"

                # Confirm sender received ping only — zero remote_command relayed!
                sig_snd.send_json({"type": "ping"})
                assert sig_snd.receive_json()["type"] == "pong"

        # 9. Observer revocation severs active WS and blocks HTTP immediately (401 OBSERVER_REVOKED)
        t_obs_rev = client.post("/api/auth/ws-ticket", headers=obs_hdr).json()["ticket"]
        with client.websocket_connect(f"/ws/live?ticket={t_obs_rev}") as ws_rev:
            ws_rev.receive_json()
            ws_rev.receive_json()
            rev_res = client.post(f"/api/auth/observers/{observer_id}/revoke", headers=host_hdr)
            assert rev_res.status_code == 200
            ev_rev = None
            for _ in range(5):
                candidate = ws_rev.receive_json()
                if candidate.get("event") == "observer_revoked":
                    ev_rev = candidate
                    break
            assert ev_rev is not None and ev_rev["event"] == "observer_revoked"

        after_rev = client.get("/api/frames", headers=obs_hdr)
        assert after_rev.status_code == 401
        assert after_rev.json()["error"]["code"] == "OBSERVER_REVOKED"

        # 10. Expired observer invite/token rejection
        exp_inv = client.post(
            "/api/auth/observer-session",
            json={"label": "Expiring Obs"},
            headers=host_hdr,
        ).json()
        past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        with app.state.ctx.db._connect() as conn:
            conn.execute(
                "UPDATE auth_tokens SET invite_expires_at = ? WHERE token_id = ?",
                (past_iso, exp_inv["observer_id"]),
            )
        exp_exch = client.post("/api/auth/observer/exchange", json={"invite_code": exp_inv["invite_code"]})
        assert exp_exch.status_code == 401
        assert "EXPIRED" in exp_exch.json()["error"]["code"]

        # 11. Host session shutdown revokes fresh observer, disconnects cameras & preserves vault
        inv2 = client.post("/api/auth/observer-session", json={"label": "Obs 2"}, headers=host_hdr).json()
        obs2_tok = client.post(
            "/api/auth/observer/exchange",
            json={"invite_code": inv2["invite_code"]},
        ).json()["session_token"]
        obs2_hdr = {"Authorization": f"Bearer {obs2_tok}"}
        assert client.get("/api/stream/status", headers=obs2_hdr).status_code == 200

        shut = client.post("/api/auth/session/shutdown", headers=host_hdr)
        assert shut.status_code == 200
        assert shut.json()["status"] == "shutdown"

        assert client.get("/api/stream/status", headers=obs2_hdr).status_code == 401
        client.cookies.clear()
        assert client.post(
            f"/api/devices/{d1['device_id']}/reconnect",
            headers=cam1_hdr,
            json={"reconnect_token": d1["reconnect_token"]},
        ).status_code == 410
        assert client.post(
            f"/api/devices/{d1['device_id']}/reconnect",
            json={"reconnect_token": d1["reconnect_token"]},
        ).status_code == 410

        # Original production evidence remains 100% cryptographically verifiable by Host
        ver_after = client.post("/api/verify", headers=host_hdr, json={}).json()
        assert ver_after["is_valid"] is True
        assert ver_after["total_records"] == 4
