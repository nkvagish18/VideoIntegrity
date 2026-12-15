"""Tamper simulation & reset routes supporting all 7 FrameSeal Attack Scenarios + legacy aliases.

All tamper simulations execute strictly against isolated simulation tables
(`sim_chain_records`, `sim_frame_blobs`, `sim_signed_checkpoints`).
Original production frame bytes, chain records, and checkpoints are NEVER overwritten.
"""

from __future__ import annotations

import copy
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Request

from app.config import CHECKPOINT_INTERVAL, GENESIS_HASH
from app.models.schemas import (
    APIError,
    AttackTimelineStep,
    IntegrityStatus,
    TamperResetRequest,
    TamperResetResponse,
    TamperSimulateRequest,
    TamperSimulateResponse,
    TamperType,
    VerificationReport,
)
from app.routes.verify import build_tamper_alert_payload, persist_incidents_from_report
from app.security.auth import AuthPrincipal, require_host
from app.services import security_integration
from app.services.hashing import compute_frame_hash, utc_now_iso

router = APIRouter(prefix="/api/tamper", tags=["tamper"])


def _resolve_scope(
    ctx: Any, payload: TamperSimulateRequest
) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """Resolve optional source_id / session_id / upload_id scope targets cleanly."""
    scoped_source_id = payload.source_id.strip() if payload.source_id else None
    scoped_session_id = payload.session_id.strip() if payload.session_id else None
    scoped_upload_id = payload.upload_id.strip() if payload.upload_id else None

    if scoped_upload_id and not scoped_session_id:
        video = ctx.db.get_uploaded_video(scoped_upload_id)
        if video is None:
            raise APIError(
                status_code=404,
                code="VIDEO_NOT_FOUND",
                message=f"Uploaded video '{scoped_upload_id}' not found.",
            )
        scoped_session_id = video.get("session_id")
        if not scoped_session_id:
            for ref in ctx.db.list_trusted_references():
                if ref.get("upload_id") == scoped_upload_id:
                    scoped_session_id = ref.get("session_id")
                    break
        if not scoped_session_id:
            raise APIError(
                status_code=409,
                code="INSUFFICIENT_FRAMES",
                message=(
                    f"Uploaded video '{video['filename']}' does not have a sealed baseline session yet. "
                    "Run 'Create a new FrameSeal integrity baseline' first before simulating attacks."
                ),
            )
    if scoped_session_id and not scoped_source_id:
        # Match source_id if uploaded video created a dedicated source chain
        candidate_src = f"src_{scoped_session_id}"
        if ctx.db.get_source_info(candidate_src):
            scoped_source_id = candidate_src

    return scoped_source_id, scoped_session_id, scoped_upload_id


def _filter_records_by_scope(
    records: list[dict[str, Any]],
    *,
    source_id: Optional[str],
    session_id: Optional[str],
    include_replayed: bool = False,
) -> list[dict[str, Any]]:
    if not source_id and not session_id:
        return list(records)
    out: list[dict[str, Any]] = []
    for rec in records:
        rec_sess = str(rec.get("session_id") or "")
        if source_id:
            if str(rec.get("source_id") or rec.get("device_id") or "") != source_id:
                continue
            if session_id and rec_sess != session_id and not (include_replayed and rec_sess == "replayed_old_session_20250101"):
                continue
        elif session_id:
            if rec_sess != session_id and not (include_replayed and rec_sess == "replayed_old_session_20250101"):
                continue
        out.append(rec)
    return out


def _filter_checkpoints_by_scope(
    checkpoints: list[dict[str, Any]],
    scoped_records: list[dict[str, Any]],
    *,
    source_id: Optional[str],
    session_id: Optional[str],
) -> list[dict[str, Any]]:
    if not source_id and not session_id:
        return list(checkpoints)
    scoped_fids = {int(r["frame_id"]) for r in scoped_records}
    scoped_sessions = {str(r.get("session_id") or "") for r in scoped_records}
    if session_id:
        scoped_sessions.add(session_id)
    matched: list[dict[str, Any]] = []
    for cp in checkpoints:
        cp_end = int(cp["end_frame_id"])
        cp_sess = str(cp.get("session_id") or "")
        # Require checkpoint end_frame_id to exist within this scope (so multi-camera interleaved checkpoints aren't misattributed)
        if cp_end in scoped_fids or (cp_sess and cp_sess in scoped_sessions and any(int(r["frame_id"]) == cp_end for r in scoped_records)):
            matched.append(cp)
    return matched


def _merge_scoped_records(
    all_sim_records: list[dict[str, Any]],
    mutated_scoped: list[dict[str, Any]],
    *,
    source_id: Optional[str],
    session_id: Optional[str],
) -> list[dict[str, Any]]:
    if not source_id and not session_id:
        return mutated_scoped

    def _in_scope(rec: dict[str, Any]) -> bool:
        if source_id and str(rec.get("source_id") or rec.get("device_id") or "") != source_id:
            return False
        if session_id and str(rec.get("session_id") or "") != session_id:
            return False
        return True

    merged: list[dict[str, Any]] = []
    inserted_scoped = False
    for rec in all_sim_records:
        if _in_scope(rec):
            if not inserted_scoped:
                merged.extend(copy.deepcopy(mutated_scoped))
                inserted_scoped = True
        else:
            merged.append(copy.deepcopy(rec))
    if not inserted_scoped:
        merged.extend(copy.deepcopy(mutated_scoped))
    for idx, rec in enumerate(merged):
        rec["sequence_index"] = idx
    return merged


def _build_forensic_diff(
    ctx: Any,
    *,
    tamper_meta: dict[str, Any],
    report: VerificationReport,
    tamper_type: TamperType,
    scoped_source_id: Optional[str],
    scoped_session_id: Optional[str],
) -> dict[str, Any]:
    tamper_id = str(tamper_meta["tamper_id"])
    target_fid = int(tamper_meta["target_frame_id"])
    first_affected = report.first_compromised_frame_id or target_fid

    orig_rec = ctx.db.get_production_record(first_affected) or ctx.db.get_production_record(target_fid)
    sim_rec = ctx.db.get_active_record(first_affected) or ctx.db.get_active_record(target_fid)
    if tamper_type in (TamperType.DELETE_FRAMES, TamperType.DELETE_RECORD):
        sim_target_rec = ctx.db.get_active_record(target_fid)
        if sim_target_rec is None:
            sim_rec = None
            first_affected = target_fid if report.first_compromised_frame_id is None else report.first_compromised_frame_id

    orig_preview_fid = int(orig_rec["frame_id"]) if orig_rec else target_fid
    sim_preview_fid = int(sim_rec["frame_id"]) if sim_rec else target_fid

    orig_bytes = ctx.db.read_production_frame_bytes(orig_preview_fid) if orig_rec else None
    sim_bytes = ctx.db.read_frame_bytes(sim_preview_fid) if sim_rec else None

    orig_sha = compute_frame_hash(orig_bytes) if orig_bytes else (orig_rec.get("frame_hash") if orig_rec else None)
    recomp_sha = compute_frame_hash(sim_bytes) if sim_bytes else None

    use_source_links = bool(scoped_source_id and orig_rec and orig_rec.get("source_chain_hash"))
    orig_prev = (orig_rec.get("source_previous_hash") if use_source_links else orig_rec.get("previous_hash")) if orig_rec else None
    orig_chain = (orig_rec.get("source_chain_hash") if use_source_links else orig_rec.get("chain_hash")) if orig_rec else None
    sim_prev = (sim_rec.get("source_previous_hash") if use_source_links else sim_rec.get("previous_hash")) if sim_rec else None
    sim_chain = (sim_rec.get("source_chain_hash") if use_source_links else sim_rec.get("chain_hash")) if sim_rec else None

    if not report.is_valid and report.violations:
        primary_v = report.violations[0]
        failure_explanation = f"{primary_v.violation_type}: {primary_v.message}"
    elif not report.is_valid:
        failure_explanation = "Cryptographic verification failed on the isolated simulation copy."
    else:
        failure_explanation = (
            "No violation was detected by backend verification on this isolated target "
            "(e.g. deleting an uncheckpointed trailing frame leaves no subsequent link to contradict it)."
        )

    return {
        "target_frame_id": target_fid,
        "first_affected_frame_id": report.first_compromised_frame_id,
        "source_id": scoped_source_id,
        "session_id": scoped_session_id,
        "original_sha256": orig_sha,
        "recomputed_sha256": recomp_sha,
        "original_previous_hash": orig_prev,
        "original_chain_hash": orig_chain,
        "simulated_previous_hash": sim_prev,
        "simulated_chain_hash": sim_chain,
        "hashes_match": (orig_sha is not None and recomp_sha is not None and orig_sha == recomp_sha),
        "chain_links_match": (orig_chain is not None and sim_chain is not None and orig_chain == sim_chain),
        "original_missing": orig_rec is None or orig_bytes is None,
        "simulated_missing": sim_rec is None or sim_bytes is None,
        "original_image_url": (
            f"/api/frames/{orig_preview_fid}/image?view=original&t={tamper_id}"
            if (orig_rec is not None and orig_bytes is not None)
            else None
        ),
        "simulated_image_url": (
            f"/api/frames/{sim_preview_fid}/image?view=received&t={tamper_id}"
            if (sim_rec is not None and sim_bytes is not None)
            else None
        ),
        "original_checkpoint": tamper_meta.get("original_checkpoint"),
        "altered_checkpoint": tamper_meta.get("altered_checkpoint"),
        "failure_explanation": failure_explanation,
    }


@router.post("/simulate", response_model=TamperSimulateResponse)
async def simulate_tamper_endpoint(
    request: Request,
    payload: TamperSimulateRequest,
    _principal: AuthPrincipal = Depends(require_host),
) -> TamperSimulateResponse:
    try:
        tamper_type = TamperType(payload.tamper_type)
    except ValueError as exc:
        raise APIError(
            status_code=400,
            code="INVALID_TAMPER_TYPE",
            message=f"Unsupported tamper_type '{payload.tamper_type}'.",
            details={"allowed_tamper_types": [t.value for t in TamperType]},
        ) from exc

    ctx = request.app.state.ctx
    scoped_source_id, scoped_session_id, scoped_upload_id = _resolve_scope(ctx, payload)

    if payload.fresh_snapshot:
        ctx.db.reset_simulation()

    active_records = ctx.db.get_all_records()
    scoped_active = _filter_records_by_scope(
        active_records, source_id=scoped_source_id, session_id=scoped_session_id
    )

    if len(scoped_active) == 0:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message="No sealed frames exist in the selected source/session. Capture frames or create an upload baseline first.",
            details={"source_id": scoped_source_id, "session_id": scoped_session_id},
        )
    if tamper_type in (TamperType.REORDER_RECORDS, TamperType.SWAP_FRAMES) and len(scoped_active) < 2:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message="Reordering/swapping frames requires at least 2 sealed frames in the selected source.",
            details={"total_records": len(scoped_active)},
        )

    active_checkpoints = ctx.db.get_checkpoints()
    relevant_checkpoints = _filter_checkpoints_by_scope(
        active_checkpoints,
        scoped_active,
        source_id=scoped_source_id,
        session_id=scoped_session_id,
    )
    if (
        tamper_type in (TamperType.SMART_CHAIN_FORGERY, TamperType.CHECKPOINT_ALTERATION)
        and len(relevant_checkpoints) == 0
    ):
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message=(
                f"'{tamper_type.value}' requires at least 1 Ed25519 signed checkpoint "
                f"covering the selected source (capture or extract at least {CHECKPOINT_INTERVAL} frames)."
            ),
            details={"required_frames": CHECKPOINT_INTERVAL, "total_records": len(scoped_active)},
        )

    snapshot_available = ctx.db.ensure_simulation_copy()
    sim_all_records = ctx.db.get_simulation_records()
    sim_all_checkpoints = ctx.db.get_simulation_checkpoints()
    sim_scoped = _filter_records_by_scope(
        sim_all_records, source_id=scoped_source_id, session_id=scoped_session_id
    )
    sim_cps_scoped = _filter_checkpoints_by_scope(
        sim_all_checkpoints,
        sim_scoped,
        source_id=scoped_source_id,
        session_id=scoped_session_id,
    )

    try:
        mutated_scoped, tamper_meta = security_integration.run_tamper_simulation(
            sim_scoped,
            ctx.db.read_sim_frame_bytes,
            ctx.db.write_sim_frame_bytes,
            tamper_type=tamper_type.value,
            target_frame_id=payload.target_frame_id,
            swap_with_frame_id=payload.swap_with_frame_id,
            details=payload.details,
            checkpoints=sim_cps_scoped,
        )
    except KeyError as exc:
        raise APIError(
            status_code=404,
            code="FRAME_NOT_FOUND",
            message=str(exc.args[0]) if exc.args else "Requested frame_id not found.",
            details={
                "target_frame_id": payload.target_frame_id,
                "swap_with_frame_id": payload.swap_with_frame_id,
            },
        ) from exc
    except ValueError as exc:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message=str(exc),
        ) from exc

    if "mutated_checkpoints" in tamper_meta:
        mutated_cps = tamper_meta["mutated_checkpoints"]
        cp_by_num = {int(c["checkpoint_number"]): c for c in mutated_cps}
        merged_cps = [cp_by_num.get(int(c["checkpoint_number"]), c) for c in sim_all_checkpoints]
        ctx.db.replace_sim_checkpoints(merged_cps)
        # Ensure sim_chain_records remains marked active even when only checkpoint data changed
        if not scoped_source_id and not scoped_session_id:
            pass
    else:
        merged_records = _merge_scoped_records(
            sim_all_records,
            mutated_scoped,
            source_id=scoped_source_id,
            session_id=scoped_session_id,
        )
        ctx.db.replace_sim_records(
            merged_records, stream_cut=bool(tamper_meta.get("stream_cut", False))
        )

    latest_all_records = ctx.db.get_all_records()
    latest_all_cps = ctx.db.get_checkpoints()
    pub_id = ctx.signer.get_public_identity()

    if scoped_source_id or scoped_session_id:
        latest_scoped = _filter_records_by_scope(
            latest_all_records,
            source_id=scoped_source_id,
            session_id=scoped_session_id,
            include_replayed=True,
        )
        # Keep newly injected/replayed frames inside the same scope if their source_id matched
        latest_cps = _filter_checkpoints_by_scope(
            latest_all_cps,
            latest_scoped,
            source_id=scoped_source_id,
            session_id=scoped_session_id,
        )
        prod_scoped = _filter_records_by_scope(
            ctx.db.get_production_records(), source_id=scoped_source_id, session_id=scoped_session_id
        )
        src_info = ctx.db.get_source_info(scoped_source_id) if scoped_source_id else None
        expected_sess = (
            scoped_session_id
            or (src_info.get("session_id") if src_info else None)
            or (str(prod_scoped[0].get("session_id")) if prod_scoped else None)
        )
        if latest_scoped and any(r.get("source_chain_hash") for r in latest_scoped):
            report_dict = security_integration.run_source_verification(
                latest_scoped,
                ctx.db.read_frame_bytes,
                source_id=scoped_source_id or f"src_{expected_sess}",
                genesis_hash=GENESIS_HASH,
                expected_session_id=expected_sess,
                checkpoints=latest_cps or None,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
                stream_cut_detected=ctx.db.is_stream_cut_simulated(),
                checkpoint_interval=CHECKPOINT_INTERVAL,
            )
        else:
            report_dict = security_integration.run_verification(
                latest_scoped,
                ctx.db.read_frame_bytes,
                genesis_hash=GENESIS_HASH,
                checkpoints=latest_cps,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
                expected_session_id=expected_sess,
                stream_cut_detected=ctx.db.is_stream_cut_simulated(),
                checkpoint_interval=CHECKPOINT_INTERVAL,
            )
    else:
        report_dict = security_integration.run_verification(
            latest_all_records,
            ctx.db.read_frame_bytes,
            genesis_hash=GENESIS_HASH,
            checkpoints=latest_all_cps,
            public_key_pem=pub_id["public_key_pem"],
            public_key_fingerprint=pub_id["public_key_fingerprint"],
            expected_session_id=ctx.db.get_active_session_id(),
            expected_sessions_by_device=ctx.db.get_device_sessions_map(),
            stream_cut_detected=ctx.db.is_stream_cut_simulated(),
            checkpoint_interval=CHECKPOINT_INTERVAL,
        )

    report = VerificationReport(**report_dict)
    if scoped_source_id:
        ctx.db.update_source_verification_result(scoped_source_id, report_dict)
    ctx.db.update_integrity_state(
        integrity_status=report.status.value,
        valid_records=report.valid_records,
        compromised_records=report.compromised_records,
    )

    created_incidents = persist_incidents_from_report(ctx, report, attack_label=tamper_type.value)
    report_data = report.model_dump(mode="json")

    if not report.is_valid:
        alert_data = build_tamper_alert_payload(
            report_data,
            tamper_type=tamper_type.value,
            alert_counter=ctx.next_alert_seq(),
        )
        await ctx.ws.broadcast("tamper_alert", alert_data)

    await ctx.ws.broadcast("verification_result", report_data)
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())

    if not report.is_valid:
        for inc in created_incidents:
            await ctx.ws.broadcast("incident_created", inc)

    if tamper_meta.get("stream_cut"):
        await ctx.ws.broadcast(
            "stream_interrupted",
            {
                "source_id": scoped_source_id or "src_laptop_webcam",
                "device_id": "dev_laptop_webcam",
                "session_id": scoped_session_id or ctx.db.get_active_session_id(),
                "reason": str(tamper_meta.get("message") or "Unexpected stream interruption simulated"),
                "last_frame_id": tamper_meta.get("target_frame_id"),
                "interrupted_at": str(tamper_meta.get("applied_at") or utc_now_iso()),
                "incident_id": created_incidents[0]["incident_id"] if created_incidents else None,
            },
        )
        await ctx.ws.broadcast("stream_status", ctx.capture.get_status_dict())

    forensic_diff = _build_forensic_diff(
        ctx,
        tamper_meta=tamper_meta,
        report=report,
        tamper_type=tamper_type,
        scoped_source_id=scoped_source_id,
        scoped_session_id=scoped_session_id,
    )

    detection_step = (
        AttackTimelineStep(
            step_id="mismatch_detected",
            title="Tampering Detected",
            description=(
                f"{report.violations[0].violation_type} on frame #{report.first_compromised_frame_id}: "
                f"{report.violations[0].message}"
                if report.violations
                else "Chain or checkpoint integrity compromised."
            ),
            status="error",
            timestamp=report.verified_at,
            details={"first_compromised_frame_id": report.first_compromised_frame_id},
        )
        if not report.is_valid
        else AttackTimelineStep(
            step_id="mismatch_detected",
            title="No Violation Detected",
            description=forensic_diff["failure_explanation"],
            status="completed",
            timestamp=report.verified_at,
        )
    )

    incident_step = (
        AttackTimelineStep(
            step_id="incident_generated",
            title="Forensic Incident Logged",
            description=(
                f"Logged {len(created_incidents)} critical forensic incident(s) and broadcasted to command centre."
            ),
            status="warning",
            timestamp=utc_now_iso(),
            details={"incident_ids": [inc["incident_id"] for inc in created_incidents]},
        )
        if created_incidents
        else AttackTimelineStep(
            step_id="incident_generated",
            title="No Incident Created",
            description="Backend verification passed, so no tampering incident was logged.",
            status="completed",
            timestamp=utc_now_iso(),
        )
    )

    timeline: list[AttackTimelineStep] = [
        AttackTimelineStep(
            step_id="attack_initiated",
            title="Attack Initiated",
            description=f"Simulation '{tamper_type.value}' targeted at frame #{tamper_meta['target_frame_id']}.",
            status="completed",
            timestamp=str(tamper_meta["applied_at"]),
        ),
        AttackTimelineStep(
            step_id="isolated_copy",
            title="Isolated Copy Created",
            description=(
                f"Cloned {len(sim_scoped)} target frame record(s) & {len(sim_cps_scoped)} checkpoint(s) "
                "into isolated simulation tables (`sim_*`); original vault untouched."
            ),
            status="completed",
            timestamp=str(tamper_meta["applied_at"]),
        ),
        AttackTimelineStep(
            step_id="modification_applied",
            title="Alteration Applied",
            description=str(tamper_meta["message"]),
            status="completed",
            timestamp=str(tamper_meta["applied_at"]),
            details={"affected_frame_ids": [int(fid) for fid in tamper_meta["affected_frame_ids"]]},
        ),
        AttackTimelineStep(
            step_id="verification_started",
            title="Verification Engine Executed",
            description="Evaluated SHA-256 frame bytes, chain links, session bindings, and Ed25519 checkpoints.",
            status="completed",
            timestamp=report.verified_at,
        ),
        detection_step,
        incident_step,
    ]

    return TamperSimulateResponse(
        tamper_id=str(tamper_meta["tamper_id"]),
        tamper_type=tamper_type,
        target_frame_id=int(tamper_meta["target_frame_id"]),
        affected_frame_ids=[int(fid) for fid in tamper_meta["affected_frame_ids"]],
        applied_at=str(tamper_meta["applied_at"]),
        snapshot_available=snapshot_available,
        message=str(tamper_meta["message"]),
        source_id=scoped_source_id,
        session_id=scoped_session_id,
        upload_id=scoped_upload_id,
        incident_ids=[inc["incident_id"] for inc in created_incidents],
        forensic_diff=forensic_diff,
        verification=report,
        execution_timeline=timeline,
    )


@router.post("/reset", response_model=TamperResetResponse)
async def reset_tamper_endpoint(
    request: Request,
    payload: TamperResetRequest = Body(default_factory=TamperResetRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> TamperResetResponse:
    ctx = request.app.state.ctx
    reset_at = utc_now_iso()
    pub_id = ctx.signer.get_public_identity()

    if payload.clear_all:
        ctx.db.clear_all()
        report: VerificationReport | None = None
        if security_integration.is_verification_available():
            report_dict = security_integration.run_verification(
                [],
                ctx.db.read_frame_bytes,
                genesis_hash=GENESIS_HASH,
                public_key_pem=pub_id["public_key_pem"],
                public_key_fingerprint=pub_id["public_key_fingerprint"],
            )
            report = VerificationReport(**report_dict)
            await ctx.ws.broadcast("verification_result", report.model_dump(mode="json"))

        await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
        await ctx.ws.broadcast("stream_status", ctx.capture.get_status_dict())

        return TamperResetResponse(
            reset_mode="clear_all",
            restored_records=0,
            reset_at=reset_at,
            integrity_status=IntegrityStatus.EMPTY,
            message="Cleared all stored frames, hash-chain records, checkpoints, and incidents.",
            verification=report,
        )

    reset_mode, restored_records = ctx.db.reset_simulation()
    report = None
    if security_integration.is_verification_available():
        records = ctx.db.get_all_records()
        checkpoints = ctx.db.get_checkpoints()
        report_dict = security_integration.run_verification(
            records,
            ctx.db.read_frame_bytes,
            genesis_hash=GENESIS_HASH,
            checkpoints=checkpoints,
            public_key_pem=pub_id["public_key_pem"],
            public_key_fingerprint=pub_id["public_key_fingerprint"],
            expected_session_id=ctx.db.get_active_session_id() if records else None,
            expected_sessions_by_device=ctx.db.get_device_sessions_map(),
            stream_cut_detected=False,
            checkpoint_interval=CHECKPOINT_INTERVAL,
        )
        report = VerificationReport(**report_dict)
        ctx.db.update_integrity_state(
            integrity_status=report.status.value,
            valid_records=report.valid_records,
            compromised_records=report.compromised_records,
        )
        # Re-sync per-source statuses cleanly back to production health
        for src in ctx.db.list_sources():
            src_id = src["source_id"]
            _t, s_recs = ctx.db.get_source_records(src_id, limit=5000, offset=0)
            s_report = security_integration.run_source_verification(
                s_recs,
                ctx.db.read_frame_bytes,
                source_id=src_id,
                genesis_hash=GENESIS_HASH,
                expected_session_id=src.get("session_id"),
                public_key_fingerprint=pub_id["public_key_fingerprint"],
            )
            ctx.db.update_source_verification_result(src_id, s_report)
        await ctx.ws.broadcast("verification_result", report.model_dump(mode="json"))

    summary = ctx.db.get_summary()
    integrity_status = IntegrityStatus(summary["integrity_status"])
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
    await ctx.ws.broadcast("stream_status", ctx.capture.get_status_dict())

    msg = (
        "Discarded isolated tamper simulation copy; original chain & checkpoints verified intact."
        if reset_mode == "restore_snapshot"
        else "No active tamper simulation to reset; original chain retained."
    )
    return TamperResetResponse(
        reset_mode=reset_mode,
        restored_records=restored_records,
        reset_at=reset_at,
        integrity_status=integrity_status,
        message=msg,
        verification=report,
    )
