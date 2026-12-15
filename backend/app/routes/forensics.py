"""Frame Explorer, Original vs Received Forensics, Non-Destructive Cropping, Incidents & Report Export."""

from __future__ import annotations

import base64
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Optional

import cv2
import numpy as np
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse, Response

from app.config import CHECKPOINT_INTERVAL, CROPS_DIR, GENESIS_HASH, PRODUCT_NAME, TEAM_NAME
from app.models.schemas import APIError, CropRequest
from app.security.auth import AuthPrincipal, require_host, require_observer_or_host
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
    _principal: AuthPrincipal = Depends(require_observer_or_host),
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
    headers = {"Cache-Control": "no-store"}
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
    _principal: AuthPrincipal = Depends(require_observer_or_host),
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
        headers={"Cache-Control": "no-store"},
    )


@router.get("/frames/{frame_id}/compare")
async def compare_original_vs_received(
    frame_id: int,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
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

    tamper_tag = int(ctx.db.get_summary().get("active_tamper_count", 0))
    return {
        "frame_id": frame_id,
        "timestamp": active_rec["timestamp"],
        "media_timestamp_ms": active_rec.get("media_timestamp_ms"),
        "checkpoint_id": active_rec.get("checkpoint_id"),
        "previous_hash": active_rec.get("previous_hash"),
        "chain_hash": active_rec.get("chain_hash"),
        "original_previous_hash": orig_rec.get("previous_hash") if orig_rec else None,
        "original_chain_hash": orig_rec.get("chain_hash") if orig_rec else None,
        "source_previous_hash": active_rec.get("source_previous_hash"),
        "source_chain_hash": active_rec.get("source_chain_hash"),
        "expected_sha256": stored_hash,
        "original_sha256": orig_sha,
        "actual_sha256": recv_sha,
        "expected_dhash": orig_dhash,
        "actual_dhash": recv_dhash,
        "dhash_hamming_distance": dist,
        "bytes_identical": bytes_match,
        "hash_verified": stored_match,
        "tampered": not (bytes_match and stored_match),
        "mismatch_reason": mismatch_reason,
        "verification_result": "INTACT" if (bytes_match and stored_match) else "MISMATCH_DETECTED",
        "original_image_url": f"/api/frames/{frame_id}/image?view=original&t={tamper_tag}" if orig_bytes else None,
        "received_image_url": f"/api/frames/{frame_id}/image?view=received&t={tamper_tag}" if recv_bytes else None,
        "thumbnail_url": f"/api/frames/{frame_id}/thumbnail?view=received&t={tamper_tag}",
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
    _principal: AuthPrincipal = Depends(require_host),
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
async def list_frame_crops(
    frame_id: int,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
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
async def get_crop_image(
    crop_id: str,
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
):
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
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    ctx = request.app.state.ctx
    incidents = ctx.db.list_incidents(limit=limit)
    return {
        "total": len(incidents),
        "incidents": incidents,
    }


@router.get("/reports/export")
async def export_verification_report(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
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
        expected_sessions_by_device=ctx.db.get_device_sessions_map(),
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


def _parse_iso_ms(ts: Optional[str]) -> Optional[float]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        return dt.timestamp() * 1000.0
    except Exception:
        return None


@router.get("/replay/sessions")
async def list_replay_sessions(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """List replayable global, uploaded-video, and live-source sessions with stream URLs."""
    ctx = request.app.state.ctx
    summary = ctx.db.get_summary()
    records = ctx.db.get_all_records()
    sources = ctx.db.list_sources()
    videos = ctx.db.list_uploaded_videos()
    refs = ctx.db.list_trusted_references()
    ref_by_upload = {r["upload_id"]: r for r in refs if r.get("upload_id")}

    # Check if upload container is playable by browser or needs codec fallback note
    sessions: list[dict[str, Any]] = [
        {
            "key": "global",
            "kind": "global",
            "label": "Global Sealed Vault (All Frames)",
            "source_id": None,
            "session_id": None,
            "upload_id": None,
            "video_stream_url": None,
            "fps": float(summary.get("fps") or 2.0),
            "duration_sec": None,
            "frame_count": len(records),
            "integrity_status": summary.get("integrity_status", "EMPTY"),
            "tamper_active": bool(summary.get("tamper_active")),
        }
    ]

    for vid in videos:
        uid = vid["upload_id"]
        ref = ref_by_upload.get(uid)
        sess_id = vid.get("session_id") or (ref.get("session_id") if ref else None)
        if not sess_id:
            continue
        matching_count = sum(1 for r in records if r.get("session_id") == sess_id)
        if matching_count == 0 and not ref:
            continue
        sessions.append(
            {
                "key": f"upload:{uid}",
                "kind": "upload",
                "label": f"Video: {vid['filename']}",
                "source_id": f"src_{sess_id}",
                "session_id": sess_id,
                "upload_id": uid,
                "filename": vid["filename"],
                "video_stream_url": f"/api/videos/{uid}/stream",
                "fps": float(vid.get("fps") or (ref.get("extract_fps") if ref else 2.0) or 2.0),
                "duration_sec": float(vid.get("duration_sec") or 0.0),
                "frame_count": matching_count or int(ref.get("total_frames", 0) if ref else 0),
                "integrity_status": summary.get("integrity_status", "INTACT"),
            }
        )

    for src in sources:
        sid = src["source_id"]
        if sid.startswith("src_ref_") and any(s.get("source_id") == sid for s in sessions):
            continue
        sessions.append(
            {
                "key": f"source:{sid}",
                "kind": src.get("source_type", "source"),
                "label": f"{src.get('device_name') or sid} [{sid}]",
                "source_id": sid,
                "session_id": src.get("session_id"),
                "upload_id": None,
                "video_stream_url": None,
                "fps": float(src.get("fps") or 2.0),
                "duration_sec": None,
                "frame_count": int(src.get("total_frames") or 0),
                "integrity_status": src.get("verification_status", "UNVERIFIED"),
            }
        )

    return {
        "total": len(sessions),
        "sessions": sessions,
    }


@router.get("/replay/index")
async def get_replay_index(
    request: Request,
    source_id: Optional[str] = Query(default=None),
    session_id: Optional[str] = Query(default=None),
    upload_id: Optional[str] = Query(default=None),
    limit: int = Query(default=500, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    verify: bool = Query(default=True),
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """Synchronized forensic replay payload uniting video metadata, paged thumbnails/hashes, incidents, and checkpoints."""
    ctx = request.app.state.ctx
    resolved_source_id = source_id.strip() if source_id else None
    resolved_session_id = session_id.strip() if session_id else None
    resolved_upload_id = upload_id.strip() if upload_id else None

    video_meta: Optional[dict[str, Any]] = None
    if resolved_upload_id:
        video_meta = ctx.db.get_uploaded_video(resolved_upload_id)
        if video_meta is None:
            raise APIError(404, "VIDEO_NOT_FOUND", f"Uploaded video '{resolved_upload_id}' not found.")
        if not resolved_session_id:
            resolved_session_id = video_meta.get("session_id")
            if not resolved_session_id:
                for r in ctx.db.list_trusted_references():
                    if r.get("upload_id") == resolved_upload_id:
                        resolved_session_id = r.get("session_id")
                        break
    elif resolved_session_id:
        for v in ctx.db.list_uploaded_videos():
            if v.get("session_id") == resolved_session_id:
                video_meta = v
                resolved_upload_id = v["upload_id"]
                break

    # Notice: when simulation is active with a replay attack, don't filter out injected replay records if source_id matches
    filter_session = None if (resolved_source_id and not resolved_upload_id) else resolved_session_id
    filter_source = resolved_source_id

    total, page_records = ctx.db.get_chain_page(
        limit=limit,
        offset=offset,
        session_id=filter_session,
        source_id=filter_source,
    )

    summary = ctx.db.get_summary()
    tamper_tag = int(summary.get("active_tamper_count", 0))
    all_checkpoints = ctx.db.get_checkpoints()
    all_incidents = ctx.db.list_incidents(limit=300)

    verification_report: Optional[dict[str, Any]] = None
    compromised_fids: set[int] = set()
    violations_by_frame: dict[str, list[dict[str, Any]]] = {}

    if verify and total > 0:
        _tot_all, scope_records = ctx.db.get_chain_page(
            limit=10000,
            offset=0,
            session_id=filter_session,
            source_id=filter_source,
        )
        scope_fids = {int(r["frame_id"]) for r in scope_records}
        scope_cps = (
            [cp for cp in all_checkpoints if int(cp["end_frame_id"]) in scope_fids or cp.get("session_id") == resolved_session_id]
            if (filter_source or filter_session)
            else all_checkpoints
        )
        pub_id = ctx.signer.get_public_identity()

        if filter_source and scope_records and any(r.get("source_chain_hash") for r in scope_records):
            src_info = ctx.db.get_source_info(filter_source)
            verification_report = security_integration.run_source_verification(
                scope_records,
                ctx.db.read_frame_bytes,
                source_id=filter_source,
                genesis_hash=GENESIS_HASH,
                expected_session_id=resolved_session_id or (src_info.get("session_id") if src_info else None),
                checkpoints=scope_cps or None,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
                stream_cut_detected=ctx.db.is_stream_cut_simulated(),
                checkpoint_interval=CHECKPOINT_INTERVAL,
            )
        else:
            verification_report = security_integration.run_verification(
                scope_records,
                ctx.db.read_frame_bytes,
                genesis_hash=GENESIS_HASH,
                checkpoints=scope_cps,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
                expected_session_id=resolved_session_id or (ctx.db.get_active_session_id() if not filter_source else None),
                expected_sessions_by_device=ctx.db.get_device_sessions_map(),
                stream_cut_detected=ctx.db.is_stream_cut_simulated(),
                checkpoint_interval=CHECKPOINT_INTERVAL,
            )

        for v in verification_report.get("violations", []):
            fid = int(v["frame_id"])
            compromised_fids.add(fid)
            violations_by_frame.setdefault(str(fid), []).append(v)

        cp_results = verification_report.get("checkpoint_results") or []
        cp_by_num = {int(c["checkpoint_number"]): c for c in cp_results}
        scoped_checkpoints = [cp_by_num.get(int(c["checkpoint_number"]), c) for c in scope_cps]
    else:
        if filter_source or filter_session:
            page_fids = {int(r["frame_id"]) for r in page_records}
            scoped_checkpoints = [
                cp for cp in all_checkpoints
                if int(cp["end_frame_id"]) in page_fids or cp.get("session_id") == resolved_session_id
            ]
        else:
            scoped_checkpoints = all_checkpoints

    # Filter incidents relevant to this replay target
    if resolved_session_id:
        scoped_incidents = [
            inc for inc in all_incidents
            if inc.get("session_id") == resolved_session_id or (inc.get("frame_id") and int(inc["frame_id"]) in {int(r["frame_id"]) for r in page_records})
        ]
    elif resolved_source_id:
        page_fids = {int(r["frame_id"]) for r in page_records}
        scoped_incidents = [
            inc for inc in all_incidents
            if inc.get("source_id") == resolved_source_id or (inc.get("frame_id") and int(inc["frame_id"]) in page_fids)
        ]
    else:
        scoped_incidents = all_incidents

    for inc in scoped_incidents:
        if inc.get("frame_id") and inc.get("incident_type") not in ("DELAYED_FRAME_RECEIVED",):
            if verification_report and not verification_report.get("is_valid"):
                compromised_fids.add(int(inc["frame_id"]))

    # Compute consistent media_timestamp_ms alignment relative to frame 0
    _tot_first, first_list = (
        (total, page_records[:1])
        if offset == 0
        else ctx.db.get_chain_page(limit=1, offset=0, session_id=filter_session, source_id=filter_source)
    )
    first_rec = first_list[0] if first_list else None
    t0_utc_ms = _parse_iso_ms(first_rec["timestamp"]) if first_rec else 0.0
    first_seq_idx = int(first_rec.get("sequence_index", 0)) if first_rec else 0
    eff_fps = float(video_meta.get("fps") or 2.0) if video_meta else float(summary.get("fps") or 2.0)

    hydrated_frames: list[dict[str, Any]] = []
    for rec in page_records:
        fid = int(rec["frame_id"])
        media_ms = rec.get("media_timestamp_ms")
        if media_ms is None:
            utc_ms = _parse_iso_ms(rec.get("timestamp"))
            if utc_ms is not None and t0_utc_ms is not None and utc_ms > t0_utc_ms:
                media_ms = round(utc_ms - t0_utc_ms, 2)
            else:
                rel_idx = max(0, int(rec.get("sequence_index", 0)) - first_seq_idx)
                media_ms = round((rel_idx / max(eff_fps, 0.5)) * 1000.0, 2)
        is_comp = fid in compromised_fids
        hydrated_frames.append(
            {
                **rec,
                "media_timestamp_ms": float(media_ms),
                "is_compromised": is_comp,
                "verification_state": "tampered" if is_comp else "verified",
                "thumbnail_url": f"/api/frames/{fid}/thumbnail?view=received&t={tamper_tag}",
                "original_image_url": f"/api/frames/{fid}/image?view=original&t={tamper_tag}",
            }
        )

    first_failed_fid = (
        verification_report.get("first_compromised_frame_id")
        if verification_report
        else (min(compromised_fids) if compromised_fids else None)
    )

    return {
        "session": {
            "source_id": resolved_source_id,
            "session_id": resolved_session_id,
            "upload_id": resolved_upload_id,
            "filename": video_meta.get("filename") if video_meta else None,
            "video_stream_url": f"/api/videos/{resolved_upload_id}/stream" if resolved_upload_id else None,
            "fps": eff_fps,
            "duration_sec": float(video_meta.get("duration_sec") or 0.0) if video_meta else None,
            "total_frames": total,
            "tamper_active": bool(summary.get("tamper_active")),
            "active_tamper_count": tamper_tag,
        },
        "pagination": {
            "total": total,
            "limit": limit,
            "offset": offset,
            "has_more": (offset + len(hydrated_frames)) < total,
        },
        "first_failed_frame_id": first_failed_fid,
        "compromised_frame_ids": sorted(compromised_fids),
        "violations_by_frame": violations_by_frame,
        "verification": verification_report,
        "checkpoints": scoped_checkpoints,
        "incidents": scoped_incidents,
        "frames": hydrated_frames,
    }
