"""WebRTC signaling route with channel access validation, targeted multi-viewer relay, and cleanup."""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from app.security.auth import Role, resolve_ws_principal

logger = logging.getLogger("frameseal.signaling")

router = APIRouter(tags=["signaling"])

# Channel connection registry: channel_id -> { peer_id: {"ws": WebSocket, "role": str, "actor_role": str, "actor_id": str} }
_channels: dict[str, dict[str, dict[str, Any]]] = {}
_channels_lock = asyncio.Lock()


@router.websocket("/ws/signaling/{channel_id}")
async def webrtc_signaling(
    websocket: WebSocket,
    channel_id: str,
    role: str = Query(default="receiver"),
    peer_id: Optional[str] = Query(default=None),
    token: Optional[str] = Query(default=None),
    ticket: Optional[str] = Query(default=None),
) -> None:
    ctx = websocket.app.state.ctx
    norm_role = "sender" if role == "sender" else "receiver"

    actor_role = norm_role
    actor_id: Optional[str] = None

    if norm_role == "sender":
        # Observers / receivers cannot hijack sender role
        ws_principal = resolve_ws_principal(websocket, ticket=ticket)
        if ws_principal.role == Role.OBSERVER:
            await websocket.close(code=4003, reason="Observer role cannot connect as camera sender.")
            return
        allowed, reason, device_id = ctx.db.validate_channel_access(
            channel_id,
            role="sender",
            token=token,
        )
        if not allowed:
            await websocket.close(code=4003, reason=reason[:120])
            return
        actor_role = "camera_source"
        actor_id = device_id
    else:
        principal = resolve_ws_principal(websocket, ticket=ticket)
        if principal.role not in (Role.HOST, Role.OBSERVER):
            await websocket.close(
                code=4003,
                reason=(principal.auth_error_message or "Host or Observer authentication required.")[:120],
            )
            return
        allowed, reason, device_id = ctx.db.validate_channel_access(
            channel_id,
            role="receiver",
            token=token,
        )
        if not allowed:
            await websocket.close(code=4003, reason=reason[:120])
            return
        actor_role = principal.role.value
        actor_id = principal.actor_id

    resolved_peer_id = (peer_id or "").strip() or f"{norm_role}_{uuid.uuid4().hex[:8]}"
    await websocket.accept()

    async with _channels_lock:
        if channel_id not in _channels:
            _channels[channel_id] = {}
        # Replace stale socket with same peer_id if reconnecting rapidly
        old_entry = _channels[channel_id].get(resolved_peer_id)
        _channels[channel_id][resolved_peer_id] = {
            "ws": websocket,
            "role": norm_role,
            "device_id": device_id,
            "actor_role": actor_role,
            "actor_id": actor_id,
        }
        snapshot_peers = [
            {"peer_id": pid, "role": info["role"]}
            for pid, info in _channels[channel_id].items()
            if pid != resolved_peer_id
        ]
        peer_count = len(_channels[channel_id])

    if old_entry and old_entry.get("ws") is not None and old_entry["ws"] != websocket:
        try:
            await old_entry["ws"].close(code=4000, reason="Replaced by reconnecting session")
        except Exception:
            pass

    logger.info(
        "Peer '%s' (%s) joined signaling channel '%s' (total peers: %d)",
        resolved_peer_id,
        norm_role,
        channel_id,
        peer_count,
    )

    try:
        # Hydrate joining peer with current channel participants
        await websocket.send_json(
            {
                "type": "welcome",
                "channel_id": channel_id,
                "peer_id": resolved_peer_id,
                "role": norm_role,
                "device_id": device_id,
                "peers": snapshot_peers,
            }
        )

        # Notify opposite peers cleanly
        join_event = "viewer_joined" if norm_role == "receiver" else "sender_joined"
        await _relay_in_channel(
            channel_id=channel_id,
            sender_peer_id=resolved_peer_id,
            message={
                "type": join_event,
                "peer_id": resolved_peer_id,
                "role": norm_role,
                "peer_count": peer_count,
            },
        )

        while True:
            data = await websocket.receive_json()
            if not isinstance(data, dict):
                continue

            msg_type = data.get("type", "")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong", "peer_id": resolved_peer_id})
                continue

            if norm_role == "receiver" and msg_type in (
                "remote_command",
                "capture_control",
                "pair_command",
                "admin_command",
            ):
                await websocket.send_json(
                    {
                        "type": "error",
                        "code": "RECEIVER_CONTROL_FORBIDDEN",
                        "message": "Signaling receivers cannot transmit camera control commands.",
                    }
                )
                continue

            enriched = {
                **data,
                "from_peer_id": resolved_peer_id,
                "from_role": norm_role,
                "from_actor_role": actor_role,
            }
            target_peer = data.get("to_peer_id")
            await _relay_in_channel(
                channel_id=channel_id,
                sender_peer_id=resolved_peer_id,
                target_peer_id=str(target_peer) if target_peer else None,
                message=enriched,
            )

    except WebSocketDisconnect:
        logger.info("Peer '%s' disconnected from signaling channel '%s'", resolved_peer_id, channel_id)
    except Exception as exc:
        logger.debug("Signaling websocket error in '%s' (%s): %s", channel_id, resolved_peer_id, exc)
    finally:
        removed = False
        remaining = 0
        async with _channels_lock:
            chan = _channels.get(channel_id)
            if chan and resolved_peer_id in chan and chan[resolved_peer_id].get("ws") == websocket:
                del chan[resolved_peer_id]
                removed = True
                remaining = len(chan)
                if remaining == 0:
                    del _channels[channel_id]

        if removed and remaining > 0:
            await _relay_in_channel(
                channel_id=channel_id,
                sender_peer_id=resolved_peer_id,
                message={
                    "type": "peer_left",
                    "peer_id": resolved_peer_id,
                    "role": norm_role,
                    "peer_count": remaining,
                },
            )


async def _relay_in_channel(
    *,
    channel_id: str,
    sender_peer_id: Optional[str],
    message: dict[str, Any],
    target_peer_id: Optional[str] = None,
    target_role: Optional[str] = None,
) -> None:
    async with _channels_lock:
        chan = _channels.get(channel_id, {})
        targets: list[tuple[str, WebSocket]] = []
        for pid, info in chan.items():
            if sender_peer_id and pid == sender_peer_id:
                continue
            if target_peer_id and pid != target_peer_id:
                continue
            if target_role and info.get("role") != target_role:
                continue
            targets.append((pid, info["ws"]))

    dead: list[str] = []
    for pid, ws in targets:
        try:
            await ws.send_json(message)
        except Exception:
            dead.append(pid)

    if dead:
        async with _channels_lock:
            chan = _channels.get(channel_id)
            if chan:
                for pid in dead:
                    chan.pop(pid, None)
                if not chan:
                    _channels.pop(channel_id, None)


async def send_control_command(
    channel_id: str,
    *,
    command: str,
    camera_facing: Optional[str] = None,
) -> bool:
    """Deliver a remote start/stop/switch_camera command to the sender device on a channel."""
    async with _channels_lock:
        chan = _channels.get(channel_id, {})
        has_sender = any(info.get("role") == "sender" for info in chan.values())
    if not has_sender:
        return False

    await _relay_in_channel(
        channel_id=channel_id,
        sender_peer_id=None,
        target_role="sender",
        message={
            "type": "remote_command",
            "command": command,
            "camera_facing": camera_facing,
        },
    )
    return True


async def close_channel(channel_id: Optional[str], reason: str = "Session closed") -> int:
    """Force-close all active signaling peers on a disconnected or expired channel."""
    if not channel_id:
        return 0
    async with _channels_lock:
        chan = _channels.pop(channel_id, None)
    if not chan:
        return 0

    closed = 0
    for info in chan.values():
        ws = info.get("ws")
        if ws is not None:
            try:
                await ws.send_json({"type": "session_closed", "reason": reason})
            except Exception:
                pass
            try:
                await ws.close(code=4001, reason=reason[:120])
            except Exception:
                pass
            closed += 1
    return closed


def get_channel_stats(channel_id: str) -> dict[str, int]:
    chan = _channels.get(channel_id, {})
    senders = sum(1 for info in chan.values() if info.get("role") == "sender")
    receivers = sum(1 for info in chan.values() if info.get("role") == "receiver")
    return {"senders": senders, "receivers": receivers, "total": len(chan)}


def get_total_stats() -> dict[str, int]:
    active_channels = len(_channels)
    senders = 0
    receivers = 0
    for chan in _channels.values():
        for info in chan.values():
            if info.get("role") == "sender":
                senders += 1
            else:
                receivers += 1
    return {
        "active_channels": active_channels,
        "senders": senders,
        "receivers": receivers,
        "total_peers": senders + receivers,
    }


async def close_observer_sockets(
    *,
    observer_id: Optional[str] = None,
    reason: str = "Observer access revoked",
) -> int:
    """Close WebRTC signaling sockets belonging to a revoked Observer."""
    targets: list[tuple[str, str, WebSocket]] = []
    async with _channels_lock:
        for ch_id, chan in _channels.items():
            for pid, info in chan.items():
                if info.get("actor_role") == "observer" and (
                    observer_id is None or info.get("actor_id") == observer_id
                ):
                    targets.append((ch_id, pid, info["ws"]))
        for ch_id, pid, _ in targets:
            chan = _channels.get(ch_id)
            if chan:
                chan.pop(pid, None)
                if not chan:
                    _channels.pop(ch_id, None)

    closed = 0
    for _, _, ws in targets:
        try:
            await ws.send_json({"type": "session_closed", "reason": reason})
        except Exception:
            pass
        try:
            await ws.close(code=4003, reason=reason[:120])
        except Exception:
            pass
        closed += 1
    return closed


async def close_all_observer_sockets(reason: str = "Session closed") -> int:
    return await close_observer_sockets(observer_id=None, reason=reason)
