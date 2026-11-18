"""Frame Explorer, Original vs Received Forensics, Non-Destructive Cropping, Incidents & Report Export."""

from __future__ import annotations

import base64
import uuid
from pathlib import Path
from typing import Any, Literal

import cv2
import numpy as np
from fastapi import APIRouter, Query, Request
from fastapi.responses import FileResponse, Response

from app.config import CHECKPOINT_INTERVAL, CROPS_DIR, GENESIS_HASH, PRODUCT_NAME, TEAM_NAME
from app.models.schemas import APIError, CropRequest
from app.services import security_integration
from app.services.hashing import (
    compute_dhash,
    compute_frame_hash,
    dhash_hamming_distance,
    utc_now_iso,
)

router = APIRouter(prefix="/api", tags=["forensics"])


@router.get("/frames/{frame_id}/image")
async def get_frame_image(
    frame_id: int,
    request: Request,
    view: Literal["original", "received"] = Query(default="received"),
    download: bool = Query(default=False),
) -> Response:
    """Serve original vault JPEG or received (active/simulated) JPEG without re-encoding."""
    ctx = request.app.state.ctx
    raw = (
        ctx.db.read_production_frame_bytes(frame_id)
        if view == "original"
        else ctx.db.read_frame_bytes(frame_id)
    )
    if raw is None:
        raise APIError(
            404,
            "FRAME_NOT_FOUND",
            f"Frame image bytes not found for frame #{frame_id} (view={view}).",
        )
    headers = {}
    if download:
        headers["Content-Disposition"] = (
            f'attachment; filename="frameseal_{view}_frame_{frame_id:06d}.jpg"'
        )
    return Response(content=raw, media_type="image/jpeg", headers=headers)


@router.get("/frames/{frame_id}/thumbnail")
async def get_frame_thumbnail(
    frame_id: int,
    request: Request,
    view: Literal["original", "received"] = Query(default="received"),
) -> Response:
    """Serve lightweight JPEG thumbnail for fast gallery rendering (never used for verification)."""
    ctx = request.app.state.ctx
    raw = ctx.db.read_frame_thumbnail(frame_id, view=view)
    if raw is None:
        raise APIError(
            404,
            "FRAME_NOT_FOUND",
            f"Thumbnail not found for frame #{frame_id} (view={view}).",
        )
    return Response(
        content=raw,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/frames/{frame_id}/compare")
async def compare_original_vs_received(frame_id: int, request: Request) -> dict[str, Any]:
    """Side-by-side cryptographic & visual forensic comparison between original vault frame and received frame."""
    ctx = request.app.state.ctx
    orig_rec = ctx.db.get_production_record(frame_id)
    recv_rec = ctx.db.get_active_record(frame_id)
    orig_bytes = ctx.db.read_production_frame_bytes(frame_id)
    recv_bytes = ctx.db.read_frame_bytes(frame_id)

    if orig_rec is None and recv_rec is None:
        raise APIError(404, "FRAME_NOT_FOUND", f"Frame #{frame_id} not found.")

    orig_sha = compute_frame_hash(orig_bytes) if orig_bytes else None
    recv_sha = compute_frame_hash(recv_bytes) if recv_bytes else None
    orig_dhash = compute_dhash(orig_bytes) if orig_bytes else None
    recv_dhash = compute_dhash(recv_bytes) if recv_bytes else None
    dist = dhash_hamming_distance(orig_dhash, recv_dhash)

    bytes_match = orig_sha is not None and recv_sha is not None and orig_sha == recv_sha
    active_rec = recv_rec or orig_rec
    stored_hash = active_rec["frame_hash"]
    stored_match = recv_sha is not None and recv_sha == stored_hash

    mismatch_reason = None
    if recv_bytes is None:
        mismatch_reason = "Missing frame data — received frame bytes are absent."
    elif orig_bytes is None:
        mismatch_reason = "Inserted frame — frame does not exist in the trusted original vault."
    elif not stored_match:
        mismatch_reason = "Frame hash mismatch — recomputed SHA-256 does not match the stored original hash."
    elif not bytes_match:
        mismatch_reason = "Frame bytes differ from the immutable original vault copy."

    return {
        "frame_id": frame_id,
        "timestamp": active_rec["timestamp"],
        "checkpoint_id": active_rec.get("checkpoint_id"),
        "previous_hash": active_rec.get("previous_hash"),
        "chain_hash": active_rec.get("chain_hash"),
        "expected_sha256": stored_hash,
        "original_sha256": orig_sha,
        "actual_sha256": recv_sha,
        "expected_dhash": orig_dhash,
        "actual_dhash": recv_dhash,
        "dhash_hamming_distance": dist,
        "bytes_identical": bytes_match,
        "hash_verified": stored_match,
        "mismatch_reason": mismatch_reason,
        "verification_result": "INTACT" if (bytes_match and stored_match) else "MISMATCH_DETECTED",
        "original_image_base64": base64.b64encode(orig_bytes).decode("ascii") if orig_bytes else None,
        "received_image_base64": base64.b64encode(recv_bytes).decode("ascii") if recv_bytes else None,
        "original_record": orig_rec,
        "received_record": recv_rec,
        "crops": ctx.db.list_crops_for_frame(frame_id),
    }


@router.post("/frames/{frame_id}/crop")
async def create_derived_crop(
    frame_id: int,
    payload: CropRequest,
    request: Request,
) -> dict[str, Any]:
    """Create a clearly labelled derived cropped JPEG copy WITHOUT ever altering the original frame."""
    ctx = request.app.state.ctx
    orig_bytes = ctx.db.read_production_frame_bytes(frame_id)
    if orig_bytes is None:
        raise APIError(404, "FRAME_NOT_FOUND", f"Original frame #{frame_id} not found in vault.")

    arr = np.frombuffer(orig_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise APIError(400, "INVALID_FRAME_IMAGE", "Unable to decode original JPEG frame.")

    h, w = img.shape[:2]
    if payload.normalized:
        x1 = max(0, min(w - 1, int(round(payload.x * w))))
        y1 = max(0, min(h - 1, int(round(payload.y * h))))
        cw = max(1, int(round(payload.width * w)))
        ch = max(1, int(round(payload.height * h)))
    else:
        x1 = max(0, min(w - 1, int(round(payload.x))))
        y1 = max(0, min(h - 1, int(round(payload.y))))
        cw = max(1, int(round(payload.width)))
        ch = max(1, int(round(payload.height)))

    x2 = min(w, x1 + cw)
    y2 = min(h, y1 + ch)
    if x2 <= x1 or y2 <= y1:
        raise APIError(400, "INVALID_CROP_REGION", "Crop region has zero width or height.")

    cropped = img[y1:y2, x1:x2]
    ok, enc = cv2.imencode(".jpg", cropped, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not ok or enc is None:
        raise APIError(500, "CROP_ENCODE_FAILED", "Failed to encode derived cropped image.")

    crop_bytes = enc.tobytes()
    crop_id = f"crop_{frame_id:05d}_{uuid.uuid4().hex[:8]}"
    CROPS_DIR.mkdir(parents=True, exist_ok=True)
    crop_path = CROPS_DIR / f"{crop_id}.jpg"
    crop_path.write_bytes(crop_bytes)

    label = payload.label or f"DERIVED COPY (NON-ORIGINAL) — Frame #{frame_id} [{x1},{y1} {x2-x1}x{y2-y1}]"
    crop_record = {
        "crop_id": crop_id,
        "frame_id": frame_id,
        "created_at": utc_now_iso(),
        "file_path": str(crop_path),
        "x": x1,
        "y": y1,
        "width": x2 - x1,
        "height": y2 - y1,
        "crop_hash": compute_frame_hash(crop_bytes),
        "label": label,
    }
    ctx.db.save_derived_crop(crop_record)
    return {
        **crop_record,
        "is_derived_copy": True,
        "original_preserved": True,
        "image_url": f"/api/crops/{crop_id}/image",
        "image_base64": base64.b64encode(crop_bytes).decode("ascii"),
    }


@router.get("/frames/{frame_id}/crops")
async def list_frame_crops(frame_id: int, request: Request) -> dict[str, Any]:
    ctx = request.app.state.ctx
    crops = ctx.db.list_crops_for_frame(frame_id)
    return {
        "frame_id": frame_id,
        "crops": [
            {**c, "is_derived_copy": True, "image_url": f"/api/crops/{c['crop_id']}/image"}
            for c in crops
        ],
    }


@router.get("/crops/{crop_id}/image")
async def get_crop_image(crop_id: str, request: Request):
    ctx = request.app.state.ctx
    crop = ctx.db.get_crop(crop_id)
    if crop is None:
        raise APIError(404, "CROP_NOT_FOUND", f"Derived crop '{crop_id}' not found.")
    path = Path(crop["file_path"])
    if not path.is_file():
        raise APIError(404, "CROP_FILE_MISSING", "Derived crop image file missing on disk.")
    return FileResponse(
        path,
        media_type="image/jpeg",
        filename=f"frameseal_derived_{crop_id}.jpg",
    )


@router.get("/incidents")
async def list_incidents(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    incidents = ctx.db.list_incidents(limit=limit)
    return {
        "total": len(incidents),
        "incidents": incidents,
    }


@router.get("/reports/export")
async def export_verification_report(request: Request) -> dict[str, Any]:
    """Generate a complete forensic verification report with evidence, checkpoints, incidents, and limitations."""
    ctx = request.app.state.ctx
    records = ctx.db.get_all_records()
    checkpoints = ctx.db.get_checkpoints()
    pub_id = ctx.signer.get_public_identity()

    verification = security_integration.run_verification(
        records,
        ctx.db.read_frame_bytes,
        genesis_hash=GENESIS_HASH,
        checkpoints=checkpoints,
        public_key_pem=pub_id["public_key_pem"],
        public_key_fingerprint=pub_id["public_key_fingerprint"],
        expected_session_id=ctx.db.get_active_session_id() if records else None,
        stream_cut_detected=ctx.db.is_stream_cut_simulated(),
        checkpoint_interval=CHECKPOINT_INTERVAL,
    )
    return {
        "product": PRODUCT_NAME,
        "team": TEAM_NAME,
        "exported_at": utc_now_iso(),
        "stream_status": ctx.capture.get_status_dict(),
        "producer_public_identity": pub_id,
        "verification_report": verification,
        "signed_checkpoints": verification.get("checkpoint_results", checkpoints),
        "incidents": ctx.db.list_incidents(limit=200),
        "scope_and_limitations": [
            "Cryptographic integrity proves frames were not altered after FrameSeal sealing relative to the trusted producer public key.",
            "Original vault frames are never overwritten by tamper simulations or derived crops.",
            "FrameSeal does not perform AI deepfake classification.",
            "External HSM key storage and external RFC-3161/blockchain timestamp anchoring are future scope items.",
        ],
    }
