"""Ed25519 Signed Checkpoints & Public Key Verification Routes."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request

from app.config import CHECKPOINT_INTERVAL
from app.models.schemas import AlertSeverity
from app.security.auth import AuthPrincipal, require_host, require_observer_or_host
from app.security.verification import verify_checkpoints

router = APIRouter(prefix="/api/checkpoints", tags=["checkpoints"])


@router.get("/public-key")
async def get_public_key(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """Return producer's Ed25519 public key identity ONLY (private key is NEVER exposed)."""
    ctx = request.app.state.ctx
    return ctx.signer.get_public_identity()


@router.get("")
async def list_checkpoints(
    request: Request,
    _principal: AuthPrincipal = Depends(require_observer_or_host),
) -> dict[str, Any]:
    """List signed checkpoints along with live verifier signature & chain-head validation."""
    ctx = request.app.state.ctx
    checkpoints = ctx.db.get_checkpoints()
    records = ctx.db.get_all_records()
    pub_id = ctx.signer.get_public_identity()

    cp_results, _violations, all_sigs_valid, all_heads_ok = verify_checkpoints(
        records,
        checkpoints,
        pub_id["public_key_pem"],
        checkpoint_interval=CHECKPOINT_INTERVAL,
    )
    return {
        "checkpoint_interval": CHECKPOINT_INTERVAL,
        "total_checkpoints": len(cp_results),
        "all_signatures_valid": all_sigs_valid,
        "all_chain_heads_consistent": all_heads_ok,
        "public_key": pub_id,
        "checkpoints": cp_results,
    }


@router.post("/verify")
async def verify_checkpoints_endpoint(
    request: Request,
    _principal: AuthPrincipal = Depends(require_host),
) -> dict[str, Any]:
    """Explicitly run Ed25519 public-key verification across all stored checkpoints."""
    ctx = request.app.state.ctx
    checkpoints = ctx.db.get_checkpoints()
    records = ctx.db.get_all_records()
    pub_id = ctx.signer.get_public_identity()

    cp_results, violations, all_sigs_valid, all_heads_ok = verify_checkpoints(
        records,
        checkpoints,
        pub_id["public_key_pem"],
        checkpoint_interval=CHECKPOINT_INTERVAL,
    )
    if violations:
        now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        session_id = ctx.db.get_active_session_id()
        for idx, v in enumerate(violations[:10]):
            inc = ctx.db.record_incident(
                incident_id=f"inc_{now_tag}_cp_{ctx.next_alert_seq():03d}_{idx}",
                session_id=session_id,
                frame_id=v.get("frame_id"),
                incident_type=str(v.get("violation_type", "CHECKPOINT_SIGNATURE_INVALID")),
                severity=AlertSeverity.CRITICAL.value,
                expected_hash=v.get("expected"),
                actual_hash=v.get("actual"),
                verification_result="COMPROMISED",
                signature_status="INVALID",
                description=str(v.get("message", "Ed25519 checkpoint verification failed.")),
                details={"source": "checkpoint_verification"},
            )
            await ctx.ws.broadcast("incident_created", inc)
        await ctx.ws.broadcast(
            "tamper_alert",
            {
                "alert_id": f"alt_{now_tag}_cp",
                "severity": AlertSeverity.CRITICAL.value,
                "tamper_type": "checkpoint_verification",
                "affected_frame_ids": [v.get("frame_id") for v in violations if v.get("frame_id")],
                "violation_count": len(violations),
                "summary": violations[0].get("message", "Signed checkpoint verification failed."),
                "violations": violations,
            },
        )
        await ctx.ws.broadcast("integrity_update", ctx.capture.get_integrity_dict())

    return {
        "checkpoint_interval": CHECKPOINT_INTERVAL,
        "total_checkpoints": len(cp_results),
        "all_signatures_valid": all_sigs_valid,
        "all_chain_heads_consistent": all_heads_ok,
        "is_valid": all_sigs_valid and all_heads_ok,
        "violations": violations,
        "public_key_fingerprint": pub_id["public_key_fingerprint"],
        "trust_note": pub_id["trust_note"],
        "checkpoints": cp_results,
    }
