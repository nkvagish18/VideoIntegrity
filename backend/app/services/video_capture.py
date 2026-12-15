"""Thread-safe OpenCV video capture service (webcam, synthetic, file) with FS1-LINK chaining,
Ed25519 checkpoint broadcasting, and producer heartbeat monitoring.
"""

from __future__ import annotations

import base64
import logging
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np

from app.config import CHECKPOINT_INTERVAL, DEFAULT_ENCODING, HEARTBEAT_TIMEOUT_SEC
from app.database.db import IntegrityDatabase
from app.models.schemas import AlertSeverity, APIError, StreamSource, StreamState
from app.services.hashing import utc_now_iso
from app.services.video_upload import make_thumbnail_bytes
from app.services.ws_manager import WebSocketManager

logger = logging.getLogger("frameseal.capture")


def _new_stream_id() -> str:
    now = datetime.now(timezone.utc)
    return now.strftime("str_%Y%m%d_%H%M%S")


def _open_webcam_capture(device_index: int) -> cv2.VideoCapture:
    if sys.platform.startswith("win"):
        cap = cv2.VideoCapture(device_index, cv2.CAP_DSHOW)
        if cap.isOpened():
            return cap
        cap.release()
    return cv2.VideoCapture(device_index)


def _generate_synthetic_frame(frame_seq: int, timestamp: str) -> np.ndarray:
    """Clearly labelled synthetic OpenCV test feed (never presented as real webcam)."""
    width, height = 640, 360
    frame = np.zeros((height, width, 3), dtype=np.uint8)

    y_grad = np.linspace(12, 36, height, dtype=np.uint8)[:, None]
    x_grad = np.linspace(18, 52, width, dtype=np.uint8)[None, :]
    frame[:, :, 0] = np.clip(x_grad + 28, 0, 255)
    frame[:, :, 1] = np.clip(y_grad + 16, 0, 255)
    frame[:, :, 2] = 18

    bar_x = (frame_seq * 23) % (width - 80)
    cv2.rectangle(frame, (bar_x, 270), (bar_x + 80, 295), (220, 210, 35), -1)

    hue_shift = (frame_seq * 17) % 255
    cv2.circle(frame, (width - 65, 65), 28, (230, (255 - hue_shift), hue_shift), -1)

    cv2.rectangle(frame, (20, 20), (width - 20, height - 20), (190, 170, 50), 2)
    cv2.putText(
        frame,
        "FRAMESEAL // SYNTHETIC SIMULATION FEED",
        (36, 62),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.65,
        (240, 248, 255),
        2,
        cv2.LINE_AA,
    )
    cv2.putText(
        frame,
        f"SOURCE: SYNTHETIC (NON-CAMERA)   TICK: #{frame_seq:06d}",
        (36, 118),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (220, 210, 100),
        1,
        cv2.LINE_AA,
    )
    cv2.putText(
        frame,
        f"UTC: {timestamp}",
        (36, 162),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.6,
        (160, 255, 220),
        1,
        cv2.LINE_AA,
    )
    cv2.putText(
        frame,
        "FS1-LINK SHA-256 + ED25519 SEALING",
        (36, 225),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.65,
        (210, 240, 100),
        2,
        cv2.LINE_AA,
    )
    return frame


class VideoCaptureManager:
    """Coordinates single-threaded OpenCV capture, FS1-LINK chaining, heartbeats, and WS push."""

    def __init__(
        self,
        db: IntegrityDatabase,
        ws_manager: WebSocketManager,
        *,
        signer: Optional[Any] = None,
    ) -> None:
        self._db = db
        self._ws = ws_manager
        self._signer = signer
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._status: StreamState = StreamState.IDLE
        self._stream_id: Optional[str] = None
        self._source: Optional[StreamSource] = None
        self._fps: Optional[float] = None
        self._started_at: Optional[str] = None
        self._stopped_at: Optional[str] = None
        self._last_heartbeat_at: Optional[str] = None
        self._last_heartbeat_mono: Optional[float] = None
        self._last_error: Optional[str] = None
        self._synthetic_tick: int = 0

    def get_status_dict(self) -> dict[str, Any]:
        with self._lock:
            status = self._status.value
            stream_id = self._stream_id
            source = self._source.value if self._source is not None else None
            fps = self._fps
            started_at = self._started_at
            stopped_at = self._stopped_at
            last_hb_at = self._last_heartbeat_at
            last_hb_mono = self._last_heartbeat_mono

        summary = self._db.get_summary()
        stream_cut = bool(summary.get("stream_cut", False)) or status == StreamState.CUT.value
        heartbeat_ok = not stream_cut
        if status == StreamState.RUNNING.value and last_hb_mono is not None:
            if (time.monotonic() - last_hb_mono) > HEARTBEAT_TIMEOUT_SEC:
                heartbeat_ok = False
        if stream_cut:
            status = StreamState.CUT.value

        pub_fp = (
            self._signer.get_public_identity()["public_key_fingerprint"]
            if self._signer is not None
            else None
        )

        return {
            "status": status,
            "stream_id": stream_id,
            "source": source,
            "fps": fps,
            "started_at": started_at,
            "stopped_at": stopped_at,
            "frames_captured": summary["total_records"],
            "valid_records": summary["valid_records"],
            "compromised_records": summary["compromised_records"],
            "latest_frame_id": summary["latest_frame_id"],
            "latest_chain_hash": summary["latest_chain_hash"],
            "integrity_status": summary["integrity_status"],
            "tamper_active": summary["tamper_active"],
            "active_tamper_count": summary["active_tamper_count"],
            "checkpoints_count": summary["checkpoints_count"],
            "checkpoint_interval": CHECKPOINT_INTERVAL,
            "heartbeat_ok": heartbeat_ok,
            "last_heartbeat_at": last_hb_at,
            "incidents_count": summary["incidents_count"],
            "public_key_fingerprint": pub_fp,
            "connected_ws_clients": self._ws.client_count,
        }

    def get_integrity_dict(self) -> dict[str, Any]:
        summary = self._db.get_summary()
        sources = self._db.list_sources()
        connected = sum(
            1 for s in sources if s.get("status") not in ("disconnected", "expired", "idle")
        )
        return {
            "integrity_status": summary["integrity_status"],
            "total_records": summary["total_records"],
            "valid_records": summary["valid_records"],
            "compromised_records": summary["compromised_records"],
            "latest_frame_id": summary["latest_frame_id"],
            "latest_chain_hash": summary["latest_chain_hash"],
            "tamper_active": summary["tamper_active"],
            "active_tamper_count": summary["active_tamper_count"],
            "checkpoints_count": summary["checkpoints_count"],
            "incidents_count": summary["incidents_count"],
            "heartbeat_ok": not bool(summary.get("stream_cut", False)),
            "connected_devices": connected,
            "sources": sources,
        }

    def start(
        self,
        *,
        source: str = "webcam",
        fps: float = 2.0,
        device_index: int = 0,
        file_path: Optional[str] = None,
        reset_existing: bool = False,
        jpeg_quality: int = 85,
    ) -> dict[str, Any]:
        try:
            parsed_source = StreamSource(source)
        except ValueError as exc:
            raise APIError(
                status_code=400,
                code="INVALID_SOURCE",
                message=f"Unsupported stream source '{source}'. Expected 'webcam', 'synthetic', or 'file'.",
                details={"allowed_sources": [s.value for s in StreamSource]},
            ) from exc

        if parsed_source == StreamSource.FILE:
            if not file_path or not file_path.strip():
                raise APIError(
                    status_code=400,
                    code="INVALID_SOURCE",
                    message="file_path is required when source is 'file'.",
                )
            if not Path(file_path).is_file():
                raise APIError(
                    status_code=400,
                    code="INVALID_SOURCE",
                    message=f"Video file not found: {file_path}",
                    details={"file_path": file_path},
                )

        with self._lock:
            if self._status == StreamState.RUNNING or (
                self._thread is not None and self._thread.is_alive()
            ):
                raise APIError(
                    status_code=409,
                    code="STREAM_ALREADY_RUNNING",
                    message="Video stream is already running.",
                    details={"stream_id": self._stream_id},
                )

            cap: Optional[cv2.VideoCapture] = None
            first_frame: Optional[np.ndarray] = None

            if parsed_source == StreamSource.WEBCAM:
                cap = _open_webcam_capture(device_index)
                if not cap.isOpened():
                    cap.release()
                    self._status = StreamState.ERROR
                    self._last_error = f"Unable to open webcam device {device_index}."
                    raise APIError(
                        status_code=500,
                        code="CAPTURE_INIT_FAILED",
                        message=f"Unable to open webcam device {device_index}. Ensure a camera is connected and not in use.",
                        details={"device_index": device_index},
                    )
                ok, frame = cap.read()
                if not ok or frame is None:
                    cap.release()
                    self._status = StreamState.ERROR
                    self._last_error = f"Webcam device {device_index} opened but failed to deliver frames."
                    raise APIError(
                        status_code=500,
                        code="CAPTURE_INIT_FAILED",
                        message=f"Webcam device {device_index} opened but failed to read an initial frame.",
                        details={"device_index": device_index},
                    )
                first_frame = frame

            elif parsed_source == StreamSource.FILE:
                cap = cv2.VideoCapture(str(file_path))
                if not cap.isOpened():
                    cap.release()
                    self._status = StreamState.ERROR
                    self._last_error = f"Unable to open video file '{file_path}'."
                    raise APIError(
                        status_code=500,
                        code="CAPTURE_INIT_FAILED",
                        message=f"OpenCV could not open video file '{file_path}'.",
                        details={"file_path": file_path},
                    )

            if reset_existing:
                self._db.clear_all()

            started_at = utc_now_iso()
            existing_count = self._db.get_summary()["total_records"]
            # Preserve existing session_id if continuing a chain, else generate new session ID
            if existing_count > 0 and not reset_existing:
                stream_id = self._db.get_active_session_id()
                if stream_id == "default":
                    stream_id = _new_stream_id()
            else:
                stream_id = _new_stream_id()

            self._stop_event.clear()
            self._status = StreamState.RUNNING
            self._stream_id = stream_id
            self._source = parsed_source
            self._fps = float(fps)
            self._started_at = started_at
            self._stopped_at = None
            self._last_heartbeat_at = started_at
            self._last_heartbeat_mono = time.monotonic()
            self._last_error = None

            self._thread = threading.Thread(
                target=self._capture_loop,
                name=f"FrameSealCapture-{stream_id}",
                kwargs={
                    "stream_id": stream_id,
                    "source": parsed_source,
                    "fps": float(fps),
                    "jpeg_quality": int(jpeg_quality),
                    "cap": cap,
                    "initial_frame": first_frame,
                },
                daemon=True,
            )
            self._thread.start()

        frames_captured = self._db.get_summary()["total_records"]
        self._db.sync_source_state("dev_laptop_webcam", status="streaming", fps=float(fps), last_heartbeat=started_at)
        self._ws.broadcast_threadsafe(
            "device_connected",
            {
                "device_id": "dev_laptop_webcam",
                "source_id": "src_laptop_webcam",
                "device_name": "Laptop Primary Camera",
                "device_type": parsed_source.value,
                "channel_id": None,
                "session_id": stream_id,
                "status": "streaming",
                "fps": float(fps),
                "frame_count": frames_captured,
                "last_heartbeat": started_at,
            },
        )
        self._ws.broadcast_threadsafe("stream_status", self.get_status_dict())
        self._ws.broadcast_threadsafe("integrity_update", self.get_integrity_dict())

        return {
            "status": StreamState.RUNNING.value,
            "stream_id": stream_id,
            "source": parsed_source.value,
            "fps": float(fps),
            "started_at": started_at,
            "frames_captured": frames_captured,
            "message": "Stream started successfully.",
        }

    def stop(self, *, allow_idle: bool = False) -> Optional[dict[str, Any]]:
        with self._lock:
            is_running = self._status == StreamState.RUNNING or (
                self._thread is not None and self._thread.is_alive()
            )
            if not is_running:
                if allow_idle:
                    return None
                raise APIError(
                    status_code=409,
                    code="STREAM_NOT_RUNNING",
                    message="Video stream is not currently running.",
                )
            self._stop_event.set()
            thread_to_join = self._thread

        if thread_to_join is not None and thread_to_join.is_alive():
            thread_to_join.join(timeout=4.0)

        stopped_at = utc_now_iso()
        with self._lock:
            self._status = StreamState.IDLE
            self._stopped_at = stopped_at
            self._thread = None
            stream_id = self._stream_id or "str_unknown"

        frames_captured = self._db.get_summary()["total_records"]
        self._db.sync_source_state("dev_laptop_webcam", status="connected", fps=0.0, last_heartbeat=stopped_at)
        self._ws.broadcast_threadsafe(
            "device_disconnected",
            {
                "device_id": "dev_laptop_webcam",
                "source_id": "src_laptop_webcam",
                "channel_id": None,
                "status": "connected",
                "reason": "stream_stopped",
                "purged": False,
            },
        )
        self._ws.broadcast_threadsafe("stream_status", self.get_status_dict())
        self._ws.broadcast_threadsafe("integrity_update", self.get_integrity_dict())

        return {
            "status": StreamState.IDLE.value,
            "stream_id": stream_id,
            "stopped_at": stopped_at,
            "frames_captured": frames_captured,
            "message": "Stream stopped successfully.",
        }

    def _capture_loop(
        self,
        *,
        stream_id: str,
        source: StreamSource,
        fps: float,
        jpeg_quality: int,
        cap: Optional[cv2.VideoCapture],
        initial_frame: Optional[np.ndarray],
    ) -> None:
        interval = 1.0 / max(fps, 0.5)
        consecutive_failures = 0
        max_consecutive_failures = 5
        pending_frame = initial_frame
        capture_start_mono = time.monotonic()

        try:
            while not self._stop_event.is_set():
                loop_start = time.monotonic()
                timestamp = utc_now_iso()
                media_ts_ms = round(max(0.0, (loop_start - capture_start_mono) * 1000.0), 2)

                frame: Optional[np.ndarray] = None
                if pending_frame is not None:
                    frame = pending_frame
                    pending_frame = None
                elif source == StreamSource.SYNTHETIC:
                    self._synthetic_tick += 1
                    frame = _generate_synthetic_frame(self._synthetic_tick, timestamp)
                elif cap is not None:
                    ok, grabbed = cap.read()
                    if not ok or grabbed is None:
                        if source == StreamSource.FILE:
                            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                            ok, grabbed = cap.read()
                        if not ok or grabbed is None:
                            consecutive_failures += 1
                            if consecutive_failures >= max_consecutive_failures:
                                self._handle_stream_error(
                                    f"Capture source '{source.value}' disconnected after {consecutive_failures} read failures."
                                )
                                break
                            self._stop_event.wait(timeout=0.25)
                            continue
                    consecutive_failures = 0
                    frame = grabbed

                if frame is None:
                    continue

                ok_enc, encoded_buf = cv2.imencode(
                    ".jpg",
                    frame,
                    [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_quality],
                )
                if not ok_enc or encoded_buf is None:
                    continue

                frame_bytes = encoded_buf.tobytes()
                thumb_bytes = make_thumbnail_bytes(frame)

                self._ws.broadcast_threadsafe(
                    "frame_captured",
                    {
                        "source_id": "src_laptop_webcam",
                        "device_id": "dev_laptop_webcam",
                        "source_type": source.value,
                        "session_id": stream_id,
                        "frame_number": None,
                        "source_seq": None,
                        "timestamp": timestamp,
                        "byte_size": len(frame_bytes),
                        "encoding": DEFAULT_ENCODING,
                    },
                )

                try:
                    record, checkpoint = self._db.append_frame_with_checkpoint(
                        frame_bytes=frame_bytes,
                        timestamp=timestamp,
                        session_id=stream_id,
                        source_type=source.value,
                        encoding=DEFAULT_ENCODING,
                        thumb_bytes=thumb_bytes,
                        device_id="dev_laptop_webcam",
                        source_id="src_laptop_webcam",
                        fps=fps,
                        media_timestamp_ms=media_ts_ms,
                    )
                except Exception as exc:
                    logger.exception("Database error persisting frame: %s", exc)
                    self._handle_stream_error(f"Database persistence error: {exc}")
                    break

                with self._lock:
                    self._last_heartbeat_at = timestamp
                    self._last_heartbeat_mono = time.monotonic()

                b64_img = base64.b64encode(frame_bytes).decode("ascii")
                frame_payload = dict(record)
                frame_payload["image_base64"] = b64_img
                self._ws.broadcast_threadsafe("frame_update", frame_payload)
                self._ws.broadcast_threadsafe(
                    "frame_sealed",
                    {
                        **record,
                        "source_device": "dev_laptop_webcam",
                        "verification_state": "verified",
                        "checkpoint_created": checkpoint is not None,
                        "checkpoint_id": record.get("checkpoint_id"),
                        "missing_sequences": [],
                        "fps": float(fps),
                        "image_base64": b64_img,
                    },
                )
                if checkpoint is not None:
                    cp_payload = {
                        **checkpoint,
                        "source_id": "src_laptop_webcam",
                        "device_id": "dev_laptop_webcam",
                    }
                    self._ws.broadcast_threadsafe("checkpoint_created", cp_payload)
                    self._ws.broadcast_threadsafe("checkpoint_signed", cp_payload)
                self._ws.broadcast_threadsafe("integrity_update", self.get_integrity_dict())

                elapsed = time.monotonic() - loop_start
                remaining = interval - elapsed
                if remaining > 0:
                    self._stop_event.wait(timeout=remaining)
        except Exception as exc:
            logger.exception("Unhandled error in capture loop: %s", exc)
            self._handle_stream_error(f"Unexpected capture loop error: {exc}")
        finally:
            if cap is not None:
                try:
                    cap.release()
                except Exception:
                    pass

    def _handle_stream_error(self, message: str) -> None:
        logger.error("Stream entered ERROR state: %s", message)
        stopped_at = utc_now_iso()
        with self._lock:
            self._status = StreamState.CUT
            self._stopped_at = stopped_at
            self._last_error = message
            session_id = self._stream_id or self._db.get_active_session_id()

        summary = self._db.get_summary()
        latest_fid = summary.get("latest_frame_id")
        now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        inc = self._db.record_incident(
            incident_id=f"inc_{now_tag}_cut_{int(time.time() * 1000) % 10000:04d}",
            session_id=session_id,
            frame_id=latest_fid,
            incident_type="STREAM_INTERRUPTED",
            severity=AlertSeverity.CRITICAL.value,
            expected_hash=None,
            actual_hash=None,
            verification_result="COMPROMISED",
            signature_status="STREAM_CUT",
            description=f"Stream Interrupted: {message}",
            details={"reason": message, "stopped_at": stopped_at},
        )
        self._db.sync_source_state("dev_laptop_webcam", status="error", fps=0.0, last_heartbeat=stopped_at)
        self._ws.broadcast_threadsafe(
            "incident_created",
            {**inc, "source_id": "src_laptop_webcam", "device_id": "dev_laptop_webcam"},
        )
        self._ws.broadcast_threadsafe(
            "stream_interrupted",
            {
                "source_id": "src_laptop_webcam",
                "device_id": "dev_laptop_webcam",
                "session_id": session_id,
                "reason": message,
                "last_frame_id": latest_fid,
                "interrupted_at": stopped_at,
                "incident_id": inc["incident_id"],
            },
        )
        self._ws.broadcast_threadsafe(
            "tamper_alert",
            {
                "alert_id": f"alt_{now_tag}_cut",
                "severity": AlertSeverity.CRITICAL.value,
                "tamper_type": "cut_video_stream",
                "affected_frame_ids": [latest_fid] if latest_fid else [],
                "violation_count": 1,
                "summary": inc["description"],
                "violations": [
                    {
                        "sequence_index": max(0, (latest_fid or 1) - 1),
                        "frame_id": latest_fid or 0,
                        "violation_type": "STREAM_INTERRUPTED",
                        "message": inc["description"],
                        "expected": "CONTINUOUS_HEARTBEAT",
                        "actual": "STREAM_INTERRUPTED",
                    }
                ],
            },
        )
        self._ws.broadcast_threadsafe("integrity_update", self.get_integrity_dict())
        self._ws.broadcast_threadsafe("stream_status", self.get_status_dict())
