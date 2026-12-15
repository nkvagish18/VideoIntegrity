"""Verification REST route: POST /api/verify (SHA-256 + dHash + FS1-LINK + Ed25519 checkpoints)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Request

from app.config import CHECKPOINT_INTERVAL, GENESIS_HASH
from app.models.schemas import (
    AlertSeverity,
    APIError,
    VerificationReport,
    VerifyRequest,
)
from app.security.auth import AuthPrincipal, require_host
from app.services import security_integration

router = APIRouter(prefix="/api", tags=["verification"])


def build_tamper_alert_payload(
    report: dict[str, Any],
    *,
    tamper_type: Optional[str] = None,
    alert_counter: int = 1,
) -> dict[str, Any]:
    violations = report.get("violations", [])
    affected_ids = sorted(
        {
            int(v["frame_id"])
            for v in violations
            if isinstance(v, dict) and v.get("frame_id") is not None
        }
    )
    now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    alert_id = f"alt_{now_tag}_{alert_counter:03d}"

    violation_types = sorted(
        {
            str(v.get("violation_type", "UNKNOWN"))
            for v in violations
            if isinstance(v, dict)
        }
    )
    if affected_ids:
        frame_desc = (
            f"frame {affected_ids[0]}"
            if len(affected_ids) == 1
            else f"frames {', '.join(str(fid) for fid in affected_ids[:5])}"
        )
    else:
        frame_desc = "chain"
    vtype_desc = ", ".join(violation_types) if violation_types else "INTEGRITY_VIOLATION"
    summary = f"Integrity compromised on {frame_desc}: {vtype_desc} detected."

    return {
        "alert_id": alert_id,
        "severity": AlertSeverity.CRITICAL.value,
        "tamper_type": tamper_type,
        "affected_frame_ids": affected_ids,
        "violation_count": len(violations),
        "summary": summary,
        "violations": violations,
    }


def persist_incidents_from_report(
    ctx: Any,
    report: VerificationReport,
    *,
    attack_label: Optional[str] = None,
) -> list[dict[str, Any]]:
    """Persist structured forensic incident records for detected violations."""
    if report.is_valid or not report.violations:
        return []
    session_id = ctx.db.get_active_session_id()
    sig_status = (
        "VALID"
        if report.signatures_valid and report.checkpoints_verified > 0
        else ("INVALID" if not report.signatures_valid else "NO_CHECKPOINTS")
    )
    now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    created: list[dict[str, Any]] = []
    for idx, v in enumerate(report.violations[:10]):
        inc_id = f"inc_{now_tag}_{ctx.next_alert_seq():03d}_{idx}"
        inc = ctx.db.record_incident(
            incident_id=inc_id,
            session_id=session_id,
            frame_id=v.frame_id,
            incident_type=v.violation_type,
            severity=AlertSeverity.CRITICAL.value,
            expected_hash=v.expected,
            actual_hash=v.actual,
            verification_result=report.status.value,
            signature_status=sig_status,
            description=v.message,
            details={
                "verification_id": report.verification_id,
                "sequence_index": v.sequence_index,
                "attack_scenario": attack_label,
                "chain_consistent": report.chain_consistent,
                "signatures_valid": report.signatures_valid,
            },
        )
        created.append(inc)
    return created


@router.post("/verify", response_model=VerificationReport)
async def verify_chain_endpoint(
    request: Request,
    payload: VerifyRequest = Body(default_factory=VerifyRequest),
    _principal: AuthPrincipal = Depends(require_host),
) -> VerificationReport:
    if (
        payload.start_frame_id is not None
        and payload.end_frame_id is not None
        and payload.start_frame_id > payload.end_frame_id
    ):
        raise APIError(
            status_code=400,
            code="VALIDATION_ERROR",
            message="start_frame_id must be less than or equal to end_frame_id.",
            details={
                "start_frame_id": payload.start_frame_id,
                "end_frame_id": payload.end_frame_id,
            },
        )

    ctx = request.app.state.ctx
    pub_id = ctx.signer.get_public_identity()

    if payload.source_id:
        info = ctx.db.get_source_info(payload.source_id)
        _tot, src_recs = ctx.db.get_source_records(payload.source_id, limit=5000, offset=0)
        report_dict = security_integration.run_source_verification(
            src_recs,
            ctx.db.read_frame_bytes,
            source_id=payload.source_id,
            genesis_hash=GENESIS_HASH,
            expected_session_id=info.get("session_id") if info else None,
            public_key_fingerprint=pub_id["public_key_fingerprint"],
        )
        ctx.db.update_source_verification_result(payload.source_id, report_dict)
    else:
        records = ctx.db.get_all_records()
        checkpoints = ctx.db.get_checkpoints()

        active_sess = ctx.db.get_active_session_id()
        if active_sess == "default" and records:
            rec_sess = records[0].get("session_id")
            if rec_sess:
                active_sess = rec_sess

        device_sessions = ctx.db.get_device_sessions_map()
        report_dict = security_integration.run_verification(
            records,
            ctx.db.read_frame_bytes,
            start_frame_id=payload.start_frame_id,
            end_frame_id=payload.end_frame_id,
            genesis_hash=GENESIS_HASH,
            checkpoints=[] if payload.device_id else checkpoints,
            public_key_pem=pub_id["public_key_pem"],
            public_key_fingerprint=pub_id["public_key_fingerprint"],
            expected_session_id=active_sess if records else None,
            expected_sessions_by_device=device_sessions,
            device_id=payload.device_id,
            stream_cut_detected=False if payload.device_id else ctx.db.is_stream_cut_simulated(),
            checkpoint_interval=CHECKPOINT_INTERVAL,
        )
    report = VerificationReport(**report_dict)

    if not payload.source_id and not payload.device_id:
        ctx.db.update_integrity_state(
            integrity_status=report.status.value,
            valid_records=report.valid_records,
            compromised_records=report.compromised_records,
        )
    created_incidents = persist_incidents_from_report(ctx, report)

    report_data = report.model_dump(mode="json")
    if payload.source_id:
        report_data["source_id"] = payload.source_id
    for inc in created_incidents:
        await ctx.ws.broadcast("incident_created", inc)
    await ctx.ws.broadcast("verification_result", report_data)
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())

    if not report.is_valid:
        alert_data = build_tamper_alert_payload(
            report_data,
            tamper_type=None,
            alert_counter=ctx.next_alert_seq(),
        )
        await ctx.ws.broadcast("tamper_alert", alert_data)

    return report
