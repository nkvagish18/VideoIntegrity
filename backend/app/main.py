"""FastAPI application entry point for FrameSeal (Team MINUSZERO)."""

from __future__ import annotations

import asyncio
import logging
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import CORS_ORIGINS, DB_PATH, KEYS_DIR, UPLOADS_DIR
from app.database.db import IntegrityDatabase
from app.models.schemas import APIError
from app.routes import (
    auth,
    chain,
    checkpoints,
    devices,
    forensics,
    signaling,
    sources,
    stream,
    tamper,
    upload,
    verify,
    ws,
)
from app.security.signing import ProducerSigner
from app.services import security_integration
from app.services.video_capture import VideoCaptureManager
from app.services.video_upload import VideoUploadManager
from app.services.ws_manager import WebSocketManager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("frameseal.main")


class AppContext:
    """Shared backend service container attached to app.state.ctx."""

    def __init__(
        self,
        db_path: Path | str = DB_PATH,
        keys_dir: Optional[Path | str] = None,
        uploads_dir: Optional[Path | str] = None,
    ) -> None:
        resolved_db = Path(db_path)
        resolved_keys = (
            Path(keys_dir)
            if keys_dir is not None
            else (KEYS_DIR if resolved_db == DB_PATH else resolved_db.parent / "keys")
        )
        resolved_uploads = (
            Path(uploads_dir)
            if uploads_dir is not None
            else (UPLOADS_DIR if resolved_db == DB_PATH else resolved_db.parent / "uploads")
        )

        self.signer = ProducerSigner(keys_dir=resolved_keys)
        self.db = IntegrityDatabase(db_path=resolved_db, signer=self.signer)
        self.ws = WebSocketManager()
        self.capture = VideoCaptureManager(
            db=self.db, ws_manager=self.ws, signer=self.signer
        )
        self.uploads = VideoUploadManager(
            db=self.db,
            ws_manager=self.ws,
            signer=self.signer,
            uploads_dir=resolved_uploads,
        )
        self._alert_lock = threading.Lock()
        self._alert_seq = 0

    def next_alert_seq(self) -> int:
        with self._alert_lock:
            self._alert_seq += 1
            return self._alert_seq


def create_app(
    db_path: Optional[Path | str] = None,
    keys_dir: Optional[Path | str] = None,
    uploads_dir: Optional[Path | str] = None,
) -> FastAPI:
    resolved_db_path = db_path if db_path is not None else DB_PATH

    @asynccontextmanager
    async def lifespan(fastapi_app: FastAPI) -> AsyncIterator[None]:
        ctx = fastapi_app.state.ctx
        ctx.ws.set_event_loop(asyncio.get_running_loop())
        pub_fp = ctx.signer.get_public_identity()["public_key_fingerprint"]
        summary = ctx.db.get_summary()
        logger.info(
            "FrameSeal backend started (db=%s, persisted_records=%d, checkpoints=%d, ed25519_fp=%s...)",
            ctx.db.db_path,
            summary["total_records"],
            summary["checkpoints_count"],
            pub_fp[:16],
        )
        reaper_stop = asyncio.Event()

        async def _session_reaper_loop() -> None:
            while not reaper_stop.is_set():
                try:
                    await asyncio.wait_for(reaper_stop.wait(), timeout=15.0)
                    break
                except asyncio.TimeoutError:
                    pass
                try:
                    cleanup = ctx.db.cleanup_sessions(purge_disconnected=False)
                    for item in cleanup.get("marked_disconnected", []):
                        await signaling.close_channel(
                            item.get("channel_id"),
                            reason=f"Session {item.get('reason')}",
                        )
                        if item.get("reason") == "heartbeat_timeout":
                            await ctx.ws.broadcast(
                                "stream_interrupted",
                                {
                                    "device_id": item.get("device_id"),
                                    "source_id": item.get("device_id"),
                                    "reason": "Mobile camera heartbeat timeout",
                                },
                            )
                            await ctx.ws.broadcast(
                                "device_disconnected",
                                {
                                    "device_id": item.get("device_id"),
                                    "source_id": item.get("device_id"),
                                    "status": "disconnected",
                                    "reason": "heartbeat_timeout",
                                    "purged": False,
                                },
                            )
                    if (
                        cleanup.get("expired_tokens")
                        or cleanup.get("marked_reconnecting")
                        or cleanup.get("marked_disconnected")
                    ):
                        await ctx.ws.broadcast("devices_cleaned", cleanup)
                        await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
                except Exception as exc:
                    logger.debug("Session reaper sweep warning: %s", exc)

        reaper_task = asyncio.create_task(_session_reaper_loop())
        try:
            yield
        finally:
            reaper_stop.set()
            reaper_task.cancel()
            try:
                await reaper_task
            except asyncio.CancelledError:
                pass
            ctx.capture.stop(allow_idle=True)
            logger.info("FrameSeal backend shut down cleanly.")

    fastapi_app = FastAPI(
        title="FrameSeal API — Team MINUSZERO",
        description="Every Frame Sealed. Every Edit Caught. Real-Time Video Integrity & Tamper Detection System.",
        version="2.0.0",
        lifespan=lifespan,
    )
    fastapi_app.state.ctx = AppContext(
        db_path=resolved_db_path,
        keys_dir=keys_dir,
        uploads_dir=uploads_dir,
    )

    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ORIGINS,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @fastapi_app.exception_handler(APIError)
    async def api_error_handler(_request: Request, exc: APIError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @fastapi_app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Invalid request parameters or JSON payload.",
                    "details": {"errors": exc.errors()},
                }
            },
        )

    @fastapi_app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": f"HTTP_{exc.status_code}",
                    "message": str(exc.detail),
                    "details": {},
                }
            },
        )

    @fastapi_app.exception_handler(Exception)
    async def unhandled_exception_handler(
        _request: Request, exc: Exception
    ) -> JSONResponse:
        logger.exception("Unhandled server exception: %s", exc)
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": "An unexpected internal server error occurred.",
                    "details": {},
                }
            },
        )

    @fastapi_app.get("/health", tags=["health"])
    @fastapi_app.get("/api/health", tags=["health"])
    async def health_check(request: Request) -> dict[str, object]:
        ctx = request.app.state.ctx
        pub_id = ctx.signer.get_public_identity()
        return {
            "status": "ok",
            "product": "FrameSeal",
            "team": "MINUSZERO",
            "chain_protocol": "FS1-LINK",
            "signature_algorithm": "Ed25519",
            "public_key_fingerprint": pub_id["public_key_fingerprint"],
            "verification_module_loaded": security_integration.is_verification_available(),
            "tamper_module_loaded": security_integration.is_tamper_available(),
        }

    fastapi_app.include_router(auth.router)
    fastapi_app.include_router(stream.router)
    fastapi_app.include_router(chain.router)
    fastapi_app.include_router(verify.router)
    fastapi_app.include_router(tamper.router)
    fastapi_app.include_router(checkpoints.router)
    fastapi_app.include_router(upload.router)
    fastapi_app.include_router(forensics.router)
    fastapi_app.include_router(devices.router)
    fastapi_app.include_router(sources.router)
    fastapi_app.include_router(signaling.router)
    fastapi_app.include_router(ws.router)

    return fastapi_app


app = create_app()
