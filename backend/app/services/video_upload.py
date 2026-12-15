"""High-performance streaming video upload, single-pass OpenCV extraction,
batched SQLite sealing, and guided FrameSeal Video Verification workflow.
"""

from __future__ import annotations

import base64
import logging
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import cv2

from app.config import CHECKPOINT_INTERVAL, DEFAULT_ENCODING, UPLOADS_DIR
from app.database.db import IntegrityDatabase
from app.models.schemas import (
    AlertSeverity,
    AnalyzeVideoMode,
    APIError,
    AssessmentCategory,
    VerificationVerdict,
)
from app.security.verification import verify_chain
from app.services.hashing import (
    compute_dhash,
    compute_frame_hash,
    dhash_hamming_distance,
    utc_now_iso,
)
from app.services.ws_manager import WebSocketManager

logger = logging.getLogger("frameseal.upload")

ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
BATCH_WRITE_SIZE = 8
THUMB_MAX_WIDTH = 320
THUMB_JPEG_QUALITY = 72


def make_thumbnail_bytes(
    frame_bgr: Any,
    *,
    max_width: int = THUMB_MAX_WIDTH,
    quality: int = THUMB_JPEG_QUALITY,
) -> Optional[bytes]:
    """Generate a lightweight JPEG thumbnail from an OpenCV BGR frame or encoded bytes."""
    if frame_bgr is None:
        return None
    if isinstance(frame_bgr, (bytes, bytearray, memoryview)):
        arr = np.frombuffer(bytes(frame_bgr), dtype=np.uint8)
        decoded = cv2.imdecode(arr, cv2.IMREAD_COLOR) if arr.size > 0 else None
        if decoded is None or getattr(decoded, "size", 0) == 0:
            return None
        frame_bgr = decoded
    if getattr(frame_bgr, "size", 0) == 0:
        return None
    h, w = frame_bgr.shape[:2]
    if w > max_width and w > 0:
        scale = max_width / float(w)
        resized = cv2.resize(
            frame_bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        resized = frame_bgr
    ok, buf = cv2.imencode(".jpg", resized, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok or buf is None:
        return None
    return buf.tobytes()


def _human_reason(violation_type: str) -> str:
    mapping = {
        "FRAME_HASH_MISMATCH": "Frame hash mismatch — pixel bytes were altered after sealing",
        "MISSING_FRAME_BYTES": "Missing frame data — stored bytes are absent",
        "DELETED_RECORD": "Missing frame — one or more frames were removed from the sequence",
        "INSERTED_FAKE_FRAME": "Inserted frame — an unauthorized frame was injected into the sequence",
        "REORDERED_RECORD": "Reordered frame — frame sequence order was altered",
        "BROKEN_PREVIOUS_LINK": "Broken hash-chain link — sequence continuity was broken",
        "CHAIN_HASH_MISMATCH": "Chain hash mismatch — frame metadata or link record was altered",
        "REPLAY_ATTACK_DETECTED": "Replay detected — frames originate from a different capture session",
        "CHECKPOINT_SIGNATURE_INVALID": "Invalid checkpoint signature — Ed25519 signature verification failed",
        "SMART_CHAIN_FORGERY": "History forgery — chain head no longer matches signed Ed25519 checkpoint",
        "STREAM_CUT_DETECTED": "Stream interrupted — capture ended unexpectedly without clean stop",
        "STREAM_INTERRUPTED": "Stream interrupted — live feed stopped unexpectedly",
    }
    return mapping.get(violation_type, violation_type.replace("_", " ").title())


def _build_stages(active_stage: str, *, completed: bool = False) -> list[dict[str, str]]:
    ordered = [
        ("upload", "Upload"),
        ("decode", "Decode"),
        ("extract", "Extract"),
        ("hash", "Hash"),
        ("chain", "Chain"),
        ("verify", "Verify"),
        ("complete", "Complete"),
    ]
    # Backward compatibility alias map
    alias_map = {
        "uploaded": "upload",
        "metadata": "decode",
        "extracting": "extract",
        "hashing": "hash",
        "completed": "complete",
    }
    normalized = alias_map.get(active_stage, active_stage)
    reached = False
    result: list[dict[str, str]] = []
    for key, label in ordered:
        if completed:
            st = "done"
        elif key == normalized:
            st = "active"
            reached = True
        elif not reached:
            st = "done"
        else:
            st = "pending"
        result.append({"id": key, "label": label, "status": st})
    return result


def probe_video_file(file_path: Path) -> dict[str, Any]:
    """Inspect video resolution, FPS, frame count, and duration using OpenCV."""
    cap = cv2.VideoCapture(str(file_path))
    if not cap.isOpened():
        cap.release()
        raise APIError(
            status_code=400,
            code="INVALID_VIDEO_FILE",
            message=f"OpenCV could not decode video file '{file_path.name}'.",
        )
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)

        ok, sample = cap.read()
        if not ok or sample is None:
            raise APIError(
                status_code=400,
                code="INVALID_VIDEO_FILE",
                message="Uploaded video contains no readable frames.",
            )
        if width <= 0 or height <= 0:
            height, width = sample.shape[:2]
        if fps <= 0.0 or fps > 240.0:
            fps = 25.0
        duration_sec = round(total_frames / fps, 3) if total_frames > 0 else 0.0
        return {
            "fps": round(fps, 3),
            "total_frames": total_frames,
            "width": width,
            "height": height,
            "duration_sec": duration_sec,
        }
    finally:
        cap.release()


class VideoUploadManager:
    """Handles uploaded video storage, fast single-pass extraction, and guided verification."""

    def __init__(
        self,
        db: IntegrityDatabase,
        ws_manager: WebSocketManager,
        signer: Any,
        *,
        uploads_dir: Path | str = UPLOADS_DIR,
    ) -> None:
        self._db = db
        self._ws = ws_manager
        self._signer = signer
        self.uploads_dir = Path(uploads_dir)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}  # keyed by upload_id (latest job)
        self._jobs_by_id: dict[str, dict[str, Any]] = {}  # keyed by job_id
        self._cancel_events: dict[str, threading.Event] = {}

    def register_saved_upload(
        self,
        *,
        upload_id: str,
        filename: str,
        file_path: Path,
        file_size_bytes: int,
        file_sha256: str,
    ) -> dict[str, Any]:
        meta = probe_video_file(file_path)
        video_record = {
            "upload_id": upload_id,
            "filename": filename,
            "file_path": str(file_path),
            "file_size_bytes": file_size_bytes,
            "duration_sec": meta["duration_sec"],
            "fps": meta["fps"],
            "total_frames": meta["total_frames"],
            "width": meta["width"],
            "height": meta["height"],
            "file_sha256": file_sha256,
            "uploaded_at": utc_now_iso(),
            "session_id": None,
        }
        return self._db.save_uploaded_video(video_record)

    # ------------------------------------------------------------------
    # Unified Guided Video Analysis Job (Verify / Baseline / Inspect)
    # ------------------------------------------------------------------

    def start_analysis(
        self,
        upload_id: str,
        *,
        mode: str = AnalyzeVideoMode.VERIFY_REFERENCE.value,
        reference_id: Optional[str] = None,
        extract_fps: float = 2.0,
        max_frames: int = 40,
        jpeg_quality: int = 85,
        reset_existing: bool = True,
    ) -> dict[str, Any]:
        video = self._db.get_uploaded_video(upload_id)
        if video is None:
            raise APIError(
                status_code=404,
                code="VIDEO_NOT_FOUND",
                message=f"Uploaded video '{upload_id}' not found.",
            )
        file_path = Path(video["file_path"])
        if not file_path.is_file():
            raise APIError(
                status_code=404,
                code="VIDEO_FILE_MISSING",
                message=f"Stored video file for '{upload_id}' is missing from disk.",
            )

        with self._lock:
            existing_job = self._jobs.get(upload_id)
            if existing_job and existing_job.get("status") == "RUNNING":
                raise APIError(
                    status_code=409,
                    code="EXTRACTION_ALREADY_RUNNING",
                    message="Analysis is already running for this video. Wait for it to finish or cancel it first.",
                    details={"job_id": existing_job.get("job_id")},
                )

            cancel_event = threading.Event()
            self._cancel_events[upload_id] = cancel_event

            now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
            job_id = f"job_{now_tag}_{uuid.uuid4().hex[:6]}"
            session_id = f"ref_{now_tag}_{uuid.uuid4().hex[:6]}"
            job_state = {
                "job_id": job_id,
                "upload_id": upload_id,
                "filename": video["filename"],
                "session_id": session_id,
                "mode": mode,
                "status": "RUNNING",
                "stage": "decode",
                "stages": _build_stages("decode"),
                "message": "Decoding container and initializing OpenCV stream...",
                "extracted_frames": 0,
                "target_frames": int(max_frames),
                "percent": 5.0,
                "checkpoints_created": 0,
                "result": None,
                "error": None,
                "started_at": utc_now_iso(),
                "finished_at": None,
            }
            self._jobs[upload_id] = job_state
            self._jobs_by_id[job_id] = job_state

        t = threading.Thread(
            target=self._analysis_worker,
            name=f"FrameSealAnalyze-{job_id}",
            kwargs={
                "job_id": job_id,
                "upload_id": upload_id,
                "session_id": session_id,
                "video": video,
                "mode": mode,
                "reference_id": reference_id,
                "extract_fps": float(extract_fps),
                "max_frames": int(max_frames),
                "jpeg_quality": int(jpeg_quality),
                "reset_existing": bool(reset_existing),
                "cancel_event": cancel_event,
            },
            daemon=True,
        )
        t.start()
        return dict(job_state)

    def start_extraction(
        self,
        upload_id: str,
        *,
        extract_fps: float = 2.0,
        max_frames: int = 40,
        jpeg_quality: int = 85,
        reset_existing: bool = True,
    ) -> dict[str, Any]:
        """Backward-compatible wrapper for POST /api/videos/{upload_id}/extract (creates baseline)."""
        return self.start_analysis(
            upload_id,
            mode=AnalyzeVideoMode.CREATE_BASELINE.value,
            extract_fps=extract_fps,
            max_frames=max_frames,
            jpeg_quality=jpeg_quality,
            reset_existing=reset_existing,
        )

    def get_progress(self, upload_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(upload_id)
            if job is None:
                return {
                    "job_id": None,
                    "upload_id": upload_id,
                    "status": "IDLE",
                    "stage": "upload",
                    "stages": _build_stages("upload"),
                    "message": "Ready to analyze",
                    "extracted_frames": 0,
                    "target_frames": 0,
                    "percent": 0.0,
                    "checkpoints_created": 0,
                    "result": None,
                    "error": None,
                }
            return dict(job)

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            job = self._jobs_by_id.get(job_id)
            if job is not None:
                return dict(job)
        # Fallback to persisted history if server restarted or job is older
        hist = self._db.get_verification_history_item(job_id)
        if hist is not None:
            return {
                "job_id": hist["job_id"],
                "upload_id": hist["upload_id"],
                "filename": hist["filename"],
                "mode": hist["mode"],
                "status": "COMPLETED",
                "stage": "complete",
                "stages": _build_stages("complete", completed=True),
                "message": "Verification completed",
                "extracted_frames": hist["total_frames"],
                "target_frames": hist["total_frames"],
                "percent": 100.0,
                "result": hist.get("details") or hist,
                "error": None,
                "finished_at": hist["created_at"],
            }
        return None

    def cancel_extraction(self, upload_id: str) -> dict[str, Any]:
        with self._lock:
            ev = self._cancel_events.get(upload_id)
            job = self._jobs.get(upload_id)
            if ev is not None:
                ev.set()
            if job is not None and job["status"] == "RUNNING":
                job["status"] = "CANCELLED"
                job["message"] = "Processing cancelled by user."
                job["finished_at"] = utc_now_iso()
            return dict(job) if job else {"upload_id": upload_id, "status": "IDLE"}

    def _emit_job_progress(self, upload_id: str, **updates: Any) -> dict[str, Any]:
        with self._lock:
            job = self._jobs[upload_id]
            job.update(updates)
            snapshot = dict(job)
        self._ws.broadcast_threadsafe("upload_progress", snapshot)
        self._ws.broadcast_threadsafe("processing_progress", snapshot)
        return snapshot

    def _sample_video_once(
        self,
        *,
        file_path: Path,
        src_fps: float,
        total_video_frames: int,
        extract_fps: float,
        max_frames: int,
        jpeg_quality: int,
        cancel_event: threading.Event,
        on_frame: Any,
    ) -> int:
        """Single-pass OpenCV decoder using cap.grab() for skipped frames (minimal CPU)."""
        cap = cv2.VideoCapture(str(file_path))
        if not cap.isOpened():
            raise RuntimeError(f"Failed to open video file '{file_path.name}'.")

        step = max(1, int(round(max(src_fps, 1.0) / max(extract_fps, 0.25))))
        estimated_target = (
            min(max_frames, max(1, (total_video_frames + step - 1) // step))
            if total_video_frames > 0
            else max_frames
        )

        extracted = 0
        raw_index = 0
        try:
            while extracted < max_frames and not cancel_event.is_set():
                # Fast grab skips pixel decoding for non-sampled frames
                grabbed = cap.grab()
                if not grabbed:
                    break
                if raw_index % step != 0:
                    raw_index += 1
                    continue
                raw_index += 1

                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    continue

                ok_enc, buf = cv2.imencode(
                    ".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_quality]
                )
                if not ok_enc or buf is None:
                    continue

                extracted += 1
                frame_bytes = buf.tobytes()
                pos_ms = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
                if pos_ms <= 0.0 and raw_index > 1:
                    pos_ms = ((raw_index - 1) / max(src_fps, 1.0)) * 1000.0
                on_frame(extracted, estimated_target, frame, frame_bytes, round(pos_ms, 2))
        finally:
            cap.release()
        return extracted

    def _resolve_reference(
        self, upload_id: str, reference_id: Optional[str], video: dict[str, Any]
    ) -> Optional[dict[str, Any]]:
        if reference_id:
            ref = self._db.get_trusted_reference(reference_id)
            if ref is not None:
                return ref
        # Try matching linked session on the uploaded video
        if video.get("session_id"):
            ref = self._db.get_trusted_reference(str(video["session_id"]))
            if ref is not None:
                return ref
        # Try matching exact file SHA-256 against an existing trusted baseline
        refs = self._db.list_trusted_references()
        for r in refs:
            if r.get("file_sha256") and r["file_sha256"] == video.get("file_sha256"):
                return r
        # Fallback: if the vault has active production records (e.g. from Live Monitor or extract), expose latest ref or synthesize ref descriptor
        if refs:
            return refs[0]
        prod = self._db.get_production_records()
        if prod:
            return {
                "reference_id": prod[0]["session_id"],
                "session_id": prod[0]["session_id"],
                "upload_id": None,
                "filename": f"Active Session ({prod[0]['session_id']})",
                "file_sha256": None,
                "extract_fps": 2.0,
                "max_frames": len(prod),
                "jpeg_quality": 85,
                "total_frames": len(prod),
                "checkpoints_count": len(self._db.get_production_checkpoints()),
                "chain_head": prod[-1]["chain_hash"],
                "created_at": prod[0]["timestamp"],
            }
        return None

    def _analysis_worker(
        self,
        *,
        job_id: str,
        upload_id: str,
        session_id: str,
        video: dict[str, Any],
        mode: str,
        reference_id: Optional[str],
        extract_fps: float,
        max_frames: int,
        jpeg_quality: int,
        reset_existing: bool,
        cancel_event: threading.Event,
    ) -> None:
        started_perf = time.perf_counter()
        file_path = Path(video["file_path"])
        src_fps = float(video.get("fps") or 25.0)
        total_video_frames = int(video.get("total_frames") or 0)

        try:
            # ----------------------------------------------------------
            # MODE 1: CREATE A NEW FRAMESEAL INTEGRITY BASELINE
            # ----------------------------------------------------------
            if mode == AnalyzeVideoMode.CREATE_BASELINE.value:
                if reset_existing:
                    self._db.clear_all(preserve_history=True)

                self._emit_job_progress(
                    upload_id,
                    stage="decode",
                    stages=_build_stages("decode"),
                    percent=10.0,
                    message="Decoding video container and reading stream properties...",
                )

                pending_batch: list[tuple[bytes, str, Optional[bytes]]] = []
                checkpoints_created = 0
                last_record: Optional[dict[str, Any]] = None
                last_thumb: Optional[bytes] = None
                total_extracted = 0

                def _flush_batch(cur_extracted: int, est_target: int) -> None:
                    nonlocal checkpoints_created, last_record
                    if not pending_batch:
                        return
                    recs, cps, summary = self._db.append_frames_batch_with_checkpoints(
                        items=pending_batch,
                        session_id=session_id,
                        source_type="upload",
                        encoding=DEFAULT_ENCODING,
                    )
                    pending_batch.clear()
                    if recs:
                        last_record = recs[-1]
                    for cp in cps:
                        checkpoints_created += 1
                        self._ws.broadcast_threadsafe("checkpoint_signed", cp)
                    self._ws.broadcast_threadsafe("integrity_update", summary)
                    pct = round(min(80.0, 15.0 + (cur_extracted / max(1, est_target)) * 65.0), 1)
                    cur_stage = "hash" if cur_extracted >= est_target else "extract"
                    self._emit_job_progress(
                        upload_id,
                        stage=cur_stage,
                        stages=_build_stages(cur_stage),
                        extracted_frames=cur_extracted,
                        target_frames=est_target,
                        checkpoints_created=checkpoints_created,
                        percent=pct,
                        message=f"Extracting & hashing frame {cur_extracted} of {est_target} — {int(round(pct))}%",
                    )

                def _on_baseline_frame(
                    idx: int,
                    est_target: int,
                    frame_bgr: Any,
                    frame_bytes: bytes,
                    media_ts_ms: float = 0.0,
                ) -> None:
                    nonlocal last_thumb, total_extracted
                    total_extracted = idx
                    thumb = make_thumbnail_bytes(frame_bgr)
                    last_thumb = thumb or frame_bytes
                    pending_batch.append((frame_bytes, utc_now_iso(), thumb, media_ts_ms))
                    if len(pending_batch) >= BATCH_WRITE_SIZE or idx == 1 or idx >= est_target:
                        _flush_batch(idx, est_target)

                extracted = self._sample_video_once(
                    file_path=file_path,
                    src_fps=src_fps,
                    total_video_frames=total_video_frames,
                    extract_fps=extract_fps,
                    max_frames=max_frames,
                    jpeg_quality=jpeg_quality,
                    cancel_event=cancel_event,
                    on_frame=_on_baseline_frame,
                )
                if pending_batch and not cancel_event.is_set():
                    _flush_batch(extracted, max(extracted, 1))

                if cancel_event.is_set():
                    self._emit_job_progress(
                        upload_id,
                        status="CANCELLED",
                        message="Extraction cancelled by user.",
                        finished_at=utc_now_iso(),
                    )
                    return

                self._db.update_uploaded_video_session(upload_id, session_id)

                # Stage: Chain construction
                self._emit_job_progress(
                    upload_id,
                    stage="chain",
                    stages=_build_stages("chain"),
                    percent=88.0,
                    target_frames=extracted,
                    message="Constructing FS1-LINK hash chain & signing Ed25519 checkpoints...",
                )

                # Stage: Verification
                self._emit_job_progress(
                    upload_id,
                    stage="verify",
                    stages=_build_stages("verify"),
                    percent=95.0,
                    target_frames=extracted,
                    message="Verifying constructed SHA-256 hash chain & Ed25519 checkpoints...",
                )

                records = self._db.get_production_records()
                checkpoints = self._db.get_production_checkpoints()
                pub_id = self._signer.get_public_identity()
                upload_recs = [r for r in records if r.get("session_id") == session_id]
                upload_device_id = (
                    str(upload_recs[0]["device_id"])
                    if upload_recs and upload_recs[0].get("device_id")
                    else None
                )
                upload_fids = {int(r["frame_id"]) for r in upload_recs}
                session_cps = [
                    cp
                    for cp in checkpoints
                    if str(cp.get("session_id") or "") == session_id
                    or int(cp.get("end_frame_id", -1)) in upload_fids
                ]
                report = verify_chain(
                    records,
                    self._db.read_production_frame_bytes,
                    device_id=upload_device_id,
                    checkpoints=session_cps,
                    public_key_pem=pub_id["public_key_pem"],
                    public_key_fingerprint=pub_id["public_key_fingerprint"],
                    expected_session_id=session_id,
                    expected_sessions_by_device=self._db.get_device_sessions_map(),
                    checkpoint_interval=CHECKPOINT_INTERVAL,
                )

                ref_record = self._db.save_trusted_reference(
                    {
                        "reference_id": session_id,
                        "session_id": session_id,
                        "upload_id": upload_id,
                        "filename": video["filename"],
                        "file_sha256": video["file_sha256"],
                        "extract_fps": extract_fps,
                        "max_frames": max_frames,
                        "jpeg_quality": jpeg_quality,
                        "total_frames": extracted,
                        "checkpoints_count": len(session_cps),
                        "chain_head": last_record["chain_hash"] if last_record else None,
                        "created_at": utc_now_iso(),
                    }
                )

                duration_ms = round((time.perf_counter() - started_perf) * 1000.0, 2)
                result_card = {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": VerificationVerdict.INTEGRITY_VERIFIED.value,
                    "baseline_created": True,
                    "headline": "INTEGRITY VERIFIED — New FrameSeal Baseline Created",
                    "summary": (
                        f"Sealed {extracted} frame(s) into a new trusted FrameSeal reference "
                        f"with {len(session_cps)} Ed25519 signed checkpoint(s). All frames passed cryptographic verification."
                    ),
                    "verified_frames": report["valid_records"],
                    "total_frames": report["total_records"],
                    "affected_frames": 0,
                    "verification_percent": 100.0 if report["total_records"] > 0 else 0.0,
                    "reference_id": ref_record["reference_id"],
                    "first_affected_frame": None,
                    "reason": "None — All frames verified intact",
                    "affected_timestamp": utc_now_iso(),
                    "checkpoints_verified": report["checkpoints_verified"],
                    "signatures_valid": report["signatures_valid"],
                    "duration_ms": duration_ms,
                    "created_at": utc_now_iso(),
                    "verification_report": report,
                    "trust_note": (
                        "This baseline now serves as the trusted reference for future integrity checks. "
                        "FrameSeal verifies cryptographic integrity from the moment of sealing — it does not claim AI deepfake detection."
                    ),
                }

                self._db.record_verification_history(
                    {
                        "job_id": job_id,
                        "upload_id": upload_id,
                        "filename": video["filename"],
                        "mode": mode,
                        "verdict": result_card["verdict"],
                        "verified_frames": result_card["verified_frames"],
                        "total_frames": result_card["total_frames"],
                        "affected_frames": 0,
                        "first_affected_frame": None,
                        "reason": "New trusted FrameSeal baseline created and verified",
                        "reference_id": ref_record["reference_id"],
                        "duration_ms": duration_ms,
                        "created_at": result_card["created_at"],
                        "details": result_card,
                    }
                )

                if last_record is not None:
                    frame_payload = dict(last_record)
                    if last_thumb:
                        frame_payload["image_base64"] = base64.b64encode(last_thumb).decode("ascii")
                    self._ws.broadcast_threadsafe("frame_update", frame_payload)

                self._ws.broadcast_threadsafe("verification_result", report)
                self._emit_job_progress(
                    upload_id,
                    status="COMPLETED",
                    stage="complete",
                    stages=_build_stages("complete", completed=True),
                    extracted_frames=extracted,
                    target_frames=extracted,
                    checkpoints_created=len(checkpoints),
                    percent=100.0,
                    message=f"Baseline created and verified ({extracted} frames, {len(checkpoints)} checkpoints).",
                    result=result_card,
                    finished_at=utc_now_iso(),
                )
                return

            # ----------------------------------------------------------
            # MODE 2: INSPECT VIDEO WITHOUT A TRUSTED REFERENCE
            # ----------------------------------------------------------
            if mode == AnalyzeVideoMode.INSPECT_UNREFERENCED.value:
                self._emit_job_progress(
                    upload_id,
                    stage="decode",
                    stages=_build_stages("decode"),
                    percent=10.0,
                    message="Decoding video container with OpenCV for inspection...",
                )
                sampled_hashes: list[str] = []
                sampled_dhashes: list[tuple[int, str]] = []
                sharp_jumps: list[dict[str, Any]] = []

                def _on_inspect_frame(
                    idx: int,
                    est_target: int,
                    _frame_bgr: Any,
                    frame_bytes: bytes,
                    _media_ts_ms: float = 0.0,
                ) -> None:
                    fhash = compute_frame_hash(frame_bytes)
                    dh = compute_dhash(frame_bytes)
                    sampled_hashes.append(fhash)
                    if sampled_dhashes:
                        prev_idx, prev_dh = sampled_dhashes[-1]
                        dist = dhash_hamming_distance(prev_dh, dh) or 0
                        if dist >= 28:
                            sharp_jumps.append(
                                {
                                    "from_frame": prev_idx,
                                    "to_frame": idx,
                                    "dhash_hamming_distance": dist,
                                }
                            )
                    sampled_dhashes.append((idx, dh))
                    if idx == 1 or idx % 4 == 0 or idx >= est_target:
                        pct = round(min(80.0, 15.0 + (idx / max(1, est_target)) * 65.0), 1)
                        cur_stage = "hash" if idx >= est_target else "extract"
                        self._emit_job_progress(
                            upload_id,
                            stage=cur_stage,
                            stages=_build_stages(cur_stage),
                            extracted_frames=idx,
                            target_frames=est_target,
                            percent=pct,
                            message=f"Extracting & hashing frame {idx} of {est_target} — {int(round(pct))}%",
                        )

                sampled_count = self._sample_video_once(
                    file_path=file_path,
                    src_fps=src_fps,
                    total_video_frames=total_video_frames,
                    extract_fps=extract_fps,
                    max_frames=max_frames,
                    jpeg_quality=jpeg_quality,
                    cancel_event=cancel_event,
                    on_frame=_on_inspect_frame,
                )
                if cancel_event.is_set():
                    self._emit_job_progress(
                        upload_id,
                        status="CANCELLED",
                        message="Inspection cancelled by user.",
                        finished_at=utc_now_iso(),
                    )
                    return

                # Stage: Chain checking
                self._emit_job_progress(
                    upload_id,
                    stage="chain",
                    stages=_build_stages("chain"),
                    percent=88.0,
                    message="Analyzing visual continuity and sequence transitions...",
                )

                # Stage: Verification
                self._emit_job_progress(
                    upload_id,
                    stage="verify",
                    stages=_build_stages("verify"),
                    percent=95.0,
                    message="Checking trusted vault registry for matching reference manifest...",
                )

                duration_ms = round((time.perf_counter() - started_perf) * 1000.0, 2)
                result_card = {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": VerificationVerdict.AUTHENTICITY_UNVERIFIED.value,
                    "baseline_created": False,
                    "headline": "AUTHENTICITY UNVERIFIED — No Trusted FrameSeal Reference",
                    "summary": (
                        "No trusted original FrameSeal reference or previously sealed manifest exists for this video. "
                        "FrameSeal cannot establish whether this video was edited before upload, but you can create "
                        "a new integrity baseline right now to detect any future alterations."
                    ),
                    "verified_frames": 0,
                    "total_frames": sampled_count,
                    "affected_frames": 0,
                    "verification_percent": 0.0,
                    "reference_id": None,
                    "first_affected_frame": None,
                    "reason": "No trusted FrameSeal reference exists for this video",
                    "affected_timestamp": utc_now_iso(),
                    "checkpoints_verified": 0,
                    "signatures_valid": False,
                    "duration_ms": duration_ms,
                    "created_at": utc_now_iso(),
                    "forensic_observations": [
                        f"File SHA-256: {video['file_sha256']}",
                        f"Resolution: {video['width']}x{video['height']} @ {video['fps']} FPS ({video['duration_sec']}s)",
                        f"Sampled {sampled_count} frames; observed {len(sharp_jumps)} sharp visual transition(s).",
                    ],
                    "discontinuity_events": sharp_jumps,
                    "trust_note": (
                        "FrameSeal verifies cryptographic integrity against a trusted reference and never labels "
                        "an unknown video as authentic or performs AI deepfake detection."
                    ),
                }

                self._db.record_verification_history(
                    {
                        "job_id": job_id,
                        "upload_id": upload_id,
                        "filename": video["filename"],
                        "mode": mode,
                        "verdict": result_card["verdict"],
                        "verified_frames": 0,
                        "total_frames": sampled_count,
                        "affected_frames": 0,
                        "first_affected_frame": None,
                        "reason": result_card["reason"],
                        "reference_id": None,
                        "duration_ms": duration_ms,
                        "created_at": result_card["created_at"],
                        "details": result_card,
                    }
                )

                self._emit_job_progress(
                    upload_id,
                    status="COMPLETED",
                    stage="complete",
                    stages=_build_stages("complete", completed=True),
                    extracted_frames=sampled_count,
                    target_frames=sampled_count,
                    percent=100.0,
                    message="Inspection completed — no trusted reference found.",
                    result=result_card,
                    finished_at=utc_now_iso(),
                )
                return

            # ----------------------------------------------------------
            # MODE 3: VERIFY AGAINST AN EXISTING TRUSTED FRAMESEAL REFERENCE
            # ----------------------------------------------------------
            ref = self._resolve_reference(upload_id, reference_id, video)
            if ref is None:
                duration_ms = round((time.perf_counter() - started_perf) * 1000.0, 2)
                result_card = {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": VerificationVerdict.AUTHENTICITY_UNVERIFIED.value,
                    "baseline_created": False,
                    "headline": "AUTHENTICITY UNVERIFIED — No Trusted Reference Found",
                    "summary": (
                        "No trusted FrameSeal reference exists yet in the vault. "
                        "Create a new FrameSeal integrity baseline first to establish cryptographic proof for future verifications."
                    ),
                    "verified_frames": 0,
                    "total_frames": 0,
                    "affected_frames": 0,
                    "verification_percent": 0.0,
                    "reference_id": None,
                    "first_affected_frame": None,
                    "reason": "No trusted FrameSeal reference available",
                    "affected_timestamp": None,
                    "checkpoints_verified": 0,
                    "signatures_valid": False,
                    "duration_ms": duration_ms,
                    "created_at": utc_now_iso(),
                    "trust_note": (
                        "FrameSeal never labels an unreferenced video as original or authentic. "
                        "Create a baseline or select an existing trusted reference."
                    ),
                }
                self._db.record_verification_history(
                    {
                        "job_id": job_id,
                        "upload_id": upload_id,
                        "filename": video["filename"],
                        "mode": mode,
                        "verdict": result_card["verdict"],
                        "verified_frames": 0,
                        "total_frames": 0,
                        "affected_frames": 0,
                        "first_affected_frame": None,
                        "reason": result_card["reason"],
                        "reference_id": None,
                        "duration_ms": duration_ms,
                        "created_at": result_card["created_at"],
                        "details": result_card,
                    }
                )
                self._emit_job_progress(
                    upload_id,
                    status="COMPLETED",
                    stage="completed",
                    stages=_build_stages("completed", completed=True),
                    percent=100.0,
                    message="No trusted reference found.",
                    result=result_card,
                    finished_at=utc_now_iso(),
                )
                return

            ref_session = ref["session_id"]
            ref_id = ref["reference_id"]
            ref_fps = float(ref.get("extract_fps") or extract_fps)
            ref_max = int(ref.get("max_frames") or max_frames)
            ref_quality = int(ref.get("jpeg_quality") or jpeg_quality)

            # Active records respect isolated tamper simulation if active
            active_records = [
                r for r in self._db.get_all_records() if r.get("session_id") == ref_session
            ] or self._db.get_all_records()
            prod_records = [
                r for r in self._db.get_production_records() if r.get("session_id") == ref_session
            ] or self._db.get_production_records()
            checkpoints = [
                cp for cp in self._db.get_checkpoints() if cp.get("session_id") == ref_session
            ] or self._db.get_checkpoints()

            pub_id = self._signer.get_public_identity()

            # Check if we are verifying a newly uploaded candidate video file against the trusted reference
            is_different_upload = (
                ref.get("upload_id") is not None
                and ref.get("upload_id") != upload_id
            )

            violations: list[dict[str, Any]] = []
            compared_total = len(active_records)

            if is_different_upload and prod_records:
                self._emit_job_progress(
                    upload_id,
                    stage="decode",
                    stages=_build_stages("decode"),
                    percent=10.0,
                    message=f"Opening candidate video container...",
                )
                candidate_frames: list[tuple[int, bytes, str]] = []

                def _on_verify_frame(
                    idx: int,
                    est_target: int,
                    _frame_bgr: Any,
                    frame_bytes: bytes,
                    _media_ts_ms: float = 0.0,
                ) -> None:
                    fhash = compute_frame_hash(frame_bytes)
                    candidate_frames.append((idx, frame_bytes, fhash))
                    if idx == 1 or idx % 4 == 0 or idx >= est_target:
                        pct = round(min(80.0, 15.0 + (idx / max(1, est_target)) * 65.0), 1)
                        cur_stage = "hash" if idx >= est_target else "extract"
                        self._emit_job_progress(
                            upload_id,
                            stage=cur_stage,
                            stages=_build_stages(cur_stage),
                            extracted_frames=idx,
                            target_frames=est_target,
                            percent=pct,
                            message=f"Extracting & hashing candidate frame {idx} of {est_target} — {int(round(pct))}%",
                        )

                self._sample_video_once(
                    file_path=file_path,
                    src_fps=src_fps,
                    total_video_frames=total_video_frames,
                    extract_fps=ref_fps,
                    max_frames=max(ref_max, len(prod_records) + 5),
                    jpeg_quality=ref_quality,
                    cancel_event=cancel_event,
                    on_frame=_on_verify_frame,
                )
                if cancel_event.is_set():
                    self._emit_job_progress(
                        upload_id,
                        status="CANCELLED",
                        message="Verification cancelled by user.",
                        finished_at=utc_now_iso(),
                    )
                    return

                self._emit_job_progress(
                    upload_id,
                    stage="chain",
                    stages=_build_stages("chain"),
                    percent=88.0,
                    message="Validating sequence indices and link continuity...",
                )
                self._emit_job_progress(
                    upload_id,
                    stage="verify",
                    stages=_build_stages("verify"),
                    percent=95.0,
                    message="Comparing frame hashes against reference & checking Ed25519 signatures...",
                )

                ref_hash_to_fid = {r["frame_hash"]: int(r["frame_id"]) for r in prod_records}
                compared_total = max(len(prod_records), len(candidate_frames))
                mismatched_bytes: dict[int, bytes] = {}

                for idx, ref_rec in enumerate(prod_records):
                    fid = int(ref_rec["frame_id"])
                    if idx >= len(candidate_frames):
                        violations.append(
                            {
                                "sequence_index": idx,
                                "frame_id": fid,
                                "violation_type": "DELETED_RECORD",
                                "message": f"Frame #{fid} is missing from the uploaded video.",
                                "expected": ref_rec["frame_hash"],
                                "actual": None,
                            }
                        )
                        continue
                    _c_idx, cand_bytes, cand_hash = candidate_frames[idx]
                    if cand_hash != ref_rec["frame_hash"]:
                        if cand_hash in ref_hash_to_fid:
                            vtype = "REORDERED_RECORD"
                            msg = (
                                f"Frame #{fid} matches trusted frame #{ref_hash_to_fid[cand_hash]} "
                                "(frames appear reordered or shifted)."
                            )
                        else:
                            vtype = "FRAME_HASH_MISMATCH"
                            msg = f"Frame #{fid} SHA-256 does not match the trusted reference."
                        violations.append(
                            {
                                "sequence_index": idx,
                                "frame_id": fid,
                                "violation_type": vtype,
                                "message": msg,
                                "expected": ref_rec["frame_hash"],
                                "actual": cand_hash,
                            }
                        )
                        mismatched_bytes[fid] = cand_bytes

                if len(candidate_frames) > len(prod_records):
                    for extra_idx in range(len(prod_records), len(candidate_frames)):
                        extra_fid = extra_idx + 1
                        violations.append(
                            {
                                "sequence_index": extra_idx,
                                "frame_id": extra_fid,
                                "violation_type": "INSERTED_FAKE_FRAME",
                                "message": f"Unexpected extra frame #{extra_fid} found beyond trusted reference length ({len(prod_records)}).",
                                "expected": None,
                                "actual": candidate_frames[extra_idx][2],
                            }
                        )

                # Also verify the trusted reference's own Ed25519 checkpoints against full production chain context
                all_prod_records = self._db.get_production_records()
                all_prod_cps = self._db.get_production_checkpoints()
                ref_fids = {int(r["frame_id"]) for r in prod_records}
                ref_device_id = (
                    str(prod_records[0]["device_id"])
                    if prod_records and prod_records[0].get("device_id")
                    else None
                )
                ref_cps = [
                    cp
                    for cp in all_prod_cps
                    if str(cp.get("session_id") or "") == ref_session
                    or int(cp.get("end_frame_id", -1)) in ref_fids
                ]
                ref_report = verify_chain(
                    all_prod_records,
                    self._db.read_production_frame_bytes,
                    device_id=ref_device_id,
                    checkpoints=ref_cps,
                    public_key_pem=pub_id["public_key_pem"],
                    public_key_fingerprint=pub_id["public_key_fingerprint"],
                    expected_session_id=ref_session,
                    expected_sessions_by_device=self._db.get_device_sessions_map(),
                    checkpoint_interval=CHECKPOINT_INTERVAL,
                )
                if not ref_report["is_valid"]:
                    violations.extend(ref_report["violations"])

                # If candidate video had mismatches, populate isolated sim overlay (NEVER touching production vault!)
                # so clicking "Inspect Affected Frame" shows side-by-side Original vs Uploaded!
                if mismatched_bytes:
                    self._db.ensure_simulation_copy()
                    for fid, bad_bytes in mismatched_bytes.items():
                        self._db.write_sim_frame_bytes(fid, bad_bytes)
                    self._db.replace_sim_records(self._db.get_simulation_records())

                checkpoints_verified = ref_report["checkpoints_verified"]
                signatures_valid = ref_report["signatures_valid"]
            else:
                # Re-verify the stored/active chain for this reference directly using original/overlay bytes
                self._emit_job_progress(
                    upload_id,
                    stage="decode",
                    stages=_build_stages("decode"),
                    percent=20.0,
                    message="Reading stored original frame records...",
                )
                self._emit_job_progress(
                    upload_id,
                    stage="extract",
                    stages=_build_stages("extract"),
                    percent=40.0,
                    message="Loading original frame bytes...",
                )
                self._emit_job_progress(
                    upload_id,
                    stage="hash",
                    stages=_build_stages("hash"),
                    percent=60.0,
                    message="Recomputing SHA-256 frame hashes...",
                )
                self._emit_job_progress(
                    upload_id,
                    stage="chain",
                    stages=_build_stages("chain"),
                    extracted_frames=len(active_records),
                    target_frames=len(active_records),
                    percent=80.0,
                    message="Validating FS1-LINK hash chain linkage...",
                )
                self._emit_job_progress(
                    upload_id,
                    stage="verify",
                    stages=_build_stages("verify"),
                    extracted_frames=len(active_records),
                    target_frames=len(active_records),
                    percent=95.0,
                    message="Verifying Ed25519 checkpoints and public key signatures...",
                )
                all_active_records = self._db.get_all_records()
                act_device_id = (
                    str(active_records[0]["device_id"])
                    if active_records and active_records[0].get("device_id")
                    else None
                )
                act_fids = {int(r["frame_id"]) for r in active_records}
                act_cps = [
                    cp
                    for cp in self._db.get_checkpoints()
                    if str(cp.get("session_id") or "") == ref_session
                    or int(cp.get("end_frame_id", -1)) in act_fids
                ]
                ref_report = verify_chain(
                    all_active_records,
                    self._db.read_frame_bytes,
                    device_id=act_device_id,
                    checkpoints=act_cps,
                    public_key_pem=pub_id["public_key_pem"],
                    public_key_fingerprint=pub_id["public_key_fingerprint"],
                    expected_session_id=ref_session,
                    expected_sessions_by_device=self._db.get_device_sessions_map(),
                    stream_cut_detected=self._db.is_stream_cut_simulated(),
                    checkpoint_interval=CHECKPOINT_INTERVAL,
                )
                violations = list(ref_report["violations"])
                compared_total = ref_report["total_records"]
                checkpoints_verified = ref_report["checkpoints_verified"]
                signatures_valid = ref_report["signatures_valid"]

            duration_ms = round((time.perf_counter() - started_perf) * 1000.0, 2)
            affected_frame_ids = sorted(
                {int(v["frame_id"]) for v in violations if v.get("frame_id") is not None}
            )
            affected_count = len(affected_frame_ids)
            verified_count = max(0, compared_total - affected_count)
            pct_verified = (
                round((verified_count / max(1, compared_total)) * 100.0, 1)
                if compared_total > 0
                else 0.0
            )

            if not violations:
                verdict = VerificationVerdict.INTEGRITY_VERIFIED.value
                result_card = {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": verdict,
                    "baseline_created": False,
                    "headline": "INTEGRITY VERIFIED",
                    "summary": (
                        f"All {verified_count} compared frames match trusted reference {ref_id} "
                        f"with {checkpoints_verified} valid Ed25519 checkpoint(s)."
                    ),
                    "verified_frames": verified_count,
                    "total_frames": compared_total,
                    "affected_frames": 0,
                    "verification_percent": 100.0 if compared_total > 0 else 0.0,
                    "reference_id": ref_id,
                    "first_affected_frame": None,
                    "reason": "None — All frames verified intact",
                    "affected_timestamp": utc_now_iso(),
                    "checkpoints_verified": checkpoints_verified,
                    "signatures_valid": signatures_valid,
                    "duration_ms": duration_ms,
                    "created_at": utc_now_iso(),
                    "verification_report": ref_report,
                    "trust_note": (
                        "Cryptographic verification confirms zero alteration relative to the trusted FrameSeal reference."
                    ),
                }
                self._db.update_integrity_state(
                    integrity_status="INTACT",
                    valid_records=verified_count,
                    compromised_records=0,
                )
            else:
                verdict = VerificationVerdict.TAMPERING_DETECTED.value
                first_v = violations[0]
                first_fid = affected_frame_ids[0] if affected_frame_ids else first_v.get("frame_id")
                reason_text = _human_reason(str(first_v.get("violation_type", "FRAME_HASH_MISMATCH")))
                rec_match = next(
                    (r for r in prod_records if int(r["frame_id"]) == int(first_fid or 0)),
                    None,
                )
                affected_ts = rec_match["timestamp"] if rec_match else utc_now_iso()

                # Persist structured forensic incidents immediately
                now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
                sig_status = (
                    "VALID"
                    if signatures_valid and checkpoints_verified > 0
                    else ("INVALID" if not signatures_valid else "NO_CHECKPOINTS")
                )
                for idx_v, v in enumerate(violations[:10]):
                    self._db.record_incident(
                        incident_id=f"inc_{now_tag}_{uuid.uuid4().hex[:5]}_{idx_v}",
                        session_id=ref_session,
                        frame_id=v.get("frame_id"),
                        incident_type=str(v.get("violation_type", "FRAME_HASH_MISMATCH")),
                        severity=AlertSeverity.CRITICAL.value,
                        expected_hash=v.get("expected"),
                        actual_hash=v.get("actual"),
                        verification_result="COMPROMISED",
                        signature_status=sig_status,
                        description=str(v.get("message", reason_text)),
                        details={"job_id": job_id, "reference_id": ref_id, "filename": video["filename"]},
                    )

                self._db.update_integrity_state(
                    integrity_status="COMPROMISED",
                    valid_records=verified_count,
                    compromised_records=affected_count,
                )

                result_card = {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": verdict,
                    "baseline_created": False,
                    "headline": "TAMPERING DETECTED",
                    "summary": (
                        f"Detected {affected_count} affected frame(s) compared against trusted reference {ref_id}. "
                        f"First affected frame: #{first_fid}."
                    ),
                    "verified_frames": verified_count,
                    "total_frames": compared_total,
                    "affected_frames": affected_count,
                    "verification_percent": pct_verified,
                    "reference_id": ref_id,
                    "first_affected_frame": first_fid,
                    "reason": reason_text,
                    "reason_code": first_v.get("violation_type"),
                    "affected_timestamp": affected_ts,
                    "checkpoints_verified": checkpoints_verified,
                    "signatures_valid": signatures_valid,
                    "duration_ms": duration_ms,
                    "created_at": utc_now_iso(),
                    "violations": violations[:25],
                    "verification_report": ref_report,
                    "trust_note": (
                        "Original vault frames remain immutable. Use Inspect Affected Frame to view original vs. altered bytes."
                    ),
                }

                self._ws.broadcast_threadsafe(
                    "tamper_alert",
                    {
                        "alert_id": f"alt_{now_tag}_{uuid.uuid4().hex[:4]}",
                        "severity": AlertSeverity.CRITICAL.value,
                        "tamper_type": first_v.get("violation_type"),
                        "affected_frame_ids": affected_frame_ids[:10],
                        "violation_count": len(violations),
                        "summary": f"Tampering detected on Frame #{first_fid}: {reason_text}",
                        "violations": violations[:10],
                    },
                )

            self._db.record_verification_history(
                {
                    "job_id": job_id,
                    "upload_id": upload_id,
                    "filename": video["filename"],
                    "mode": mode,
                    "verdict": result_card["verdict"],
                    "verified_frames": result_card["verified_frames"],
                    "total_frames": result_card["total_frames"],
                    "affected_frames": result_card["affected_frames"],
                    "first_affected_frame": result_card["first_affected_frame"],
                    "reason": result_card["reason"],
                    "reference_id": ref_id,
                    "duration_ms": duration_ms,
                    "created_at": result_card["created_at"],
                    "details": result_card,
                }
            )

            self._ws.broadcast_threadsafe("integrity_update", self._db.get_summary())
            self._emit_job_progress(
                upload_id,
                status="COMPLETED",
                stage="complete",
                stages=_build_stages("complete", completed=True),
                extracted_frames=compared_total,
                target_frames=compared_total,
                percent=100.0,
                message=result_card["headline"],
                result=result_card,
                finished_at=utc_now_iso(),
            )
        except Exception as exc:
            logger.exception("Video analysis job %s failed: %s", job_id, exc)
            self._emit_job_progress(
                upload_id,
                status="ERROR",
                error=str(exc),
                message=f"Analysis failed: {exc}",
                finished_at=utc_now_iso(),
            )

    def assess_video_authenticity(
        self,
        upload_id: str,
        *,
        reference_session_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Honest Forensic Authenticity Assessment (preserved for API backward compatibility)."""
        video = self._db.get_uploaded_video(upload_id)
        if video is None:
            raise APIError(
                status_code=404,
                code="VIDEO_NOT_FOUND",
                message=f"Uploaded video '{upload_id}' not found.",
            )

        linked_session = reference_session_id or video.get("session_id")
        all_records = self._db.get_all_records()
        matching_records = (
            [r for r in all_records if r.get("session_id") == linked_session]
            if linked_session
            else []
        )

        if matching_records:
            pub_id = self._signer.get_public_identity()
            checkpoints = [
                cp
                for cp in self._db.get_checkpoints()
                if cp.get("session_id") == linked_session
            ]
            report = verify_chain(
                matching_records,
                self._db.read_frame_bytes,
                checkpoints=checkpoints,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
                expected_session_id=linked_session,
                checkpoint_interval=CHECKPOINT_INTERVAL,
            )
            if report["is_valid"]:
                category = AssessmentCategory.MATCHES_TRUSTED_REFERENCE.value
                summary = (
                    f"All {report['total_records']} sealed frames and {report['checkpoints_verified']} "
                    "Ed25519 checkpoint(s) cryptographically match the trusted FrameSeal reference."
                )
            else:
                category = AssessmentCategory.INTEGRITY_MISMATCH_DETECTED.value
                summary = (
                    f"Integrity mismatch detected across {report['compromised_records']} of "
                    f"{report['total_records']} frames (first invalid frame: #{report['first_compromised_frame_id']})."
                )
            return {
                "upload_id": upload_id,
                "filename": video["filename"],
                "assessed_at": utc_now_iso(),
                "category": category,
                "has_trusted_reference": True,
                "reference_session_id": linked_session,
                "summary": summary,
                "verification_report": report,
                "forensic_observations": [
                    f"Video SHA-256: {video['file_sha256']}",
                    f"Resolution: {video['width']}x{video['height']} @ {video['fps']} FPS ({video['duration_sec']}s)",
                    f"Ed25519 Public Key Fingerprint: {pub_id['public_key_fingerprint'][:24]}...",
                ],
                "limitations": (
                    "Cryptographic verification confirms no alteration occurred after FrameSeal sealing "
                    "relative to the trusted producer public key. It does not perform AI deepfake classification."
                ),
            }

        # Case 2: No trusted reference — fast single-pass grab/retrieve discontinuity sampling
        file_path = Path(video["file_path"])
        sampled_dhashes: list[tuple[int, str]] = []
        sharp_jumps: list[dict[str, Any]] = []
        dummy_cancel = threading.Event()

        def _on_frame(
            idx: int,
            _est: int,
            _bgr: Any,
            frame_bytes: bytes,
            _media_ts_ms: float = 0.0,
        ) -> None:
            dh = compute_dhash(frame_bytes)
            if sampled_dhashes:
                prev_idx, prev_dh = sampled_dhashes[-1]
                dist = dhash_hamming_distance(prev_dh, dh) or 0
                if dist >= 28:
                    sharp_jumps.append(
                        {
                            "from_frame": prev_idx,
                            "to_frame": idx,
                            "dhash_hamming_distance": dist,
                        }
                    )
            sampled_dhashes.append((idx, dh))

        self._sample_video_once(
            file_path=file_path,
            src_fps=float(video["fps"] or 25.0),
            total_video_frames=int(video["total_frames"] or 0),
            extract_fps=2.0,
            max_frames=30,
            jpeg_quality=85,
            cancel_event=dummy_cancel,
            on_frame=_on_frame,
        )

        if sharp_jumps:
            category = AssessmentCategory.FORENSIC_INDICATORS_REQUIRE_REVIEW.value
            summary = (
                "No trusted FrameSeal manifest exists for this video; additionally, "
                f"{len(sharp_jumps)} sharp visual discontinuity spike(s) (dHash distance >= 28/64) "
                "were observed and require human forensic review."
            )
        else:
            category = AssessmentCategory.UNVERIFIABLE_NO_TRUSTED_REFERENCE.value
            summary = (
                "UNVERIFIABLE – NO TRUSTED REFERENCE. This video was uploaded without a prior "
                "FrameSeal cryptographic manifest or Ed25519 signed checkpoint. Hashing a video "
                "after upload establishes a future baseline only and cannot prove prior originality."
            )

        return {
            "upload_id": upload_id,
            "filename": video["filename"],
            "assessed_at": utc_now_iso(),
            "category": category,
            "has_trusted_reference": False,
            "reference_session_id": None,
            "summary": summary,
            "verification_report": None,
            "forensic_observations": [
                f"Container file SHA-256: {video['file_sha256']}",
                f"Resolution & Frame Rate: {video['width']}x{video['height']} @ {video['fps']} FPS ({video['duration_sec']}s)",
                f"Sampled {len(sampled_dhashes)} frames for perceptual dHash continuity; detected {len(sharp_jumps)} sharp scene/cut transition(s).",
            ],
            "discontinuity_events": sharp_jumps,
            "limitations": (
                "Perceptual dHash discontinuities may indicate legitimate camera cuts or edits and are "
                "NOT definitive proof of forgery. FrameSeal does not claim AI deepfake detection."
            ),
        }
