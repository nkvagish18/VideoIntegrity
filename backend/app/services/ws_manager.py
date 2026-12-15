"""WebSocket connection registry and thread-safe event broadcaster."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from fastapi import WebSocket

from app.services.hashing import utc_now_iso

logger = logging.getLogger("videointegrity.ws")


class WebSocketManager:
    """Manages active /ws/live clients and broadcasts contract-compliant event envelopes."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._meta: dict[WebSocket, dict[str, Any]] = {}
        self._lock = asyncio.Lock()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._last_event_name: Optional[str] = None
        self._last_event_at: Optional[str] = None

    def set_event_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    @property
    def client_count(self) -> int:
        return len(self._connections)

    def connected_observer_count(self) -> int:
        return sum(1 for meta in self._meta.values() if meta.get("role") == "observer")

    def get_stats(self) -> dict[str, Any]:
        host_count = sum(1 for m in self._meta.values() if m.get("role") == "host")
        observer_count = sum(1 for m in self._meta.values() if m.get("role") == "observer")
        return {
            "total_clients": len(self._connections),
            "host_clients": host_count,
            "observer_clients": observer_count,
            "last_event_name": self._last_event_name,
            "last_event_at": self._last_event_at,
        }

    @staticmethod
    def build_envelope(event: str, data: dict[str, Any]) -> dict[str, Any]:
        return {
            "event": event,
            "timestamp": utc_now_iso(),
            "data": data,
        }

    async def connect(
        self,
        websocket: WebSocket,
        *,
        role: str = "host",
        actor_id: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections.add(websocket)
            self._meta[websocket] = {
                "role": role,
                "actor_id": actor_id,
                "session_id": session_id,
                "connected_at": utc_now_iso(),
            }

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections.discard(websocket)
            self._meta.pop(websocket, None)

    async def disconnect_observers(
        self,
        *,
        observer_id: Optional[str] = None,
        session_id: Optional[str] = None,
        reason: str = "Observer access revoked",
    ) -> int:
        async with self._lock:
            to_close = [
                ws
                for ws, meta in self._meta.items()
                if meta.get("role") == "observer"
                and (observer_id is None or meta.get("actor_id") == observer_id)
                and (session_id is None or meta.get("session_id") == session_id)
            ]
        closed = 0
        for ws in to_close:
            try:
                await ws.send_json(
                    self.build_envelope("observer_revoked", {"reason": reason, "observer_id": observer_id})
                )
            except Exception:
                pass
            try:
                await ws.close(code=4003, reason=reason[:120])
            except Exception:
                pass
            await self.disconnect(ws)
            closed += 1
        return closed

    async def send_to_client(
        self, websocket: WebSocket, event: str, data: dict[str, Any]
    ) -> None:
        payload = self.build_envelope(event, data)
        try:
            await websocket.send_json(payload)
        except Exception:
            await self.disconnect(websocket)

    async def broadcast(self, event: str, data: dict[str, Any]) -> None:
        self._last_event_name = event
        self._last_event_at = utc_now_iso()
        async with self._lock:
            targets = list(self._connections)
        if not targets:
            return

        payload = self.build_envelope(event, data)
        dead: list[WebSocket] = []

        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception as exc:
                logger.debug("Removing disconnected WebSocket client: %s", exc)
                dead.append(ws)

        if dead:
            async with self._lock:
                for ws in dead:
                    self._connections.discard(ws)
                    self._meta.pop(ws, None)

    def broadcast_threadsafe(self, event: str, data: dict[str, Any]) -> None:
        """Schedule a broadcast safely from a background capture thread."""
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            asyncio.run_coroutine_threadsafe(self.broadcast(event, data), loop)
        except Exception as exc:
            logger.debug("Failed to schedule WebSocket broadcast: %s", exc)
