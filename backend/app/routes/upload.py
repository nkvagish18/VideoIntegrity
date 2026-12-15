"""Streaming video upload, fast OpenCV analysis jobs, trusted references, and HTTP Range video preview."""

from __future__ import annotations

import hashlib
import mimetypes
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, File, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse

from app.models.schemas import (
    AnalyzeVideoRequest,
    APIError,
    AssessmentRequest,
    ExtractVideoRequest,
)
from app.security.auth import AuthPrincipal, require_host, require_observer_or_host
from app.services.video_upload import ALLOWED_VIDEO_EXTENSIONS, _build_stages

router = APIRouter(prefix="/api", tags=["video-upload"])

CHUNK_SIZE = 1024 * 1024  # 1 MiB streaming chunks (never loads whole video into RAM)
MAX_UPLOAD_SIZE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB limit


@router.post("/videos/upload")
async def upload_video(
    request: Request,
    file: UploadFile = File(...),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    if not file.filename:
        raise APIError(400, "INVALID_VIDEO_FILE", "Uploaded file must have a filename.")

    ext = Path(file.filename).suffix.lower()
    if ext not in ALLOWED_VIDEO_EXTENSIONS:
        raise APIError(
            400,
            "UNSUPPORTED_VIDEO_FORMAT",
            f"Unsupported video format '{ext}'. Supported: {', '.join(sorted(ALLOWED_VIDEO_EXTENSIONS))}.",
        )

    ctx = request.app.state.ctx
    upload_id = f"vid_{uuid.uuid4().hex[:12]}"
    dest_path = ctx.uploads.uploads_dir / f"{upload_id}{ext}"

    sha = hashlib.sha256()
    total_size = 0
    try:
        with open(dest_path, "wb") as out:
            while True:
                chunk = await file.read(CHUNK_SIZE)
                if not chunk:
                    break
                total_size += len(chunk)
                if total_size > MAX_UPLOAD_SIZE_BYTES:
                    raise APIError(
                        413,
                        "FILE_TOO_LARGE",
                        "Uploaded video exceeds the maximum allowable size of 2 GB.",
                    )
                out.write(chunk)
                sha.update(chunk)
    except APIError:
        if dest_path.exists():
            dest_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        if dest_path.exists():
            dest_path.unlink(missing_ok=True)
        raise APIError(500, "UPLOAD_FAILED", f"Failed to save uploaded video: {exc}") from exc
    finally:
        await file.close()

    if total_size == 0:
        dest_path.unlink(missing_ok=True)
        raise APIError(400, "INVALID_VIDEO_FILE", "Uploaded video file is empty.")

    try:
        info = ctx.uploads.register_saved_upload(
            upload_id=upload_id,
            filename=file.filename,
            file_path=dest_path,
            file_size_bytes=total_size,
            file_sha256=sha.hexdigest(),
        )
    except APIError:
        dest_path.unlink(missing_ok=True)
        raise

    return {
        **info,
        "stream_url": f"/api/videos/{upload_id}/stream",
        "stage": "upload",
        "stages": _build_stages("upload"),
    }


@router.get("/videos")
async def list_uploaded_videos(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    videos = ctx.db.list_uploaded_videos()
    return {
        "total": len(videos),
        "videos": [
            {**v, "stream_url": f"/api/videos/{v['upload_id']}/stream"} for v in videos
        ],
    }


@router.get("/videos/jobs/{job_id}")
async def get_analysis_job(
    job_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    job = ctx.uploads.get_job(job_id)
    if job is None:
        raise APIError(404, "JOB_NOT_FOUND", f"Analysis job '{job_id}' not found.")
    return job


@router.get("/videos/{upload_id}/stream")
async def stream_uploaded_video(
    upload_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
):
    """Serve uploaded video with HTTP Range support for smooth HTML5 seek/play/pause."""
    ctx = request.app.state.ctx
    video = ctx.db.get_uploaded_video(upload_id)
    if video is None:
        raise APIError(404, "VIDEO_NOT_FOUND", f"Uploaded video '{upload_id}' not found.")
    path = Path(video["file_path"])
    if not path.is_file():
        raise APIError(404, "VIDEO_FILE_MISSING", "Video file not found on disk.")

    media_type = mimetypes.guess_type(str(path))[0] or "video/mp4"
    file_size = path.stat().st_size
    range_header = request.headers.get("range")

    if not range_header:
        return FileResponse(path, media_type=media_type, filename=video["filename"])

    try:
        range_spec = range_header.replace("bytes=", "").strip()
        start_str, end_str = range_spec.split("-", 1)
        start = int(start_str) if start_str else 0
        end = int(end_str) if end_str else file_size - 1
        end = min(end, file_size - 1)
        if start > end or start < 0:
            raise ValueError("Invalid range")
    except Exception:
        return FileResponse(path, media_type=media_type, filename=video["filename"])

    content_length = end - start + 1

    def iter_range():
        with open(path, "rb") as f:
            f.seek(start)
            remaining = content_length
            while remaining > 0:
                chunk = f.read(min(CHUNK_SIZE, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    headers = {
        "Content-Range": f"bytes {start}-{end}/{file_size}",
        "Accept-Ranges": "bytes",
        "Content-Length": str(content_length),
    }
    return StreamingResponse(iter_range(), status_code=206, headers=headers, media_type=media_type)


@router.post("/videos/{upload_id}/analyze")
async def analyze_uploaded_video(
    upload_id: str,
    request: Request,
    payload: AnalyzeVideoRequest = Body(default_factory=AnalyzeVideoRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Start guided background video analysis job (returns job_id immediately)."""
    ctx = request.app.state.ctx
    return ctx.uploads.start_analysis(
        upload_id,
        mode=payload.mode.value,
        reference_id=payload.reference_id,
        extract_fps=payload.extract_fps,
        max_frames=payload.max_frames,
        jpeg_quality=payload.jpeg_quality,
        reset_existing=payload.reset_existing,
    )


@router.post("/videos/{upload_id}/extract")
async def start_video_extraction(
    upload_id: str,
    request: Request,
    payload: ExtractVideoRequest = Body(default_factory=ExtractVideoRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    return ctx.uploads.start_extraction(
        upload_id,
        extract_fps=payload.extract_fps,
        max_frames=payload.max_frames,
        jpeg_quality=payload.jpeg_quality,
        reset_existing=payload.reset_existing,
    )


@router.get("/videos/{upload_id}/progress")
async def get_video_extraction_progress(
    upload_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    return ctx.uploads.get_progress(upload_id)


@router.post("/videos/{upload_id}/cancel")
async def cancel_video_extraction(
    upload_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    return ctx.uploads.cancel_extraction(upload_id)


@router.get("/references")
async def list_trusted_references(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """List available trusted FrameSeal integrity baselines."""
    ctx = request.app.state.ctx
    refs = ctx.db.list_trusted_references()
    return {
        "total": len(refs),
        "references": refs,
    }


@router.get("/verifications/history")
async def list_verification_history(
    request: Request,
    limit: int = Query(default=25, ge=1, le=200),
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """List recent video verification runs for the Overview dashboard."""
    ctx = request.app.state.ctx
    items = ctx.db.list_verification_history(limit=limit)
    return {
        "total": len(items),
        "verifications": items,
    }


@router.post("/assessment/analyze")
async def analyze_video_authenticity(
    request: Request,
    payload: AssessmentRequest,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    return ctx.uploads.assess_video_authenticity(
        payload.upload_id,
        reference_session_id=payload.reference_session_id,
    )
