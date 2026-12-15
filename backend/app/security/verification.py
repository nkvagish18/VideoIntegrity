"""FrameSeal Cryptographic Verification Engine (SHA-256 + dHash + FS1-LINK + Ed25519).

Verifies:
1. Stored original encoded frame bytes -> recomputed SHA-256 & perceptual dHash.
2. Deterministic chain hash recomputation (FS1-LINK when dhash is present,
   or legacy canonical JSON when verifying legacy records).
3. Genesis link, previous_hash chain links, sequential continuity, deleted frames,
   inserted fake frames, and swapped/reordered frames.
4. Replay attack detection via session_id consistency and sequence rollback.
5. Ed25519 signed checkpoints using ONLY the trusted producer public key —
   detecting both invalid signatures AND Smart Chain Forgery (recomputed chain
   whose head no longer matches the signed checkpoint).
6. Stream interruption / heartbeat timeout detection (Cut Video Stream).
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from app.security.signing import verify_checkpoint_signature_with_public_key
from app.services.hashing import (
    GENESIS_HASH,
    canonical_json,
    compute_chain_hash,
    compute_dhash,
    compute_frame_hash,
    compute_fs1_chain_hash,
    dhash_hamming_distance,
    utc_now_iso,
)

VIOLATION_TYPES: tuple[str, ...] = (
    "MISSING_FRAME_BYTES",
    "FRAME_HASH_MISMATCH",
    "CHAIN_HASH_MISMATCH",
    "INVALID_GENESIS_LINK",
    "BROKEN_PREVIOUS_LINK",
    "DELETED_RECORD",
    "REORDERED_RECORD",
)

_VERIFICATION_COUNTER_LOCK = threading.Lock()
_VERIFICATION_COUNTER = 0


def _next_verification_id() -> str:
    global _VERIFICATION_COUNTER
    with _VERIFICATION_COUNTER_LOCK:
        _VERIFICATION_COUNTER += 1
        seq = _VERIFICATION_COUNTER
    now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    return f"ver_{now_tag}_{seq:03d}"


def _make_violation(
    *,
    sequence_index: int,
    frame_id: int,
    violation_type: str,
    message: str,
    expected: Optional[str],
    actual: Optional[str],
) -> dict[str, Any]:
    return {
        "sequence_index": sequence_index,
        "frame_id": frame_id,
        "violation_type": violation_type,
        "message": message,
        "expected": expected,
        "actual": actual,
    }


def verify_checkpoints(
    records: list[dict[str, Any]],
    checkpoints: list[dict[str, Any]],
    public_key_pem: Optional[str],
    *,
    checkpoint_interval: int = 15,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool, bool]:
    """Verify Ed25519 signatures and chain-head binding for all checkpoints.

    Returns:
        (checkpoint_results, checkpoint_violations, all_signatures_valid, all_heads_consistent)
    """
    verified_at = utc_now_iso()
    record_by_fid: dict[int, dict[str, Any]] = {}
    for rec in records:
        fid = int(rec["frame_id"])
        if fid not in record_by_fid:
            record_by_fid[fid] = rec

    cp_results: list[dict[str, Any]] = []
    cp_violations: list[dict[str, Any]] = []
    all_sigs_valid = True
    all_heads_consistent = True

    for cp in checkpoints:
        cp_num = int(cp["checkpoint_number"])
        end_fid = int(cp["end_frame_id"])
        start_fid = int(cp["start_frame_id"])
        signed_head = str(cp["chain_head"])

        if public_key_pem:
            sig_ok, sig_msg = verify_checkpoint_signature_with_public_key(cp, public_key_pem)
        else:
            sig_ok = False
            sig_msg = "Trusted producer public key not provided to verifier."

        if not sig_ok:
            all_sigs_valid = False
            cp_violations.append(
                _make_violation(
                    sequence_index=max(0, end_fid - 1),
                    frame_id=end_fid,
                    violation_type="CHECKPOINT_SIGNATURE_INVALID",
                    message=f"Checkpoint #{cp_num} (frames {start_fid}-{end_fid}): {sig_msg}",
                    expected="VALID_ED25519_SIGNATURE",
                    actual="INVALID_SIGNATURE",
                )
            )

        # Verify checkpoint interval & chain head binding (catches Smart Chain Forgery!)
        target_rec = record_by_fid.get(end_fid)
        interval_ok = (end_fid - start_fid + 1) == checkpoint_interval or start_fid == 1
        if target_rec is None:
            head_ok = False
            head_msg = (
                f"Checkpoint #{cp_num} references missing frame #{end_fid} "
                "(frame deleted after checkpoint was signed)."
            )
            cp_violations.append(
                _make_violation(
                    sequence_index=max(0, end_fid - 1),
                    frame_id=end_fid,
                    violation_type="DELETED_RECORD",
                    message=head_msg,
                    expected=signed_head,
                    actual="MISSING_FRAME",
                )
            )
        elif str(target_rec.get("chain_hash")) != signed_head:
            head_ok = False
            head_msg = (
                f"SMART CHAIN FORGERY DETECTED at Checkpoint #{cp_num} (frame #{end_fid}): "
                "The Ed25519 signature is valid, proving the original chain head was signed "
                "by the producer, but the current chain head no longer matches."
            )
            cp_violations.append(
                _make_violation(
                    sequence_index=int(target_rec.get("sequence_index", max(0, end_fid - 1))),
                    frame_id=end_fid,
                    violation_type="SMART_CHAIN_FORGERY",
                    message=head_msg,
                    expected=signed_head,
                    actual=str(target_rec.get("chain_hash")),
                )
            )
        elif not interval_ok:
            head_ok = False
            head_msg = f"Checkpoint #{cp_num} has unexpected frame span ({start_fid}-{end_fid})."
        else:
            head_ok = True
            head_msg = f"Chain head at frame #{end_fid} matches Ed25519-signed checkpoint #{cp_num}."

        if not head_ok:
            all_heads_consistent = False

        cp_results.append(
            {
                **cp,
                "signature_valid": sig_ok,
                "chain_consistent": head_ok,
                "verified_at": verified_at,
                "status_message": sig_msg if not sig_ok else head_msg,
            }
        )

    return cp_results, cp_violations, all_sigs_valid, all_heads_consistent


def verify_chain(
    records: list[dict[str, Any]],
    frame_bytes_loader: Callable[[int], Optional[bytes]],
    *,
    start_frame_id: Optional[int] = None,
    end_frame_id: Optional[int] = None,
    genesis_hash: str = GENESIS_HASH,
    checkpoints: Optional[list[dict[str, Any]]] = None,
    public_key_pem: Optional[str] = None,
    public_key_fingerprint: Optional[str] = None,
    expected_session_id: Optional[str] = None,
    expected_sessions_by_device: Optional[dict[str, str]] = None,
    device_id: Optional[str] = None,
    stream_cut_detected: bool = False,
    checkpoint_interval: int = 15,
) -> dict[str, Any]:
    """Verify stored original frame bytes, FS1-LINK hash chain, session continuity,
    Ed25519 signed checkpoints, and heartbeat status.
    """
    t0 = time.perf_counter()
    verification_id = _next_verification_id()
    verified_at = utc_now_iso()

    indexed_records: list[tuple[int, dict[str, Any]]] = []
    for full_pos, rec in enumerate(records):
        fid = int(rec["frame_id"])
        if start_frame_id is not None and fid < start_frame_id:
            continue
        if end_frame_id is not None and fid > end_frame_id:
            continue
        if device_id is not None and str(rec.get("device_id") or "") != device_id:
            continue
        indexed_records.append((full_pos, rec))

    total_records = len(indexed_records)
    if total_records == 0 and not stream_cut_detected:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        return {
            "verification_id": verification_id,
            "verified_at": verified_at,
            "status": "EMPTY",
            "is_valid": True,
            "total_records": 0,
            "valid_records": 0,
            "compromised_records": 0,
            "first_compromised_frame_id": None,
            "genesis_hash": genesis_hash,
            "duration_ms": duration_ms,
            "chain_consistent": True,
            "signatures_valid": True,
            "checkpoints_verified": 0,
            "checkpoint_results": [],
            "public_key_fingerprint": public_key_fingerprint,
            "trust_note": (
                "A valid Ed25519 signature establishes authenticity only relative to "
                "the trusted producer public key."
            ),
            "violations": [],
        }

    all_present_frame_ids = {int(rec["frame_id"]) for rec in records}
    seen_frame_ids: set[int] = set()

    # Determine dominant/baseline session_id if not explicitly supplied
    baseline_session = expected_session_id
    if baseline_session is None and records:
        baseline_session = str(records[0].get("session_id", "default"))

    violations: list[dict[str, Any]] = []
    compromised_positions: set[int] = set()
    first_compromised_frame_id: Optional[int] = None

    def record_violation(
        pos_in_scope: Optional[int],
        *,
        sequence_index: int,
        frame_id: int,
        violation_type: str,
        message: str,
        expected: Optional[str],
        actual: Optional[str],
    ) -> None:
        nonlocal first_compromised_frame_id
        violations.append(
            _make_violation(
                sequence_index=sequence_index,
                frame_id=frame_id,
                violation_type=violation_type,
                message=message,
                expected=expected,
                actual=actual,
            )
        )
        if pos_in_scope is not None:
            compromised_positions.add(pos_in_scope)
        if first_compromised_frame_id is None and frame_id >= 1:
            first_compromised_frame_id = frame_id

    for scope_idx, (full_pos, rec) in enumerate(indexed_records):
        seq_idx = int(rec.get("sequence_index", full_pos))
        frame_id = int(rec["frame_id"])
        timestamp = rec.get("timestamp")
        stored_frame_hash = rec.get("frame_hash")
        stored_dhash = rec.get("dhash")
        stored_previous_hash = rec.get("previous_hash")
        stored_chain_hash = rec.get("chain_hash")
        rec_session_id = str(rec.get("session_id", baseline_session or "default"))
        rec_source_type = str(rec.get("source_type", "webcam"))
        rec_device_id = str(rec.get("device_id") or "dev_laptop_webcam")
        expected_rec_session = (
            expected_sessions_by_device[rec_device_id]
            if expected_sessions_by_device and rec_device_id in expected_sessions_by_device
            else baseline_session
        )

        # 0. Inserted synthetic/untrusted fake frame marker or replay session mismatch
        if rec_source_type == "injected_fake":
            record_violation(
                scope_idx,
                sequence_index=seq_idx,
                frame_id=frame_id,
                violation_type="INSERTED_FAKE_FRAME",
                message=(
                    f"Unauthorized fake frame detected at sequence index {seq_idx} "
                    f"(frame #{frame_id}) breaking trusted stream continuity."
                ),
                expected="TRUSTED_PRODUCER_FRAME",
                actual="UNTRUSTED_INSERTED_FRAME",
            )

        if expected_rec_session and rec_session_id != expected_rec_session:
            record_violation(
                scope_idx,
                sequence_index=seq_idx,
                frame_id=frame_id,
                violation_type="REPLAY_ATTACK_DETECTED",
                message=(
                    f"Replay attack detected on frame #{frame_id} (device '{rec_device_id}'): session_id "
                    f"'{rec_session_id}' does not match authorized session '{expected_rec_session}'."
                ),
                expected=expected_rec_session,
                actual=rec_session_id,
            )

        # 1. Load stored original encoded frame bytes & recompute SHA-256 + dHash
        raw_bytes = frame_bytes_loader(frame_id)
        if raw_bytes is None or len(raw_bytes) == 0:
            record_violation(
                scope_idx,
                sequence_index=seq_idx,
                frame_id=frame_id,
                violation_type="MISSING_FRAME_BYTES",
                message=f"Stored original frame bytes are missing for frame {frame_id}.",
                expected=str(stored_frame_hash) if stored_frame_hash is not None else None,
                actual="MISSING",
            )
        else:
            recomputed_frame_hash = compute_frame_hash(raw_bytes)
            if recomputed_frame_hash != stored_frame_hash:
                dhash_note = ""
                if stored_dhash is not None:
                    actual_dhash = compute_dhash(raw_bytes)
                    dist = dhash_hamming_distance(stored_dhash, actual_dhash)
                    if dist is not None and dist > 0:
                        dhash_note = f" (perceptual dHash drift: {dist}/64 bits)"
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="FRAME_HASH_MISMATCH",
                    message=(
                        f"Recomputed frame_hash does not match stored frame_hash "
                        f"for frame {frame_id}{dhash_note}."
                    ),
                    expected=str(stored_frame_hash) if stored_frame_hash is not None else None,
                    actual=recomputed_frame_hash,
                )

        # 2. Recompute chain_hash (FS1-LINK when dhash is present, else legacy canonical JSON)
        try:
            if stored_dhash is not None and rec.get("chain_protocol", "FS1-LINK") == "FS1-LINK":
                recomputed_chain_hash = compute_fs1_chain_hash(
                    prev_chain_hash=stored_previous_hash,
                    frame_hash=stored_frame_hash,
                    dhash=stored_dhash,
                    seq=frame_id,
                    timestamp=timestamp,
                )
            else:
                recomputed_chain_hash = compute_chain_hash(
                    frame_id=frame_id,
                    timestamp=timestamp,
                    frame_hash=stored_frame_hash,
                    previous_hash=stored_previous_hash,
                )
            if recomputed_chain_hash != stored_chain_hash:
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="CHAIN_HASH_MISMATCH",
                    message=(
                        f"Recomputed chain_hash does not match stored chain_hash "
                        f"for frame {frame_id}."
                    ),
                    expected=recomputed_chain_hash,
                    actual=str(stored_chain_hash) if stored_chain_hash is not None else None,
                )
        except (ValueError, TypeError) as exc:
            record_violation(
                scope_idx,
                sequence_index=seq_idx,
                frame_id=frame_id,
                violation_type="CHAIN_HASH_MISMATCH",
                message=(
                    f"Malformed metadata prevented chain_hash computation "
                    f"for frame {frame_id}: {exc}"
                ),
                expected="VALID_CHAIN_HASH",
                actual=str(stored_chain_hash) if stored_chain_hash is not None else None,
            )

        # 3. Genesis, sequence continuity, deletion, reordering, and previous_hash links
        if full_pos == 0:
            if stored_previous_hash != genesis_hash:
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="INVALID_GENESIS_LINK",
                    message=(
                        f"Genesis record (frame {frame_id}) previous_hash does not "
                        f"match fixed GENESIS_HASH."
                    ),
                    expected=genesis_hash,
                    actual=str(stored_previous_hash) if stored_previous_hash is not None else None,
                )
            if frame_id > 1:
                missing_leading = [
                    fid for fid in range(1, frame_id) if fid not in all_present_frame_ids
                ]
                if missing_leading:
                    record_violation(
                        scope_idx,
                        sequence_index=seq_idx,
                        frame_id=frame_id,
                        violation_type="DELETED_RECORD",
                        message=(
                            f"Missing leading frame record(s) {missing_leading} before "
                            f"first stored frame {frame_id}."
                        ),
                        expected="1",
                        actual=str(frame_id),
                    )
                else:
                    record_violation(
                        scope_idx,
                        sequence_index=seq_idx,
                        frame_id=frame_id,
                        violation_type="REORDERED_RECORD",
                        message=(
                            f"First stored record is frame {frame_id}, but earlier "
                            f"frame(s) appear later in the chain."
                        ),
                        expected="1",
                        actual=str(frame_id),
                    )
        else:
            prev_rec = records[full_pos - 1]
            prev_frame_id = int(prev_rec["frame_id"])
            prev_chain_hash = prev_rec.get("chain_hash")

            if frame_id in seen_frame_ids:
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="REORDERED_RECORD",
                    message=(
                        f"Duplicate frame_id {frame_id} detected at sequence index {seq_idx}."
                    ),
                    expected=str(prev_frame_id + 1),
                    actual=str(frame_id),
                )
            elif frame_id <= prev_frame_id:
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="REORDERED_RECORD",
                    message=(
                        f"Out-of-order frame {frame_id} follows frame {prev_frame_id} "
                        f"(expected frame {prev_frame_id + 1})."
                    ),
                    expected=str(prev_frame_id + 1),
                    actual=str(frame_id),
                )
            elif frame_id > prev_frame_id + 1:
                skipped_ids = list(range(prev_frame_id + 1, frame_id))
                genuinely_missing = [
                    fid for fid in skipped_ids if fid not in all_present_frame_ids
                ]
                if genuinely_missing:
                    record_violation(
                        scope_idx,
                        sequence_index=seq_idx,
                        frame_id=frame_id,
                        violation_type="DELETED_RECORD",
                        message=(
                            f"Missing frame record(s) {genuinely_missing} between "
                            f"frame {prev_frame_id} and frame {frame_id}."
                        ),
                        expected=str(prev_frame_id + 1),
                        actual=str(frame_id),
                    )
                else:
                    record_violation(
                        scope_idx,
                        sequence_index=seq_idx,
                        frame_id=frame_id,
                        violation_type="REORDERED_RECORD",
                        message=(
                            f"Frame {frame_id} appears prematurely after frame {prev_frame_id}; "
                            f"skipped frame(s) {skipped_ids} exist elsewhere in the chain."
                        ),
                        expected=str(prev_frame_id + 1),
                        actual=str(frame_id),
                    )

            if stored_previous_hash != prev_chain_hash:
                record_violation(
                    scope_idx,
                    sequence_index=seq_idx,
                    frame_id=frame_id,
                    violation_type="BROKEN_PREVIOUS_LINK",
                    message=(
                        f"Frame {frame_id} previous_hash does not match predecessor "
                        f"frame {prev_frame_id} chain_hash."
                    ),
                    expected=str(prev_chain_hash) if prev_chain_hash is not None else None,
                    actual=str(stored_previous_hash) if stored_previous_hash is not None else None,
                )

        seen_frame_ids.add(frame_id)

    # 4. Ed25519 Signed Checkpoint Verification (catches invalid signatures & Smart Chain Forgery)
    cp_results: list[dict[str, Any]] = []
    all_sigs_valid = True
    all_heads_consistent = True
    if checkpoints:
        cp_results, cp_violations, all_sigs_valid, all_heads_consistent = verify_checkpoints(
            records,
            checkpoints,
            public_key_pem,
            checkpoint_interval=checkpoint_interval,
        )
        pos_by_fid = {int(rec["frame_id"]): idx for idx, (_fp, rec) in enumerate(indexed_records)}
        for cv in cp_violations:
            record_violation(
                pos_by_fid.get(int(cv["frame_id"])),
                sequence_index=int(cv["sequence_index"]),
                frame_id=int(cv["frame_id"]),
                violation_type=str(cv["violation_type"]),
                message=str(cv["message"]),
                expected=cv.get("expected"),
                actual=cv.get("actual"),
            )

    # 5. Stream Cut / Heartbeat Timeout Detection
    if stream_cut_detected:
        last_fid = int(records[-1]["frame_id"]) if records else 1
        last_seq = max(0, len(records) - 1)
        record_violation(
            len(indexed_records) - 1 if indexed_records else None,
            sequence_index=last_seq,
            frame_id=last_fid,
            violation_type="STREAM_CUT_DETECTED",
            message=(
                f"Video stream interruption detected after frame #{last_fid}: "
                "producer heartbeat timed out without a signed stop signal."
            ),
            expected="ACTIVE_HEARTBEAT",
            actual="HEARTBEAT_TIMEOUT_STREAM_CUT",
        )

    compromised_records = len(compromised_positions)
    valid_records = max(0, total_records - compromised_records)
    is_valid = len(violations) == 0
    chain_consistent = (
        all(
            v["violation_type"]
            not in (
                "FRAME_HASH_MISMATCH",
                "CHAIN_HASH_MISMATCH",
                "INVALID_GENESIS_LINK",
                "BROKEN_PREVIOUS_LINK",
                "DELETED_RECORD",
                "REORDERED_RECORD",
                "INSERTED_FAKE_FRAME",
                "REPLAY_ATTACK_DETECTED",
                "SMART_CHAIN_FORGERY",
                "STREAM_CUT_DETECTED",
            )
            for v in violations
        )
        and all_heads_consistent
    )
    status = "INTACT" if is_valid else "COMPROMISED"
    duration_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    return {
        "verification_id": verification_id,
        "verified_at": verified_at,
        "status": status,
        "is_valid": is_valid,
        "total_records": total_records,
        "valid_records": valid_records,
        "compromised_records": compromised_records,
        "first_compromised_frame_id": first_compromised_frame_id,
        "genesis_hash": genesis_hash,
        "duration_ms": duration_ms,
        "chain_consistent": chain_consistent,
        "signatures_valid": all_sigs_valid,
        "checkpoints_verified": len(cp_results),
        "checkpoint_results": cp_results,
        "public_key_fingerprint": public_key_fingerprint,
        "trust_note": (
            "A valid Ed25519 signature establishes authenticity only relative to "
            "the trusted producer public key."
        ),
        "violations": violations,
    }


def verify_source_chain(
    source_records: list[dict[str, Any]],
    frame_bytes_loader: Callable[[int], Optional[bytes]],
    *,
    source_id: str,
    genesis_hash: str = GENESIS_HASH,
    expected_session_id: Optional[str] = None,
    checkpoints: Optional[list[dict[str, Any]]] = None,
    public_key_pem: Optional[str] = None,
    public_key_fingerprint: Optional[str] = None,
    stream_cut_detected: bool = False,
    checkpoint_interval: int = 15,
) -> dict[str, Any]:
    """Cryptographically verify an isolated single source's independent sequence, hashes, links, and checkpoints."""
    t0 = time.perf_counter()
    verification_id = _next_verification_id()
    verified_at = utc_now_iso()
    total_records = len(source_records)

    if total_records == 0 and not stream_cut_detected:
        return {
            "verification_id": verification_id,
            "verified_at": verified_at,
            "status": "EMPTY",
            "is_valid": True,
            "total_records": 0,
            "valid_records": 0,
            "compromised_records": 0,
            "first_compromised_frame_id": None,
            "genesis_hash": genesis_hash,
            "duration_ms": round((time.perf_counter() - t0) * 1000.0, 3),
            "chain_consistent": True,
            "signatures_valid": True,
            "checkpoints_verified": 0,
            "checkpoint_results": [],
            "public_key_fingerprint": public_key_fingerprint,
            "trust_note": f"No frames recorded yet for source '{source_id}'.",
            "violations": [],
        }

    violations: list[dict[str, Any]] = []
    compromised_positions: set[int] = set()
    first_compromised_frame_id: Optional[int] = None

    baseline_session = expected_session_id or str(source_records[0].get("session_id") or "")
    seen_source_seqs: set[int] = set()

    def _add_viol(pos: int, seq_idx: int, fid: int, vtype: str, msg: str, exp: Optional[str], act: Optional[str]) -> None:
        nonlocal first_compromised_frame_id
        violations.append(
            _make_violation(
                sequence_index=seq_idx,
                frame_id=fid,
                violation_type=vtype,
                message=msg,
                expected=exp,
                actual=act,
            )
        )
        compromised_positions.add(pos)
        if first_compromised_frame_id is None and fid >= 1:
            first_compromised_frame_id = fid

    for idx, rec in enumerate(source_records):
        fid = int(rec["frame_id"])
        src_seq = int(rec.get("source_seq") or (idx + 1))
        timestamp = str(rec.get("timestamp") or "")
        stored_fhash = rec.get("frame_hash")
        stored_dhash = rec.get("dhash")
        src_prev = rec.get("source_previous_hash")
        src_chain = rec.get("source_chain_hash")
        rec_session = str(rec.get("session_id") or "")
        rec_source_type = str(rec.get("source_type") or "")

        if rec_source_type == "injected_fake":
            _add_viol(
                idx,
                src_seq - 1,
                fid,
                "INSERTED_FAKE_FRAME",
                f"Unauthorized injected fake frame #{fid} detected on source '{source_id}'.",
                "TRUSTED_PRODUCER_FRAME",
                "UNTRUSTED_INSERTED_FRAME",
            )

        if baseline_session and rec_session != baseline_session:
            _add_viol(
                idx, src_seq - 1, fid, "REPLAY_ATTACK_DETECTED",
                f"Source '{source_id}' frame #{fid} carries unexpected session '{rec_session}' (expected '{baseline_session}').",
                baseline_session, rec_session,
            )

        raw = frame_bytes_loader(fid)
        if raw is None or len(raw) == 0:
            _add_viol(
                idx, src_seq - 1, fid, "MISSING_FRAME_BYTES",
                f"Stored bytes missing for source '{source_id}' frame #{fid}.",
                str(stored_fhash), "MISSING",
            )
        else:
            recomp_hash = compute_frame_hash(raw)
            if recomp_hash != stored_fhash:
                dhash_note = ""
                if stored_dhash is not None:
                    actual_dhash = compute_dhash(raw)
                    dist = dhash_hamming_distance(stored_dhash, actual_dhash)
                    if dist is not None and dist > 0:
                        dhash_note = f" (perceptual dHash drift: {dist}/64 bits)"
                _add_viol(
                    idx, src_seq - 1, fid, "FRAME_HASH_MISMATCH",
                    f"Frame #{fid} pixel bytes do not match backend SHA-256 for source '{source_id}'{dhash_note}.",
                    str(stored_fhash), recomp_hash,
                )

        if src_prev and src_chain and stored_dhash:
            try:
                recomp_src_chain = compute_fs1_chain_hash(
                    prev_chain_hash=str(src_prev),
                    frame_hash=str(stored_fhash),
                    dhash=str(stored_dhash),
                    seq=src_seq,
                    timestamp=timestamp,
                )
                if recomp_src_chain != src_chain:
                    _add_viol(
                        idx, src_seq - 1, fid, "CHAIN_HASH_MISMATCH",
                        f"Source chain hash mismatch at source '{source_id}' seq #{src_seq}.",
                        recomp_src_chain, str(src_chain),
                    )
            except (ValueError, TypeError) as exc:
                _add_viol(
                    idx, src_seq - 1, fid, "CHAIN_HASH_MISMATCH",
                    f"Invalid source chain payload at seq #{src_seq}: {exc}",
                    "VALID_SOURCE_CHAIN", str(src_chain),
                )

        if idx == 0:
            if src_prev != genesis_hash:
                _add_viol(
                    idx, src_seq - 1, fid, "INVALID_GENESIS_LINK",
                    f"Source '{source_id}' first record does not link to GENESIS_HASH.",
                    genesis_hash, str(src_prev),
                )
            if src_seq != 1:
                _add_viol(
                    idx, src_seq - 1, fid, "DELETED_RECORD",
                    f"Source '{source_id}' starts at sequence #{src_seq} instead of #1.",
                    "1", str(src_seq),
                )
        else:
            prev = source_records[idx - 1]
            prev_seq = int(prev.get("source_seq") or idx)
            prev_chain = prev.get("source_chain_hash")
            if src_seq in seen_source_seqs or src_seq <= prev_seq:
                _add_viol(
                    idx, src_seq - 1, fid, "REORDERED_RECORD",
                    f"Source '{source_id}' out-of-order or duplicate sequence #{src_seq} after #{prev_seq}.",
                    str(prev_seq + 1), str(src_seq),
                )
            elif src_seq > prev_seq + 1:
                _add_viol(
                    idx, src_seq - 1, fid, "DELETED_RECORD",
                    f"Missing sequence number(s) between #{prev_seq} and #{src_seq} on source '{source_id}'.",
                    str(prev_seq + 1), str(src_seq),
                )
            if src_prev != prev_chain:
                _add_viol(
                    idx, src_seq - 1, fid, "BROKEN_PREVIOUS_LINK",
                    f"Broken per-source chain link on '{source_id}' at seq #{src_seq}.",
                    str(prev_chain), str(src_prev),
                )

        seen_source_seqs.add(src_seq)

    cp_results: list[dict[str, Any]] = []
    all_sigs_valid = True
    all_heads_consistent = True
    if checkpoints:
        cp_results, cp_violations, all_sigs_valid, all_heads_consistent = verify_checkpoints(
            source_records,
            checkpoints,
            public_key_pem,
            checkpoint_interval=checkpoint_interval,
        )
        pos_by_fid = {int(rec["frame_id"]): idx for idx, rec in enumerate(source_records)}
        for cv in cp_violations:
            fid_cv = int(cv["frame_id"])
            pos_cv = pos_by_fid.get(fid_cv)
            violations.append(
                _make_violation(
                    sequence_index=int(cv["sequence_index"]),
                    frame_id=fid_cv,
                    violation_type=str(cv["violation_type"]),
                    message=str(cv["message"]),
                    expected=cv.get("expected"),
                    actual=cv.get("actual"),
                )
            )
            if pos_cv is not None:
                compromised_positions.add(pos_cv)
            if first_compromised_frame_id is None and fid_cv >= 1:
                first_compromised_frame_id = fid_cv

    if stream_cut_detected:
        last_fid = int(source_records[-1]["frame_id"]) if source_records else 1
        last_seq = max(0, len(source_records) - 1)
        pos_cut = len(source_records) - 1 if source_records else None
        violations.append(
            _make_violation(
                sequence_index=last_seq,
                frame_id=last_fid,
                violation_type="STREAM_CUT_DETECTED",
                message=(
                    f"Stream interruption detected after source '{source_id}' frame #{last_fid}: "
                    "producer heartbeat timed out without a signed stop signal."
                ),
                expected="ACTIVE_HEARTBEAT",
                actual="HEARTBEAT_TIMEOUT_STREAM_CUT",
            )
        )
        if pos_cut is not None:
            compromised_positions.add(pos_cut)
        if first_compromised_frame_id is None:
            first_compromised_frame_id = last_fid

    compromised_records = len(compromised_positions)
    valid_records = max(0, total_records - compromised_records)
    is_valid = len(violations) == 0
    return {
        "verification_id": verification_id,
        "verified_at": verified_at,
        "status": "INTACT" if is_valid else "COMPROMISED",
        "is_valid": is_valid,
        "total_records": total_records,
        "valid_records": valid_records,
        "compromised_records": compromised_records,
        "first_compromised_frame_id": first_compromised_frame_id,
        "genesis_hash": genesis_hash,
        "duration_ms": round((time.perf_counter() - t0) * 1000.0, 3),
        "chain_consistent": is_valid and all_heads_consistent,
        "signatures_valid": all_sigs_valid,
        "checkpoints_verified": len(cp_results),
        "checkpoint_results": cp_results,
        "public_key_fingerprint": public_key_fingerprint,
        "trust_note": (
            f"Isolated per-source verification completed for '{source_id}' across {total_records} frame(s)."
        ),
        "violations": violations,
    }


__all__ = [
    "GENESIS_HASH",
    "VIOLATION_TYPES",
    "canonical_json",
    "compute_chain_hash",
    "compute_dhash",
    "compute_frame_hash",
    "compute_fs1_chain_hash",
    "verify_chain",
    "verify_source_chain",
    "verify_checkpoints",
]
