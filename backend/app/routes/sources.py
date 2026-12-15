"""Multi-source real-time telemetry, per-source chain histories, and source verification routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.config import GENESIS_HASH
from app.models.schemas import SourcesListResponse, VerificationReport
from app.routes.verify import build_tamper_alert_payload, persist_incidents_from_report
from app.security.auth import AuthPrincipal, require_host, require_observer_or_host
from app.services import security_integration

router = APIRouter(prefix="/api/sources", tags=["sources"])


@router.get("", response_model=SourcesListResponse)
async def list_sources(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> SourcesListResponse:
    """List all active & registered video sources with independent chain heads and metrics."""
    ctx = request.app.state.ctx
    sources = ctx.db.list_sources()
    connected = sum(1 for s in sources if s["status"] not in ("disconnected", "expired", "idle"))
    streaming = sum(1 for s in sources if s["status"] == "streaming")
    return SourcesListResponse(
        total=len(sources),
        connected_devices=connected,
        streaming_devices=streaming,
        sources=sources,
    )


@router.get("/{source_id}/chain")
async def get_source_chain(
    request: Request,
    source_id: str,
    limit: int = Query(default=500, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """Return an isolated single source's independent frame sequence and hash chain history."""
    ctx = request.app.state.ctx
    total, records = ctx.db.get_source_records(source_id, limit=limit, offset=offset)
    info = ctx.db.get_source_info(source_id)
    if info is None and total == 0:
        raise HTTPException(status_code=404, detail=f"Source '{source_id}' not found.")

    return {
        "source_id": source_id,
        "source": info,
        "genesis_hash": GENESIS_HASH,
        "total_records": total,
        "limit": limit,
        "offset": offset,
        "chain_head": info["chain_head"] if info else (records[-1].get("source_chain_hash") if records else GENESIS_HASH),
        "records": records,
    }


@router.post("/{source_id}/verify", response_model=VerificationReport)
async def verify_single_source(
    request: Request,
    source_id: str,
    _principal: AuthPrincipal = Depends(require_host),
) -> VerificationReport:
    """Cryptographically verify a single source's independent chain links and stored bytes."""
    ctx = request.app.state.ctx
    info = ctx.db.get_source_info(source_id)
    _total, records = ctx.db.get_source_records(source_id, limit=5000, offset=0)
    if info is None and not records:
        raise HTTPException(status_code=404, detail=f"Source '{source_id}' not found.")

    pub_id = ctx.signer.get_public_identity()
    report_dict = security_integration.run_source_verification(
        records,
        ctx.db.read_frame_bytes,
        source_id=source_id,
        genesis_hash=GENESIS_HASH,
        expected_session_id=info.get("session_id") if info else None,
        public_key_fingerprint=pub_id["public_key_fingerprint"],
    )
    ctx.db.update_source_verification_result(source_id, report_dict)
    report = VerificationReport(**report_dict)
    report_data = report.model_dump(mode="json")

    if not report.is_valid:
        created_incs = persist_incidents_from_report(ctx, report)
        for inc in created_incs:
            await ctx.ws.broadcast("incident_created", {**inc, "source_id": source_id, "device_id": info.get("device_id") if info else None})
        alert_data = build_tamper_alert_payload(report_data, alert_counter=ctx.next_alert_seq())
        await ctx.ws.broadcast("tamper_alert", alert_data)

    await ctx.ws.broadcast("verification_result", {**report_data, "source_id": source_id})
    await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())
    return report
