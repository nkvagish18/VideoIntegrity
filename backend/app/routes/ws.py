"""WebSocket route: ws://HOST:8000/ws/live."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from app.security.auth import Role, resolve_ws_principal

router = APIRouter(tags=["websocket"])


@router.websocket("/ws/live")
async def websocket_live(
    websocket: WebSocket,
    ticket: Optional[str] = Query(default=None),
) -> None:
    ctx = websocket.app.state.ctx
    principal = resolve_ws_principal(websocket, ticket=ticket)
    if principal.role not in (Role.HOST, Role.OBSERVER):
        await websocket.close(
            code=4003,
            reason=(principal.auth_error_message or "Unauthorized WebSocket subscription")[:120],
        )
        return

    await ctx.ws.connect(
        websocket,
        role=principal.role.value,
        actor_id=principal.actor_id,
        session_id=principal.session_id,
    )

    try:
        # Hydrate newly connected client immediately per API_CONTRACT.md Section 6
        await ctx.ws.send_to_client(
            websocket, "stream_status", ctx.capture.get_status_dict()
        )
        await ctx.ws.send_to_client(
            websocket, "integrity_update", ctx.capture.get_integrity_dict()
        )

        while True:
            message = await websocket.receive_json()
            if isinstance(message, dict) and message.get("event") == "ping":
                await ctx.ws.send_to_client(websocket, "pong", {})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        await ctx.ws.disconnect(websocket)
