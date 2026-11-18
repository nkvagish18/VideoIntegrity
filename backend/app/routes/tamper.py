"""Tamper simulation & reset routes supporting all 7 FrameSeal Attack Scenarios + legacy aliases.

All tamper simulations execute strictly against isolated simulation tables
(`sim_chain_records`, `sim_frame_blobs`, `sim_signed_checkpoints`).
Original production frame bytes and chain records are NEVER overwritten.
"""

from __future__ import annotations

from fastapi import APIRouter, Body, Request

from app.config import CHECKPOINT_INTERVAL, GENESIS_HASH
from app.models.schemas import (
    APIError,
    IntegrityStatus,
    TamperResetRequest,
    TamperResetResponse,
    TamperSimulateRequest,
    TamperSimulateResponse,
    TamperType,
    VerificationReport,
)
from app.routes.verify import build_tamper_alert_payload, persist_incidents_from_report
from app.services import security_integration
from app.services.hashing import utc_now_iso

router = APIRouter(prefix="/api/tamper", tags=["tamper"])


@router.post("/simulate", response_model=TamperSimulateResponse)
async def simulate_tamper_endpoint(
    request: Request,
    payload: TamperSimulateRequest,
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
    active_records = ctx.db.get_all_records()

    if len(active_records) == 0:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message="Cannot simulate tamper on an empty chain. Start monitoring or extract video frames first.",
        )
    if tamper_type in (TamperType.REORDER_RECORDS, TamperType.SWAP_FRAMES) and len(active_records) < 2:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message="Swapping frames requires at least 2 stored frames.",
            details={"total_records": len(active_records)},
        )

    if tamper_type == TamperType.SMART_CHAIN_FORGERY and len(ctx.db.get_checkpoints()) == 0:
        raise APIError(
            status_code=409,
            code="INSUFFICIENT_FRAMES",
            message=(
                f"Smart Chain Forgery demonstration requires at least 1 Ed25519 signed checkpoint "
                f"(capture or extract at least {CHECKPOINT_INTERVAL} frames)."
            ),
            details={"required_frames": CHECKPOINT_INTERVAL, "total_records": len(active_records)},
        )

    snapshot_available = ctx.db.ensure_simulation_copy()
    sim_records = ctx.db.get_simulation_records()

    try:
        mutated_records, tamper_meta = security_integration.run_tamper_simulation(
            sim_records,
            ctx.db.read_sim_frame_bytes,
            ctx.db.write_sim_frame_bytes,
            tamper_type=tamper_type.value,
            target_frame_id=payload.target_frame_id,
            swap_with_frame_id=payload.swap_with_frame_id,
            details=payload.details,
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

    ctx.db.replace_sim_records(
        mutated_records, stream_cut=bool(tamper_meta.get("stream_cut", False))
    )

    latest_sim_records = ctx.db.get_all_records()
    checkpoints = ctx.db.get_checkpoints()
    pub_id = ctx.signer.get_public_identity()

    report_dict = security_integration.run_verification(
        latest_sim_records,
        ctx.db.read_frame_bytes,
        genesis_hash=GENESIS_HASH,
        checkpoints=checkpoints,
        public_key_pem=pub_id["public_key_pem"],
        public_key_fingerprint=pub_id["public_key_fingerprint"],
        expected_session_id=ctx.db.get_active_session_id(),
        stream_cut_detected=ctx.db.is_stream_cut_simulated(),
        checkpoint_interval=CHECKPOINT_INTERVAL,
    )
    report = VerificationReport(**report_dict)

    ctx.db.update_integrity_state(
        integrity_status=report.status.value,
        valid_records=report.valid_records,
        compromised_records=report.compromised_records,
    )
    persist_incidents_from_report(ctx, report, attack_label=tamper_type.value)

    report_data = report.model_dump(mode="json")
    alert_data = build_tamper_alert_payload(
        report_data,
        tamper_type=tamper_type.value,
        alert_counter=ctx.next_alert_seq(),
    )
    await ctx.ws.broadcast("tamper_alert", alert_data)
    await ctx.ws.broadcast("verification_result", report_data)
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
    if tamper_meta.get("stream_cut"):
        await ctx.ws.broadcast("stream_status", ctx.capture.get_status_dict())

    return TamperSimulateResponse(
        tamper_id=str(tamper_meta["tamper_id"]),
        tamper_type=tamper_type,
        target_frame_id=int(tamper_meta["target_frame_id"]),
        affected_frame_ids=[int(fid) for fid in tamper_meta["affected_frame_ids"]],
        applied_at=str(tamper_meta["applied_at"]),
        snapshot_available=snapshot_available,
        message=str(tamper_meta["message"]),
        verification=report,
    )


@router.post("/reset", response_model=TamperResetResponse)
async def reset_tamper_endpoint(
    request: Request,
    payload: TamperResetRequest = Body(default_factory=TamperResetRequest),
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
            stream_cut_detected=False,
            checkpoint_interval=CHECKPOINT_INTERVAL,
        )
        report = VerificationReport(**report_dict)
        ctx.db.update_integrity_state(
            integrity_status=report.status.value,
            valid_records=report.valid_records,
            compromised_records=report.compromised_records,
        )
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
