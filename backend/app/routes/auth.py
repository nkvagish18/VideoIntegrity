"""Role-Based Access Control (Host / Observer), Session Control, WS Ticket, and Operational Health routes."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response

from app.config import (
    CERTS_DIR,
    CHAIN_PROTOCOL,
    FRONTEND_PORT,
    OBSERVER_COOKIE_NAME,
    PRODUCT_NAME,
    WS_TICKET_TTL_SEC,
)
from app.models.schemas import (
    APIError,
    DemoSessionCreateRequest,
    HostLockRequest,
    ObserverExchangeRequest,
    ObserverSessionCreateRequest,
)
from app.routes import signaling
from app.security.auth import (
    AuthPrincipal,
    Role,
    _extract_bearer,
    is_trusted_loopback,
    require_host,
    require_observer_or_host,
    resolve_http_principal,
)
from app.services.network import resolve_pairing_origin

router = APIRouter(tags=["auth", "health"])


def _is_https_request(request: Request) -> bool:
    proto = str(request.headers.get("x-forwarded-proto") or request.url.scheme or "").lower()
    return "https" in proto


@router.get("/api/auth/status")
async def auth_status(request: Request) -> dict[str, Any]:
    """Return current server-validated RBAC role, demo session status, and observer counts."""
    ctx = request.app.state.ctx
    principal = resolve_http_principal(request)
    demo_sess = ctx.db.get_demo_session()
    obs_counts = ctx.db.count_active_observers()

    return {
        "authenticated": principal.role != Role.ANONYMOUS,
        "role": principal.role.value,
        "actor_id": principal.actor_id,
        "label": principal.label,
        "session_id": principal.session_id,
        "device_id": principal.device_id,
        "auth_method": principal.auth_method,
        "via_loopback": principal.via_loopback,
        "expires_at": principal.expires_at,
        "auth_error_code": principal.auth_error_code,
        "auth_error_message": principal.auth_error_message,
        "demo_session": demo_sess,
        "observers": obs_counts,
    }


@router.post("/api/auth/host/bootstrap")
async def bootstrap_host_session(request: Request) -> dict[str, Any]:
    """Issue a hashed HOST Bearer credential ONLY to trusted local Laptop 1 loopback callers."""
    ctx = request.app.state.ctx
    if not is_trusted_loopback(request):
        raise APIError(
            status_code=403,
            code="HOST_LOOPBACK_ONLY",
            message="Host console credentials can only be bootstrapped locally on Laptop 1.",
        )

    principal = resolve_http_principal(request)
    if principal.role == Role.OBSERVER:
        raise APIError(
            status_code=403,
            code="OBSERVER_READ_ONLY",
            message="Observer sessions cannot escalate to Host authorization.",
        )
    if principal.role == Role.CAMERA_SOURCE:
        raise APIError(
            status_code=403,
            code="CAMERA_SCOPE_DENIED",
            message="Camera sources cannot escalate to Host authorization.",
        )

    existing_tok = _extract_bearer(request)
    if existing_tok and existing_tok.startswith("fshost_"):
        st, host_info = ctx.db.verify_host_token(existing_tok)
        if st == "OK" and host_info:
            return {
                "token_id": host_info["token_id"],
                "role": "host",
                "host_token": existing_tok,
                "demo_session_id": host_info["session_id"],
                "expires_at": host_info["expires_at"],
                "demo_session": ctx.db.get_demo_session(),
            }

    issued = ctx.db.issue_host_token(label="Laptop 1 Host")
    return {
        **issued,
        "demo_session": ctx.db.get_demo_session(),
    }


@router.post("/api/auth/host/lock")
async def set_host_lock(
    request: Request,
    payload: HostLockRequest = Body(default_factory=HostLockRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Toggle strict explicit host bearer enforcement even on localhost."""
    ctx = request.app.state.ctx
    locked = ctx.db.set_strict_host_auth(payload.locked)
    return {"status": "ok", "strict_host_auth": locked}


@router.post("/api/auth/session")
async def start_demo_session(
    request: Request,
    payload: DemoSessionCreateRequest = Body(default_factory=DemoSessionCreateRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Create/rotate an active four-device demonstration session (Host only)."""
    ctx = request.app.state.ctx
    await ctx.ws.disconnect_observers(reason="Host started a fresh demonstration session")
    await signaling.close_all_observer_sockets(reason="Host started a fresh demonstration session")
    sess = ctx.db.start_new_demo_session(label=payload.label)
    await ctx.ws.broadcast("demo_session_updated", sess)
    return {"status": "active", **sess}


@router.post("/api/auth/session/shutdown")
async def shutdown_demo_session(
    request: Request,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Safely end the live demo session: stop capture, disconnect phones, and revoke all observers."""
    ctx = request.app.state.ctx
    ctx.capture.stop(allow_idle=True)

    res = ctx.db.shutdown_demo_session()
    for ch in res.get("disconnected_channels", []):
        await signaling.close_channel(ch, reason="Host ended demonstration session")

    await ctx.ws.disconnect_observers(reason="Host ended demonstration session")
    await signaling.close_all_observer_sockets(reason="Host ended demonstration session")

    await ctx.ws.broadcast(
        "session_shutdown",
        {
            "status": "shutdown",
            "revoked_observers": res["revoked_observers"],
            "disconnected_devices": res["disconnected_devices"],
            "shutdown_at": res["shutdown_at"],
        },
    )
    await ctx.ws.broadcast("stream_status", ctx.capture.get_status_dict())
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
    return {"status": "shutdown", **res}


@router.post("/api/auth/observer-session")
async def create_observer_invite_endpoint(
    request: Request,
    payload: ObserverSessionCreateRequest = Body(default_factory=ObserverSessionCreateRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Mint a single-use short-lived Observer invite code scoped to the active session (Host only)."""
    ctx = request.app.state.ctx
    invite = ctx.db.create_observer_invite(
        label=payload.label or "Laptop 2 Observer",
        invite_ttl_seconds=payload.invite_ttl_seconds,
        session_ttl_seconds=payload.session_ttl_seconds,
    )
    origin, meta = resolve_pairing_origin(
        certs_dir=CERTS_DIR,
        frontend_port=FRONTEND_PORT,
        request_host=request.headers.get("host"),
        request_scheme=request.url.scheme,
        forwarded_proto=request.headers.get("x-forwarded-proto"),
        custom_origin=payload.origin_override,
    )
    observer_url = f"{origin}/?tab=multidevice&role=observer&obs={invite['invite_code']}"

    # Never broadcast invite secrets over shared /ws/live
    await ctx.ws.broadcast(
        "observer_invite_created",
        {
            "observer_id": invite["observer_id"],
            "label": invite["label"],
            "session_id": invite["session_id"],
            "expires_at": invite["expires_at"],
            "status": invite["status"],
        },
    )
    return {
        **invite,
        "observer_url": observer_url,
        "https_enabled": origin.startswith("https://") or bool(meta.get("https_configured")),
    }


@router.post("/api/auth/observer/exchange")
async def exchange_observer_invite_endpoint(
    request: Request,
    response: Response,
    payload: ObserverExchangeRequest,
) -> dict[str, Any]:
    """Claim a single-use Observer invite code in exchange for a scoped HttpOnly + Bearer session."""
    ctx = request.app.state.ctx
    principal = resolve_http_principal(request)
    if principal.role == Role.CAMERA_SOURCE:
        raise APIError(
            status_code=403,
            code="CAMERA_SCOPE_DENIED",
            message="Paired camera sources cannot claim observer invitations.",
        )

    code, obs = ctx.db.exchange_observer_invite(
        payload.invite_code,
        client_info=payload.client_info,
    )
    if code != "OK" or not obs:
        msg_map = {
            "EXPIRED": "Observer invite code has expired. Request a new invite link from Laptop 1 Host.",
            "REVOKED": "Observer invite has been revoked by Host.",
            "SESSION_MISMATCH": "Observer invite does not belong to the currently active demo session.",
            "ALREADY_USED": "Observer invite code has already been claimed.",
        }
        raise APIError(
            status_code=401,
            code=f"OBSERVER_INVITE_{code}",
            message=msg_map.get(code, "Observer invite code is invalid, already used, or expired."),
        )

    response.set_cookie(
        key=OBSERVER_COOKIE_NAME,
        value=obs["session_token"],
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path="/",
    )
    await ctx.ws.broadcast(
        "observer_connected",
        {
            "observer_id": obs["observer_id"],
            "label": obs["label"],
            "session_id": obs["session_id"],
            "expires_at": obs["expires_at"],
        },
    )
    return obs


@router.post("/api/auth/observer/logout")
async def logout_observer_session(request: Request, response: Response) -> dict[str, Any]:
    """Cleanly log out current Observer browser session and revoke its token hash."""
    ctx = request.app.state.ctx
    raw = _extract_bearer(request) or request.cookies.get(OBSERVER_COOKIE_NAME)
    if raw and raw.startswith("fsobs_"):
        ctx.db.revoke_observer_by_token(raw)
    response.delete_cookie(key=OBSERVER_COOKIE_NAME, path="/")
    return {"status": "logged_out"}


@router.get("/api/auth/observers")
async def list_observers_endpoint(
    request: Request,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """List authorized, pending, expired, and revoked observers (Host only, no secrets returned)."""
    ctx = request.app.state.ctx
    items = ctx.db.list_observers()
    return {
        "total": len(items),
        "counts": ctx.db.count_active_observers(),
        "observers": items,
    }


@router.post("/api/auth/observers/{observer_id}/revoke")
async def revoke_observer_endpoint(
    observer_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Immediately revoke an Observer session and sever its WS / WebRTC sockets (Host only)."""
    ctx = request.app.state.ctx
    revoked = ctx.db.revoke_observer(observer_id)
    if not revoked:
        raise HTTPException(status_code=404, detail="Observer session not found.")

    await ctx.ws.disconnect_observers(
        observer_id=observer_id,
        reason="Observer access revoked by Host",
    )
    await signaling.close_observer_sockets(
        observer_id=observer_id,
        reason="Observer access revoked by Host",
    )
    await ctx.ws.broadcast("observer_revoked", revoked)
    return {"status": "revoked", **revoked}


@router.post("/api/auth/ws-ticket")
async def create_ws_ticket_endpoint(
    request: Request,
    principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """Issue a short-lived single-use WS ticket so credentials never sit in WS query URLs."""
    ctx = request.app.state.ctx
    demo = ctx.db.get_demo_session()
    if principal.role == Role.OBSERVER and (
        demo.get("status") == "shutdown" or principal.session_id != demo.get("demo_session_id")
    ):
        raise APIError(
            status_code=401,
            code="OBSERVER_SESSION_MISMATCH",
            message="Observer session is closed or no longer matches active demo session.",
        )
    return ctx.db.create_ws_ticket(
        role=principal.role.value,
        session_id=str(principal.session_id or demo.get("demo_session_id") or "demo_default"),
        actor_id=principal.actor_id,
        label=principal.label,
        ttl_seconds=WS_TICKET_TTL_SEC,
    )


@router.get("/api/system/health")
async def operational_health_endpoint(
    request: Request,
    principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """Return real operational telemetry across backend, SQLite, WS, WebRTC, and RBAC (no fake metrics)."""
    ctx = request.app.state.ctx
    db_health = ctx.db.check_health()
    summary = ctx.db.get_summary()
    capture_status = ctx.capture.get_status_dict()
    ws_stats = ctx.ws.get_stats()
    rtc_stats = signaling.get_total_stats()
    devices = ctx.db.list_devices(run_cleanup=False)
    sources = ctx.db.list_sources()
    checkpoints = ctx.db.get_checkpoints()
    latest_cp = checkpoints[-1] if checkpoints else None
    demo = ctx.db.get_demo_session()
    obs_counts = ctx.db.count_active_observers()
    pub_id = ctx.signer.get_public_identity()

    mobile_devices = [d for d in devices if d.get("device_type") == "mobile_camera"]
    connected_sources = sum(1 for s in sources if s.get("status") not in ("disconnected", "expired", "idle"))
    streaming_sources = sum(1 for s in sources if s.get("status") == "streaming")

    return {
        "status": "ok" if db_health["ok"] else "degraded",
        "backend": {
            "status": "ok",
            "product": PRODUCT_NAME,
            "chain_protocol": CHAIN_PROTOCOL,
            "signature_algorithm": "Ed25519",
            "public_key_fingerprint": pub_id["public_key_fingerprint"],
        },
        "database": {
            **db_health,
            "total_records": summary["total_records"],
            "checkpoints_count": summary["checkpoints_count"],
            "incidents_count": summary["incidents_count"],
            "integrity_status": summary["integrity_status"],
            "tamper_active": summary["tamper_active"],
        },
        "websocket": ws_stats,
        "webrtc": rtc_stats,
        "capture": {
            "status": capture_status["status"],
            "fps": capture_status.get("fps"),
            "latest_frame_id": summary["latest_frame_id"],
            "latest_chain_hash": summary["latest_chain_hash"],
            "frames_captured": summary["total_records"],
            "last_heartbeat_at": capture_status.get("last_heartbeat_at"),
        },
        "latest_checkpoint": (
            {
                "checkpoint_number": latest_cp["checkpoint_number"],
                "start_frame_id": latest_cp["start_frame_id"],
                "end_frame_id": latest_cp["end_frame_id"],
                "created_at": latest_cp["created_at"],
            }
            if latest_cp
            else None
        ),
        "devices": {
            "total": len(devices),
            "mobile_total": len(mobile_devices),
            "connected_sources": connected_sources,
            "streaming_sources": streaming_sources,
        },
        "session": {
            **demo,
            "active_observers": obs_counts["active"],
            "pending_invites": obs_counts["pending"],
            "revoked_observers": obs_counts["revoked"],
        },
        "principal": {
            "role": principal.role.value,
            "label": principal.label,
            "session_id": principal.session_id,
            "auth_method": principal.auth_method,
            "expires_at": principal.expires_at,
        },
    }
