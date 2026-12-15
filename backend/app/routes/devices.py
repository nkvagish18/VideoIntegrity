"""Device management, QR mobile pairing, reconnect, cleanup, and multi-source ingestion routes."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import logging
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse

from app.config import CERTS_DIR, FRONTEND_PORT, PORT
from app.database.db import ClientHashMismatchError, SequenceConflictError
from app.models.schemas import (
    AlertSeverity,
    DeviceCommandRequest,
    DeviceHeartbeatRequest,
    DeviceIngestFrameRequest,
    DeviceIngestFrameResponse,
    DeviceItem,
    DeviceReconnectRequest,
    DeviceReconnectResponse,
    DevicesListResponse,
    DeviceStateUpdateRequest,
    PairingCompleteRequest,
    PairingCompleteResponse,
    PairingSessionCreateRequest,
    PairingSessionResponse,
)
from app.routes import signaling
from app.security.auth import (
    AuthPrincipal,
    authorize_camera_or_host,
    require_host,
    require_observer_or_host,
    require_pairing_access,
)
from app.services.hashing import utc_now_iso
from app.services.network import get_network_info, resolve_pairing_origin

logger = logging.getLogger("frameseal.devices")

router = APIRouter(prefix="/api/devices", tags=["devices"])


def _build_pairing_url(request: Request, token: str, *, origin_override: Optional[str] = None) -> tuple[str, bool]:
    origin, meta = resolve_pairing_origin(
        certs_dir=CERTS_DIR,
        frontend_port=FRONTEND_PORT,
        request_host=request.headers.get("host"),
        request_scheme=request.url.scheme,
        forwarded_proto=request.headers.get("x-forwarded-proto"),
        custom_origin=origin_override,
    )
    return f"{origin}/pair?token={token}", origin.startswith("https://") or bool(meta["https_configured"])


def _build_signaling_url(request: Request, channel_id: str) -> str:
    host = request.headers.get("host", f"localhost:{PORT}")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    ws_scheme = "wss" if "https" in proto.lower() else "ws"
    return f"{ws_scheme}://{host}/ws/signaling/{channel_id}"


def _emit_device_connected(ctx: Any, payload: dict[str, Any]) -> None:
    ctx.ws.broadcast_threadsafe(
        "device_connected",
        {
            "device_id": payload.get("device_id"),
            "source_id": payload.get("source_id") or payload.get("device_id"),
            "device_name": payload.get("device_name"),
            "device_type": payload.get("device_type", "mobile_camera"),
            "channel_id": payload.get("channel_id"),
            "session_id": payload.get("session_id"),
            "status": payload.get("status", "connected"),
            "fps": payload.get("fps", 0.0),
            "frame_count": payload.get("frame_count", 0),
            "last_heartbeat": payload.get("last_heartbeat") or utc_now_iso(),
        },
    )


@router.get("/network-info")
async def device_network_info(request: Request) -> dict[str, Any]:
    """Return LAN IP discovery, HTTPS readiness, and CA certificate download info for mobile pairing."""
    return get_network_info(
        certs_dir=CERTS_DIR,
        frontend_port=FRONTEND_PORT,
        backend_port=PORT,
        request_host=request.headers.get("host"),
        request_scheme=request.url.scheme,
        forwarded_proto=request.headers.get("x-forwarded-proto"),
    )


@router.get("/ca-cert")
async def download_dev_ca_cert() -> FileResponse:
    """Serve only the public local development Root CA certificate (never private keys)."""
    ca_path = CERTS_DIR / "frameseal-dev-ca.crt"
    if not ca_path.is_file():
        raise HTTPException(status_code=404, detail="Local Dev CA certificate has not been generated yet.")
    return FileResponse(
        path=str(ca_path),
        media_type="application/x-x509-ca-cert",
        filename="frameseal-dev-ca.crt",
    )


@router.post("/cleanup")
async def cleanup_device_sessions(
    request: Request,
    purge_disconnected: bool = Query(default=True),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Expire old pairing tokens and clean up disconnected/stale mobile device sessions."""
    ctx = request.app.state.ctx
    summary = ctx.db.cleanup_sessions(purge_disconnected=purge_disconnected)
    for item in summary.get("marked_disconnected", []):
        await signaling.close_channel(item.get("channel_id"), reason=f"Session {item.get('reason')}")
        if item.get("reason") == "heartbeat_timeout":
            await ctx.ws.broadcast(
                "stream_interrupted",
                {
                    "device_id": item.get("device_id"),
                    "source_id": item.get("device_id"),
                    "reason": "Device heartbeat timeout",
                    "interrupted_at": utc_now_iso(),
                },
            )
    ctx.ws.broadcast_threadsafe("devices_cleaned", summary)
    ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())
    return {"status": "ok", **summary}


@router.post("/pairing-session", response_model=PairingSessionResponse)
async def create_pairing_session(
    request: Request,
    body: PairingSessionCreateRequest = Body(default_factory=PairingSessionCreateRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> PairingSessionResponse:
    ctx = request.app.state.ctx
    ctx.db.cleanup_sessions(purge_disconnected=False)
    session = ctx.db.create_pairing_session(
        device_name=body.device_name or "Mobile Camera",
        ttl_seconds=body.ttl_seconds,
    )

    pairing_url, https_enabled = _build_pairing_url(
        request,
        session["token"],
        origin_override=body.origin_override,
    )

    # SECURITY: Never leak raw pairing token or pairing_url over shared /ws/live
    await ctx.ws.broadcast(
        "pairing_session_created",
        {
            "channel_id": session["channel_id"],
            "device_id": session["device_id"],
            "source_id": session["source_id"],
            "device_name": session["device_name"],
            "expires_at": session["expires_at"],
            "expires_in_sec": session["expires_in_sec"],
            "status": session["status"],
        },
    )

    return PairingSessionResponse(
        token=session["token"],
        channel_id=session["channel_id"],
        device_id=session["device_id"],
        source_id=session["source_id"],
        device_name=session["device_name"],
        pairing_url=pairing_url,
        expires_at=session["expires_at"],
        expires_in_sec=session["expires_in_sec"],
        status=session["status"],
        https_enabled=https_enabled,
    )


@router.get("/pairing-session/{token}", response_model=PairingSessionResponse)
async def get_pairing_session(
    request: Request,
    token: str,
    _principal: Optional[AuthPrincipal] = Depends(require_pairing_access),
) -> PairingSessionResponse:
    ctx = request.app.state.ctx
    session = ctx.db.get_pairing_session(token)
    if not session:
        raise HTTPException(status_code=404, detail="Pairing session not found or expired")

    pairing_url, https_enabled = _build_pairing_url(request, token)

    return PairingSessionResponse(
        token=session["token"],
        channel_id=session["channel_id"],
        device_id=session["device_id"],
        source_id=session.get("source_id"),
        device_name=session["device_name"],
        pairing_url=pairing_url,
        expires_at=session["expires_at"],
        expires_in_sec=session.get("expires_in_sec", 0),
        status=session["status"],
        https_enabled=https_enabled,
    )


@router.post("/pairing-session/{token}/pair", response_model=PairingCompleteResponse)
async def complete_pairing(
    request: Request,
    token: str,
    body: PairingCompleteRequest = Body(default_factory=PairingCompleteRequest),
    _principal: Optional[AuthPrincipal] = Depends(require_pairing_access),
) -> PairingCompleteResponse:
    ctx = request.app.state.ctx
    existing = ctx.db.get_pairing_session(token)
    if not existing:
        raise HTTPException(status_code=404, detail="Pairing session not found.")
    if existing["status"] == "expired":
        raise HTTPException(status_code=400, detail="Pairing QR code has expired. Generate a new QR code on the host.")
    if existing["status"] != "pending":
        raise HTTPException(status_code=400, detail="Unable to pair: session already claimed or disconnected.")

    session = ctx.db.complete_pairing(
        token=token,
        device_name=body.device_name,
        client_info=body.client_info,
        camera_facing=body.camera_facing,
    )
    if not session:
        raise HTTPException(status_code=400, detail="Unable to pair: session expired or already paired")

    signaling_ws_url = _build_signaling_url(request, session["channel_id"])

    paired_payload = {
        "device_id": session["device_id"],
        "source_id": session["source_id"],
        "device_name": session["device_name"],
        "device_type": "mobile_camera",
        "channel_id": session["channel_id"],
        "status": "paired",
        "session_id": session["session_id"],
    }
    ctx.ws.broadcast_threadsafe("device_paired", paired_payload)
    _emit_device_connected(ctx, {**paired_payload, "status": "connected"})
    ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())

    return PairingCompleteResponse(
        token=session["token"],
        device_id=session["device_id"],
        source_id=session["source_id"],
        device_name=session["device_name"],
        channel_id=session["channel_id"],
        status=session["status"],
        session_id=session["session_id"],
        reconnect_token=session["reconnect_token"],
        session_expires_at=session["session_expires_at"],
        signaling_ws_url=signaling_ws_url,
    )


@router.get("", response_model=DevicesListResponse)
async def list_devices(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> DevicesListResponse:
    ctx = request.app.state.ctx
    devices = ctx.db.list_devices(run_cleanup=True)
    return DevicesListResponse(
        total=len(devices),
        devices=[DeviceItem(**d) for d in devices],
    )


@router.post("/{device_id}/reconnect", response_model=DeviceReconnectResponse)
async def reconnect_device(
    request: Request,
    device_id: str,
    body: DeviceReconnectRequest,
) -> DeviceReconnectResponse:
    """Resume an active mobile camera session after network drop using its scoped reconnect_token."""
    authorize_camera_or_host(request, device_id, body_reconnect_token=body.reconnect_token)
    ctx = request.app.state.ctx
    code, device = ctx.db.reconnect_device(
        device_id=device_id,
        reconnect_token=body.reconnect_token,
        device_name=body.device_name,
        client_info=body.client_info,
    )
    if code == "NOT_FOUND":
        raise HTTPException(status_code=404, detail="Device not found.")
    if code == "INVALID_TOKEN":
        raise HTTPException(status_code=403, detail="Session isolation violation: invalid reconnect token for this device.")
    if code in ("DISCONNECTED", "EXPIRED"):
        raise HTTPException(status_code=410, detail=f"Session has been {code.lower()}. Scan a new QR code to pair again.")

    ctx.db.sync_source_state(device_id, status=device["status"], last_heartbeat=device["last_heartbeat"])
    signaling_ws_url = _build_signaling_url(request, str(device["channel_id"]))
    ctx.ws.broadcast_threadsafe(
        "device_reconnected",
        {
            "device_id": device["device_id"],
            "source_id": device["source_id"],
            "device_name": device["device_name"],
            "channel_id": device["channel_id"],
            "session_id": device["session_id"],
            "status": device["status"],
        },
    )
    _emit_device_connected(ctx, device)
    ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())

    return DeviceReconnectResponse(
        device_id=device["device_id"],
        source_id=device.get("source_id") or device["device_id"],
        device_name=device["device_name"],
        channel_id=device["channel_id"],
        session_id=device["session_id"],
        status=device["status"],
        session_expires_at=device["session_expires_at"],
        signaling_ws_url=signaling_ws_url,
    )


@router.post("/{device_id}/state")
async def update_device_state(
    request: Request,
    device_id: str,
    body: DeviceStateUpdateRequest,
) -> dict[str, Any]:
    """Report live camera connection state, permission errors, start/stop status, or facing mode."""
    authorize_camera_or_host(request, device_id, body_reconnect_token=body.reconnect_token)
    ctx = request.app.state.ctx
    meta_updates: dict[str, Any] = {}
    if body.webrtc_state is not None:
        meta_updates["webrtc_state"] = body.webrtc_state
    if body.available_cameras is not None:
        meta_updates["available_cameras"] = body.available_cameras

    try:
        updated = ctx.db.update_device_state(
            device_id,
            status=body.status,
            last_error=body.last_error,
            camera_facing=body.camera_facing,
            metadata_updates=meta_updates or None,
            reconnect_token=body.reconnect_token,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))

    if not updated:
        raise HTTPException(status_code=404, detail="Device not found or session is already closed.")

    ctx.db.sync_source_state(device_id, status=updated["status"], last_heartbeat=updated["last_heartbeat"])
    ctx.ws.broadcast_threadsafe("device_state_updated", updated)
    if updated["status"] in ("connected", "streaming"):
        _emit_device_connected(ctx, updated)
    elif updated["status"] in ("camera_error", "permission_denied", "reconnecting"):
        ctx.ws.broadcast_threadsafe(
            "stream_interrupted",
            {
                "device_id": device_id,
                "source_id": updated.get("source_id") or device_id,
                "session_id": updated.get("session_id"),
                "status": updated["status"],
                "reason": updated.get("last_error") or f"Device entered {updated['status']} state",
                "interrupted_at": utc_now_iso(),
            },
        )
    ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())
    return {"status": "ok", "device": updated}


@router.post("/{device_id}/command")
async def send_device_command(
    request: Request,
    device_id: str,
    body: DeviceCommandRequest,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Send start, stop, or camera-switch control signal from host Device Manager to a paired phone."""
    ctx = request.app.state.ctx
    dev = ctx.db.get_device(device_id)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found.")
    if dev["status"] in ("disconnected", "expired"):
        raise HTTPException(status_code=409, detail=f"Cannot control device in '{dev['status']}' state.")
    delivered = await signaling.send_control_command(
        str(dev.get("channel_id") or ""),
        command=body.command,
        camera_facing=body.camera_facing,
    )
    return {"status": "sent" if delivered else "queued_or_offline", "delivered": delivered, "device_id": device_id}


@router.post("/{device_id}/heartbeat")
async def device_heartbeat(
    request: Request,
    device_id: str,
    body: DeviceHeartbeatRequest = Body(default_factory=DeviceHeartbeatRequest),
) -> dict[str, Any]:
    authorize_camera_or_host(request, device_id, body_reconnect_token=body.reconnect_token)
    ctx = request.app.state.ctx
    dev = ctx.db.get_device(device_id)
    if dev and dev["status"] in ("disconnected", "expired"):
        raise HTTPException(status_code=409, detail=f"Device '{device_id}' session is {dev['status']}.")

    updated = ctx.db.update_device_heartbeat(
        device_id=device_id,
        fps=body.fps or 0.0,
        frame_count=body.frame_count,
    )
    if not updated and not dev:
        ctx.db.register_device(device_id=device_id, device_name=f"Device {device_id[:8]}", status="connected")
    ctx.db.sync_source_state(device_id, fps=body.fps, last_heartbeat=utc_now_iso())

    ctx.ws.broadcast_threadsafe(
        "device_heartbeat",
        {
            "device_id": device_id,
            "source_id": dev.get("source_id") if dev else device_id,
            "fps": body.fps,
            "frame_count": body.frame_count,
            "latency_ms": body.latency_ms,
        },
    )
    return {"status": "ok", "device_id": device_id}


@router.post("/{device_id}/frames", response_model=DeviceIngestFrameResponse)
async def ingest_device_frame(
    request: Request,
    device_id: str,
    body: DeviceIngestFrameRequest,
) -> DeviceIngestFrameResponse:
    authorize_camera_or_host(request, device_id, body_reconnect_token=body.reconnect_token)
    ctx = request.app.state.ctx

    raw_b64 = body.image_base64
    if "," in raw_b64:
        raw_b64 = raw_b64.split(",", 1)[1]

    try:
        frame_bytes = base64.b64decode(raw_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 image data: {exc}")

    # Emit frame_captured event on receipt before cryptographic sealing
    dev_snap = ctx.db.get_device(device_id)
    cap_ts = body.timestamp or utc_now_iso()
    if dev_snap:
        ctx.ws.broadcast_threadsafe(
            "frame_captured",
            {
                "source_id": dev_snap.get("source_id") or device_id,
                "device_id": device_id,
                "source_type": dev_snap.get("device_type", "mobile_camera"),
                "session_id": body.session_id or dev_snap.get("session_id"),
                "frame_number": body.client_seq or ((dev_snap.get("frame_count") or 0) + 1),
                "source_seq": body.client_seq,
                "timestamp": cap_ts,
                "byte_size": len(frame_bytes),
                "encoding": "image/jpeg",
            },
        )

    now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    try:
        result = ctx.db.append_device_frame(
            device_id=device_id,
            frame_bytes=frame_bytes,
            timestamp=body.timestamp,
            session_id=body.session_id,
            reconnect_token=body.reconnect_token,
            client_seq=body.client_seq,
            client_frame_hash=body.client_frame_hash,
            fps=body.fps,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ClientHashMismatchError as exc:
        inc = ctx.db.record_incident(
            incident_id=f"inc_{now_tag}_hash_{ctx.next_alert_seq():03d}",
            session_id=body.session_id or (dev_snap.get("session_id") if dev_snap else "unknown"),
            frame_id=None,
            incident_type="CLIENT_HASH_MISMATCH",
            severity=AlertSeverity.CRITICAL.value,
            expected_hash=None,
            actual_hash=body.client_frame_hash,
            verification_result="COMPROMISED",
            signature_status="REJECTED",
            description=str(exc),
            details={"device_id": device_id, "source_id": dev_snap.get("source_id") if dev_snap else device_id},
        )
        ctx.ws.broadcast_threadsafe("incident_created", {**inc, "device_id": device_id, "source_id": dev_snap.get("source_id") if dev_snap else device_id})
        ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())
        raise HTTPException(status_code=400, detail=str(exc))
    except SequenceConflictError as exc:
        inc = ctx.db.record_incident(
            incident_id=f"inc_{now_tag}_seq_{ctx.next_alert_seq():03d}",
            session_id=body.session_id or (dev_snap.get("session_id") if dev_snap else "unknown"),
            frame_id=None,
            incident_type="SEQUENCE_CONFLICT",
            severity=AlertSeverity.CRITICAL.value,
            expected_hash=None,
            actual_hash=None,
            verification_result="COMPROMISED",
            signature_status="REJECTED",
            description=str(exc),
            details={"device_id": device_id, "client_seq": body.client_seq},
        )
        ctx.ws.broadcast_threadsafe("incident_created", {**inc, "device_id": device_id})
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))

    # Record structured security incidents for missing sequences or delayed frames
    if result.get("missing_sequences"):
        inc = ctx.db.record_incident(
            incident_id=f"inc_{now_tag}_gap_{ctx.next_alert_seq():03d}",
            session_id=result["session_id"],
            frame_id=result["frame_id"],
            incident_type="SEQUENCE_GAP_DETECTED",
            severity=AlertSeverity.WARNING.value,
            expected_hash=None,
            actual_hash=None,
            verification_result="COMPROMISED",
            signature_status="GAP_DETECTED",
            description=(
                f"Missing sequence number(s) {result['missing_sequences']} detected before seq "
                f"#{result['client_seq']} on source {result['source_id']}."
            ),
            details={"source_id": result["source_id"], "device_id": device_id, "missing_sequences": result["missing_sequences"]},
        )
        ctx.ws.broadcast_threadsafe("incident_created", {**inc, "device_id": device_id, "source_id": result["source_id"]})

    if result.get("delayed"):
        inc = ctx.db.record_incident(
            incident_id=f"inc_{now_tag}_delay_{ctx.next_alert_seq():03d}",
            session_id=result["session_id"],
            frame_id=result["frame_id"],
            incident_type="DELAYED_FRAME_RECEIVED",
            severity=AlertSeverity.WARNING.value,
            expected_hash=None,
            actual_hash=None,
            verification_result="INTACT",
            signature_status="DELAYED_PACKET",
            description=(
                f"Out-of-order delayed frame (client_seq={result['client_seq']}) received on source {result['source_id']}."
            ),
            details={"source_id": result["source_id"], "device_id": device_id, "client_seq": result["client_seq"]},
        )
        ctx.ws.broadcast_threadsafe("incident_created", {**inc, "device_id": device_id, "source_id": result["source_id"]})

    if not result.get("duplicate"):
        sealed_payload = {
            "source_id": result["source_id"],
            "device_id": device_id,
            "source_device": device_id,
            "source_type": "mobile_camera",
            "session_id": result["session_id"],
            "frame_id": result["frame_id"],
            "sequence_index": result["sequence_index"],
            "source_seq": result["source_seq"],
            "client_seq": result["client_seq"],
            "timestamp": result["timestamp"],
            "byte_size": result.get("byte_size", len(frame_bytes)),
            "encoding": "image/jpeg",
            "frame_hash": result["frame_hash"],
            "dhash": result.get("dhash"),
            "previous_hash": result["previous_hash"],
            "chain_hash": result["chain_hash"],
            "source_previous_hash": result["source_previous_hash"],
            "source_chain_hash": result["source_chain_hash"],
            "verification_state": result["verification_state"],
            "ingestion_status": result["ingestion_status"],
            "missing_sequences": result.get("missing_sequences", []),
            "checkpoint_created": result["checkpoint_created"],
            "checkpoint_id": result["checkpoint_id"],
            "fps": result.get("fps", 1.0),
            "source_total_frames": result.get("source_total_frames", result["source_seq"]),
        }
        ctx.ws.broadcast_threadsafe("frame_sealed", sealed_payload)

        if result.get("checkpoint_created") and result.get("checkpoint"):
            cp_payload = {
                **result["checkpoint"],
                "source_id": result["source_id"],
                "device_id": device_id,
            }
            ctx.ws.broadcast_threadsafe("checkpoint_created", cp_payload)
            ctx.ws.broadcast_threadsafe("checkpoint_signed", cp_payload)

        ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())

    return DeviceIngestFrameResponse(**{k: v for k, v in result.items() if k != "checkpoint"})


@router.delete("/{device_id}")
async def disconnect_device(
    request: Request,
    device_id: str,
    purge: bool = Query(default=False),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    dev = ctx.db.get_device(device_id)
    channel_id = ctx.db.disconnect_device(device_id=device_id, purge=purge)
    ctx.db.sync_source_state(device_id, status="disconnected", fps=0.0, last_heartbeat=utc_now_iso())
    if channel_id:
        await signaling.close_channel(channel_id, reason="Disconnected by operator")

    ctx.ws.broadcast_threadsafe(
        "device_disconnected",
        {
            "device_id": device_id,
            "source_id": dev.get("source_id") if dev else device_id,
            "channel_id": channel_id,
            "status": "disconnected",
            "reason": "Disconnected by operator",
            "purged": purge,
        },
    )
    ctx.ws.broadcast_threadsafe("integrity_update", ctx.capture.get_integrity_dict())
    return {"status": "disconnected", "device_id": device_id, "purged": purge}
