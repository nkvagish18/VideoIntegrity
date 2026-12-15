"""Role-Based Access Control (RBAC), token verification, and WebSocket/WebRTC guards for FrameSeal 2.0.

Roles enforced server-side:
- HOST          : Laptop 1 operator — full control (session lifecycle, pairing, capture, verification,
                  attack simulation, reset, uploads, cropping, and read operations).
- OBSERVER      : Laptop 2 read-only dashboard — scoped to an active demo session, read-only REST,
                  /ws/live subscription (pairing secrets stripped), and /ws/signaling (receiver only).
- CAMERA_SOURCE : Phone 1 / Phone 2 — scoped strictly to its own device_id, session_id, and channel_id.
- ANONYMOUS     : Unauthenticated remote caller — limited strictly to public health/cert/pairing-claim/exchange.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any, Optional

from fastapi import Request, WebSocket
from starlette.requests import HTTPConnection

from app.config import HOST_SECRET_ENV, OBSERVER_COOKIE_NAME, STRICT_HOST_AUTH
from app.models.schemas import APIError
import secrets


class Role(str, Enum):
    HOST = "host"
    OBSERVER = "observer"
    CAMERA_SOURCE = "camera_source"
    ANONYMOUS = "anonymous"


@dataclass
class AuthPrincipal:
    role: Role
    actor_id: Optional[str] = None
    label: str = "Anonymous"
    session_id: Optional[str] = None
    device_id: Optional[str] = None
    channel_id: Optional[str] = None
    auth_method: str = "none"
    via_loopback: bool = False
    expires_at: Optional[str] = None
    auth_error_code: Optional[str] = None
    auth_error_message: Optional[str] = None
    auth_error_status: int = 401


_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient", "testserver", ""}


def _strip_host(raw: Optional[str]) -> str:
    if not raw:
        return ""
    val = str(raw).strip().lower()
    if val.startswith("["):
        return val.split("]", 1)[0].lstrip("[")
    if ":" in val and val.count(":") == 1:
        return val.split(":", 1)[0]
    return val


def is_trusted_loopback(conn: HTTPConnection) -> bool:
    """Return True ONLY when socket client, Host header, and proxy forwarding headers are loopback."""
    client_host = _strip_host(conn.client.host if conn.client else "")
    if client_host not in _LOOPBACK_HOSTS:
        return False

    req_host = _strip_host(conn.headers.get("host"))
    if req_host not in _LOOPBACK_HOSTS:
        return False

    x_real = _strip_host(conn.headers.get("x-real-ip"))
    if x_real and x_real not in _LOOPBACK_HOSTS:
        return False

    xff = conn.headers.get("x-forwarded-for")
    if xff:
        first_hop = _strip_host(xff.split(",", 1)[0])
        if first_hop and first_hop not in _LOOPBACK_HOSTS:
            return False

    xfh = _strip_host(conn.headers.get("x-forwarded-host"))
    if xfh and xfh not in _LOOPBACK_HOSTS:
        return False

    return True


def _extract_bearer(conn: HTTPConnection) -> Optional[str]:
    auth = conn.headers.get("authorization", "").strip()
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        if tok:
            return tok
    for hdr in ("x-frameseal-token", "x-observer-token", "x-device-token"):
        val = conn.headers.get(hdr, "").strip()
        if val:
            return val
    return None


def is_strict_host_auth(ctx: Any) -> bool:
    if STRICT_HOST_AUTH:
        return True
    try:
        return bool(ctx.db.get_demo_session().get("strict_host_auth", False))
    except Exception:
        return False


def _authenticate_explicit_token(ctx: Any, raw_token: str, *, via_loopback: bool) -> AuthPrincipal:
    # 1. Host secret (env secret or hashed DB host token)
    if HOST_SECRET_ENV and secrets.compare_digest(raw_token, HOST_SECRET_ENV):
        demo = ctx.db.get_demo_session()
        return AuthPrincipal(
            role=Role.HOST,
            actor_id="host_env_secret",
            label="Laptop 1 Host",
            session_id=demo.get("demo_session_id"),
            auth_method="host_env_bearer",
            via_loopback=via_loopback,
        )

    if raw_token.startswith("fshost_"):
        st, host_info = ctx.db.verify_host_token(raw_token)
        if st == "OK" and host_info:
            return AuthPrincipal(
                role=Role.HOST,
                actor_id=host_info["token_id"],
                label=host_info["label"],
                session_id=host_info["session_id"],
                auth_method="host_bearer",
                via_loopback=via_loopback,
                expires_at=host_info["expires_at"],
            )
        return AuthPrincipal(
            role=Role.ANONYMOUS,
            auth_method="invalid_host",
            via_loopback=via_loopback,
            auth_error_code=f"HOST_TOKEN_{st}",
            auth_error_message="Host authorization token is invalid or expired.",
            auth_error_status=401,
        )

    # 2. Observer session token
    if raw_token.startswith("fsobs_"):
        st, obs = ctx.db.verify_observer_token(raw_token)
        if st == "OK" and obs:
            return AuthPrincipal(
                role=Role.OBSERVER,
                actor_id=obs["observer_id"],
                label=obs["label"],
                session_id=obs["session_id"],
                auth_method="observer_bearer",
                via_loopback=via_loopback,
                expires_at=obs["expires_at"],
            )
        msg_map = {
            "REVOKED": "Observer access has been revoked or the host ended the session.",
            "EXPIRED": "Observer authorization has expired. Request a fresh invite from Host.",
            "SESSION_MISMATCH": "Observer session does not match the active host session.",
        }
        return AuthPrincipal(
            role=Role.ANONYMOUS,
            auth_method="invalid_observer",
            via_loopback=via_loopback,
            auth_error_code=f"OBSERVER_{st}",
            auth_error_message=msg_map.get(st, "Observer authorization is invalid."),
            auth_error_status=401,
        )

    # 3. Camera source reconnect_token
    if raw_token.startswith("rec_"):
        st, dev = ctx.db.authenticate_camera_token(raw_token)
        if st == "OK" and dev:
            return AuthPrincipal(
                role=Role.CAMERA_SOURCE,
                actor_id=dev["device_id"],
                label=dev.get("device_name") or dev["device_id"],
                session_id=dev.get("session_id"),
                device_id=dev["device_id"],
                channel_id=dev.get("channel_id"),
                auth_method="camera_bearer",
                via_loopback=via_loopback,
                expires_at=dev.get("session_expires_at"),
            )
        return AuthPrincipal(
            role=Role.ANONYMOUS,
            auth_method="invalid_camera",
            via_loopback=via_loopback,
            auth_error_code=f"DEVICE_{st}",
            auth_error_message="Camera device credential is invalid, disconnected, or expired.",
            auth_error_status=410 if st in ("DISCONNECTED", "EXPIRED") else 403,
        )

    return AuthPrincipal(
        role=Role.ANONYMOUS,
        auth_method="invalid_token",
        via_loopback=via_loopback,
        auth_error_code="INVALID_CREDENTIALS",
        auth_error_message="Provided authorization credential is unrecognized or malformed.",
        auth_error_status=401,
    )


def resolve_http_principal(conn: HTTPConnection) -> AuthPrincipal:
    """Resolve authoritative server-side RBAC principal without ever trusting client role flags."""
    ctx = conn.app.state.ctx
    loopback = is_trusted_loopback(conn)
    strict = is_strict_host_auth(ctx)

    header_token = _extract_bearer(conn)
    if header_token:
        return _authenticate_explicit_token(ctx, header_token, via_loopback=loopback)

    cookie_obs = conn.cookies.get(OBSERVER_COOKIE_NAME)
    if cookie_obs:
        res = _authenticate_explicit_token(ctx, cookie_obs, via_loopback=loopback)
        if res.role == Role.OBSERVER:
            res.auth_method = "observer_cookie"
        return res

    if loopback and not strict:
        demo = ctx.db.get_demo_session()
        return AuthPrincipal(
            role=Role.HOST,
            actor_id="host_loopback",
            label="Laptop 1 Host",
            session_id=demo.get("demo_session_id"),
            auth_method="loopback_host",
            via_loopback=True,
        )

    return AuthPrincipal(
        role=Role.ANONYMOUS,
        auth_method="unauthenticated",
        via_loopback=loopback,
        auth_error_code="AUTH_REQUIRED",
        auth_error_message=(
            "Authentication required. Host authorization or a valid Observer invite is needed from this origin."
        ),
        auth_error_status=401,
    )


def _raise_if_auth_error(principal: AuthPrincipal) -> None:
    raise APIError(
        status_code=principal.auth_error_status or 401,
        code=principal.auth_error_code or "AUTH_REQUIRED",
        message=principal.auth_error_message or "Valid FrameSeal authorization is required.",
    )


async def require_host(request: Request) -> AuthPrincipal:
    principal = resolve_http_principal(request)
    if principal.role == Role.HOST:
        return principal
    if principal.role == Role.OBSERVER:
        raise APIError(
            status_code=403,
            code="OBSERVER_READ_ONLY",
            message="Observer role is strictly read-only. This operation requires Host authorization.",
        )
    if principal.role == Role.CAMERA_SOURCE:
        raise APIError(
            status_code=403,
            code="CAMERA_SCOPE_DENIED",
            message="Camera source credentials cannot invoke Host administrative or verification routes.",
        )
    _raise_if_auth_error(principal)
    raise APIError(status_code=401, code="AUTH_REQUIRED", message="Host authentication required.")


async def require_observer_or_host(request: Request) -> AuthPrincipal:
    principal = resolve_http_principal(request)
    if principal.role in (Role.HOST, Role.OBSERVER):
        return principal
    if principal.role == Role.CAMERA_SOURCE:
        raise APIError(
            status_code=403,
            code="CAMERA_SCOPE_DENIED",
            message="Camera source credentials cannot browse dashboard records or chain history.",
        )
    _raise_if_auth_error(principal)
    raise APIError(status_code=401, code="AUTH_REQUIRED", message="Authorized Host or Observer session required.")


async def require_pairing_access(request: Request) -> Optional[AuthPrincipal]:
    """Ensure paired observers or camera devices cannot probe host pairing tokens."""
    principal = resolve_http_principal(request)
    if principal.role == Role.OBSERVER:
        raise APIError(
            status_code=403,
            code="OBSERVER_READ_ONLY",
            message="Observer role cannot view or claim host pairing tokens.",
        )
    if principal.role == Role.CAMERA_SOURCE:
        raise APIError(
            status_code=403,
            code="CAMERA_SCOPE_DENIED",
            message="Already-paired camera devices cannot probe other pairing sessions.",
        )
    # Pairing claims themselves are authorized by possession of the high-entropy single-use token.
    return principal


def authorize_camera_or_host(
    request: Request,
    device_id: str,
    *,
    body_reconnect_token: Optional[str] = None,
) -> AuthPrincipal:
    """Enforce camera-source scope strictly for frame ingestion, state reporting, heartbeat, and reconnect."""
    ctx = request.app.state.ctx
    principal = resolve_http_principal(request)

    if principal.role == Role.OBSERVER:
        raise APIError(
            status_code=403,
            code="OBSERVER_READ_ONLY",
            message="Observer role is strictly read-only and cannot ingest frames or modify camera state.",
        )

    if principal.role == Role.CAMERA_SOURCE:
        if principal.device_id != device_id:
            raise APIError(
                status_code=403,
                code="CROSS_DEVICE_DENIED",
                message="Session isolation violation: camera credential does not belong to target device.",
            )
        if body_reconnect_token is not None:
            st, dev = ctx.db.authenticate_camera_token(body_reconnect_token)
            if st != "OK" or not dev or dev["device_id"] != device_id:
                raise APIError(
                    status_code=403,
                    code="INVALID_DEVICE_TOKEN",
                    message="Provided reconnect token does not match authorized device.",
                )
        return principal

    if principal.role == Role.HOST:
        return principal

    # Remote/strict camera requests that carry reconnect_token in JSON payload (backward compatible)
    if body_reconnect_token:
        st, dev = ctx.db.authenticate_camera_token(body_reconnect_token)
        if st == "OK" and dev:
            if dev["device_id"] != device_id:
                raise APIError(
                    status_code=403,
                    code="CROSS_DEVICE_DENIED",
                    message="Session isolation violation: camera token does not match target device.",
                )
            return AuthPrincipal(
                role=Role.CAMERA_SOURCE,
                actor_id=device_id,
                label=dev.get("device_name") or device_id,
                session_id=dev.get("session_id"),
                device_id=device_id,
                channel_id=dev.get("channel_id"),
                auth_method="camera_body_token",
                via_loopback=principal.via_loopback,
            )
        if st == "DISCONNECTED":
            raise APIError(status_code=410, code="DEVICE_DISCONNECTED", message="Device session has been disconnected.")
        if st == "EXPIRED":
            raise APIError(status_code=410, code="DEVICE_EXPIRED", message="Device session has expired.")
        raise APIError(status_code=403, code="INVALID_DEVICE_TOKEN", message="Invalid camera device token.")

    _raise_if_auth_error(principal)
    raise APIError(status_code=401, code="AUTH_REQUIRED", message="Valid device or host credential required.")


def resolve_ws_principal(
    websocket: WebSocket,
    *,
    ticket: Optional[str] = None,
) -> AuthPrincipal:
    """Resolve authenticated principal for /ws/live and signaling receiver connections."""
    ctx = websocket.app.state.ctx
    loopback = is_trusted_loopback(websocket)

    if ticket:
        st, tinfo = ctx.db.consume_ws_ticket(ticket)
        if st == "OK" and tinfo:
            role_val = Role.OBSERVER if tinfo["role"] == "observer" else Role.HOST
            return AuthPrincipal(
                role=role_val,
                actor_id=tinfo.get("actor_id"),
                label=tinfo.get("label") or role_val.value,
                session_id=tinfo.get("session_id"),
                auth_method="ws_ticket",
                via_loopback=loopback,
            )
        return AuthPrincipal(
            role=Role.ANONYMOUS,
            auth_method="invalid_ws_ticket",
            via_loopback=loopback,
            auth_error_code=f"WS_TICKET_{st}",
            auth_error_message="WebSocket authorization ticket is invalid, already used, or revoked.",
            auth_error_status=401,
        )

    return resolve_http_principal(websocket)
