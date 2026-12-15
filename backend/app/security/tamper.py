"""FrameSeal Seven-Scenario Tamper Simulation Engine.

All simulations operate strictly on isolated copies and NEVER modify original
production frame bytes or chain records.

Supported FrameSeal Attack Scenarios (7):
1. erase_object         — Visually erases/blacks out a region in a copied JPEG frame (hash mismatch + visual diff).
2. delete_frames        — Deletes a frame record from the isolated sequence (missing seq + broken link).
3. insert_fake_frame    — Injects an unauthorized synthetic frame into the sequence.
4. swap_frames          — Swaps two frame records in sequence.
5. replay_old_footage   — Replays earlier footage with a stale/different session_id into the active stream.
6. smart_chain_forgery  — Alters a frame AND recomputes the entire downstream FS1-LINK chain,
                          exposing forgery against the producer's Ed25519-signed checkpoint.
7. cut_video_stream     — Simulates abrupt signal loss / heartbeat timeout without a clean stop.

Legacy v1.0.0 aliases (`modify_frame_bytes`, `modify_metadata`, `delete_record`,
`reorder_records`, `break_link`) are preserved for 100% backward compatibility.
"""

from __future__ import annotations

import copy
import threading
from datetime import datetime, timezone
from typing import Any, Callable, Optional

import cv2
import numpy as np

from app.security.verification import verify_chain
from app.services.hashing import (
    GENESIS_HASH,
    compute_chain_hash,
    compute_dhash,
    compute_frame_hash,
    compute_fs1_chain_hash,
    utc_now_iso,
)

FRAMSEAL_ATTACK_SCENARIOS: tuple[str, ...] = (
    "erase_object",
    "delete_frames",
    "insert_fake_frame",
    "swap_frames",
    "replay_old_footage",
    "smart_chain_forgery",
    "cut_video_stream",
    # FrameSeal 2.0 direct aliases
    "pixel_manipulation",
    "chain_alteration",
    "checkpoint_alteration",
)

LEGACY_TAMPER_TYPES: tuple[str, ...] = (
    "modify_frame_bytes",
    "modify_metadata",
    "delete_record",
    "reorder_records",
    "break_link",
)

TAMPER_TYPES: tuple[str, ...] = LEGACY_TAMPER_TYPES + FRAMSEAL_ATTACK_SCENARIOS

_TAMPER_COUNTER_LOCK = threading.Lock()
_TAMPER_COUNTER = 0


def _next_tamper_id() -> str:
    global _TAMPER_COUNTER
    with _TAMPER_COUNTER_LOCK:
        _TAMPER_COUNTER += 1
        seq = _TAMPER_COUNTER
    now_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    return f"tmp_{now_tag}_{seq:03d}"


def _corrupt_hex_hash(hex_value: str) -> str:
    if not isinstance(hex_value, str) or len(hex_value) != 64:
        return "f" * 64
    flipped = "0" if hex_value[0] != "0" else "f"
    return flipped + hex_value[1:]


def mutate_frame_bytes(raw_bytes: bytes) -> bytes:
    """Produce modified frame bytes guaranteed to differ from original raw_bytes."""
    if not isinstance(raw_bytes, (bytes, bytearray, memoryview)):
        raise TypeError("raw_bytes must be bytes-like.")
    buf = bytearray(raw_bytes)
    if len(buf) == 0:
        return b"\x00TAMPERED"
    flip_idx = len(buf) // 2
    buf[flip_idx] ^= 0xFF
    return bytes(buf)


def erase_region_in_jpeg(raw_bytes: bytes) -> bytes:
    """Visually erase a central rectangular region in a copied JPEG frame for forensic demo.

    Falls back to byte-level mutation if raw_bytes is not a decodable JPEG (e.g. unit tests).
    """
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        return mutate_frame_bytes(raw_bytes)

    h, w = img.shape[:2]
    x1, y1 = int(w * 0.25), int(h * 0.25)
    x2, y2 = int(w * 0.72), int(h * 0.72)

    # Blur + paint over target region to simulate an attacker erasing an object from footage
    roi = img[y1:y2, x1:x2]
    if roi.size > 0:
        blurred = cv2.GaussianBlur(roi, (51, 51), 0)
        img[y1:y2, x1:x2] = (blurred * 0.25).astype(np.uint8)
    cv2.rectangle(img, (x1, y1), (x2, y2), (35, 35, 220), 2)
    cv2.putText(
        img,
        "[ERASED REGION - SIMULATED]",
        (x1 + 8, max(24, y1 + 26)),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (90, 90, 255),
        2,
        cv2.LINE_AA,
    )

    ok, enc = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok or enc is None:
        return mutate_frame_bytes(raw_bytes)
    out = enc.tobytes()
    return out if out != raw_bytes else mutate_frame_bytes(raw_bytes)


def _generate_fake_injected_jpeg(frame_id: int) -> bytes:
    """Create a visibly marked unauthorized JPEG frame for insert_fake_frame simulation."""
    img = np.zeros((360, 640, 3), dtype=np.uint8)
    img[:, :] = (32, 18, 64)
    cv2.rectangle(img, (24, 24), (616, 336), (60, 60, 240), 3)
    cv2.putText(
        img,
        "UNAUTHORIZED INJECTED FRAME",
        (90, 165),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.9,
        (110, 110, 255),
        2,
        cv2.LINE_AA,
    )
    cv2.putText(
        img,
        f"FORGED PAYLOAD // INJECTED AT SEQ #{frame_id}",
        (120, 215),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.6,
        (200, 200, 255),
        1,
        cv2.LINE_AA,
    )
    ok, enc = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok or enc is None:
        return f"FAKE-INJECTED-FRAME-{frame_id}".encode("utf-8")
    return enc.tobytes()


def _find_index_by_frame_id(records: list[dict[str, Any]], frame_id: int) -> int:
    for idx, rec in enumerate(records):
        if int(rec["frame_id"]) == frame_id:
            return idx
    raise KeyError(f"Frame {frame_id} not found in chain records.")


def _reindex_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for idx, rec in enumerate(records):
        rec["sequence_index"] = idx
    return records


def simulate_tamper(
    records: list[dict[str, Any]],
    read_frame_bytes: Callable[[int], Optional[bytes]],
    write_frame_bytes: Callable[[int, bytes], None],
    tamper_type: str,
    target_frame_id: Optional[int] = None,
    swap_with_frame_id: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
    *,
    checkpoints: Optional[list[dict[str, Any]]] = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Apply a controlled tamper attack strictly on a deep copy of records and isolated byte store."""
    if tamper_type not in TAMPER_TYPES:
        raise ValueError(
            f"Unsupported tamper_type '{tamper_type}'. Allowed: {', '.join(TAMPER_TYPES)}"
        )
    if not records:
        raise ValueError("Cannot simulate tamper on an empty chain.")

    mutated = copy.deepcopy(records)
    opts = details or {}

    if target_frame_id is None:
        if tamper_type in ("delete_record", "delete_frames") and len(mutated) == 2:
            target_idx = 0
        else:
            target_idx = len(mutated) // 2
        resolved_target_id = int(mutated[target_idx]["frame_id"])
    else:
        resolved_target_id = int(target_frame_id)
        target_idx = _find_index_by_frame_id(mutated, resolved_target_id)

    affected_frame_ids: list[int] = [resolved_target_id]
    stream_cut = False
    extra_meta: dict[str, Any] = {}
    message: str

    if tamper_type in ("modify_frame_bytes", "erase_object", "pixel_manipulation"):
        original_bytes = read_frame_bytes(resolved_target_id)
        if original_bytes is None:
            raise KeyError(
                f"Original encoded frame bytes not found for frame {resolved_target_id}."
            )
        tampered_bytes = (
            erase_region_in_jpeg(original_bytes)
            if tamper_type in ("erase_object", "pixel_manipulation")
            else mutate_frame_bytes(original_bytes)
        )
        write_frame_bytes(resolved_target_id, tampered_bytes)
        message = (
            f"Manipulated pixel data in isolated copy of frame #{resolved_target_id} "
            "while leaving recorded SHA-256 & chain hashes unchanged."
            if tamper_type in ("erase_object", "pixel_manipulation")
            else f"Modified stored encoded frame bytes for frame #{resolved_target_id} "
            "without updating recorded hashes."
        )

    elif tamper_type == "modify_metadata":
        field = str(opts.get("field", "timestamp"))
        target_rec = mutated[target_idx]
        if field == "timestamp":
            orig_ts = str(target_rec.get("timestamp", ""))
            target_rec["timestamp"] = (
                orig_ts[:-1] + "9Z" if orig_ts.endswith("Z") else orig_ts + "_TAMPERED"
            )
            if target_rec["timestamp"] == orig_ts:
                target_rec["timestamp"] = "1999-01-01T00:00:00.000Z"
        elif field == "frame_hash":
            target_rec["frame_hash"] = _corrupt_hex_hash(str(target_rec["frame_hash"]))
        elif field == "chain_hash":
            target_rec["chain_hash"] = _corrupt_hex_hash(str(target_rec["chain_hash"]))
        elif field == "previous_hash":
            target_rec["previous_hash"] = _corrupt_hex_hash(
                str(target_rec["previous_hash"])
            )
        else:
            target_rec["timestamp"] = "1999-01-01T00:00:00.000Z"
            field = "timestamp"
        message = (
            f"Modified metadata field '{field}' on frame #{resolved_target_id} "
            "without recalculating chain_hash."
        )

    elif tamper_type in ("delete_record", "delete_frames"):
        mutated.pop(target_idx)
        _reindex_records(mutated)
        message = f"Deleted frame #{resolved_target_id} from isolated chain copy."

    elif tamper_type == "insert_fake_frame":
        max_fid = max(int(r["frame_id"]) for r in mutated)
        fake_fid = max_fid + 100
        fake_bytes = _generate_fake_injected_jpeg(fake_fid)
        write_frame_bytes(fake_fid, fake_bytes)
        fake_fh = compute_frame_hash(fake_bytes)
        fake_dhash = compute_dhash(fake_bytes)
        fake_ts = utc_now_iso()
        prev_hash = mutated[target_idx]["chain_hash"]
        fake_ch = compute_fs1_chain_hash(prev_hash, fake_fh, fake_dhash, fake_fid, fake_ts)

        anchor = mutated[target_idx]
        fake_src_seq = (
            int(anchor["source_seq"]) + 100
            if anchor.get("source_seq") is not None
            else None
        )
        fake_src_prev = (
            anchor.get("source_chain_hash") or prev_hash
            if fake_src_seq is not None
            else None
        )
        fake_src_chain = (
            compute_fs1_chain_hash(fake_src_prev, fake_fh, fake_dhash, fake_src_seq, fake_ts)
            if fake_src_seq is not None and fake_src_prev is not None
            else None
        )

        fake_record = {
            "sequence_index": target_idx + 1,
            "frame_id": fake_fid,
            "seq": fake_fid,
            "session_id": anchor.get("session_id", "default"),
            "source_type": "injected_fake",
            "device_id": anchor.get("device_id") or "dev_laptop_webcam",
            "source_id": anchor.get("source_id"),
            "source_seq": fake_src_seq,
            "client_seq": fake_src_seq,
            "timestamp": fake_ts,
            "frame_hash": fake_fh,
            "dhash": fake_dhash,
            "previous_hash": prev_hash,
            "chain_hash": fake_ch,
            "source_previous_hash": fake_src_prev,
            "source_chain_hash": fake_src_chain,
            "ingestion_status": "injected_fake",
            "chain_protocol": "FS1-LINK",
            "checkpoint_id": None,
            "byte_size": len(fake_bytes),
            "encoding": "image/jpeg",
        }
        mutated.insert(target_idx + 1, fake_record)
        _reindex_records(mutated)
        affected_frame_ids = [fake_fid]
        resolved_target_id = fake_fid
        message = (
            f"Inserted unauthorized fake frame #{fake_fid} after frame "
            f"#{records[target_idx]['frame_id']} in isolated chain copy."
        )

    elif tamper_type in ("reorder_records", "swap_frames"):
        if len(mutated) < 2:
            raise ValueError("swap_frames / reorder_records requires at least 2 stored frames.")
        if swap_with_frame_id is None:
            swap_idx = target_idx - 1 if target_idx == len(mutated) - 1 else target_idx + 1
            resolved_swap_id = int(mutated[swap_idx]["frame_id"])
        else:
            resolved_swap_id = int(swap_with_frame_id)
            if resolved_swap_id == resolved_target_id:
                raise ValueError("swap_with_frame_id must differ from target_frame_id.")
            swap_idx = _find_index_by_frame_id(mutated, resolved_swap_id)

        mutated[target_idx], mutated[swap_idx] = mutated[swap_idx], mutated[target_idx]
        _reindex_records(mutated)
        affected_frame_ids = [resolved_target_id, resolved_swap_id]
        message = (
            f"Swapped sequence positions of frame #{resolved_target_id} and "
            f"frame #{resolved_swap_id}."
        )

    elif tamper_type == "replay_old_footage":
        # Replay target frame with a stale session_id appended to the tail of the stream
        replayed = copy.deepcopy(mutated[target_idx])
        replayed["session_id"] = "replayed_old_session_20250101"
        replayed["sequence_index"] = len(mutated)
        mutated.append(replayed)
        _reindex_records(mutated)
        affected_frame_ids = [resolved_target_id]
        message = (
            f"Replayed old footage (frame #{resolved_target_id}) carrying stale session_id "
            "'replayed_old_session_20250101' into the current session stream."
        )

    elif tamper_type == "chain_alteration":
        field = str(opts.get("field", "chain_hash"))
        target_rec = mutated[target_idx]
        if field == "previous_hash":
            target_rec["previous_hash"] = _corrupt_hex_hash(str(target_rec["previous_hash"]))
            if target_rec.get("source_previous_hash"):
                target_rec["source_previous_hash"] = _corrupt_hex_hash(
                    str(target_rec["source_previous_hash"])
                )
        else:
            field = "chain_hash"
            target_rec["chain_hash"] = _corrupt_hex_hash(str(target_rec["chain_hash"]))
            if target_rec.get("source_chain_hash"):
                target_rec["source_chain_hash"] = _corrupt_hex_hash(
                    str(target_rec["source_chain_hash"])
                )
        message = (
            f"Modified '{field}' hash link on frame #{resolved_target_id} in isolated copy "
            "without altering image bytes or updating downstream links."
        )

    elif tamper_type == "checkpoint_alteration":
        mutated_cps = copy.deepcopy(checkpoints or [])
        if not mutated_cps:
            raise ValueError(
                "Signed checkpoint data alteration requires at least 1 Ed25519 signed checkpoint "
                "(capture or extract at least 15 frames first)."
            )
        req_cp_num = opts.get("checkpoint_number")
        target_cp = None
        if req_cp_num is not None:
            for cp in mutated_cps:
                if int(cp["checkpoint_number"]) == int(req_cp_num):
                    target_cp = cp
                    break
        if target_cp is None:
            for cp in mutated_cps:
                if int(cp["start_frame_id"]) <= resolved_target_id <= int(cp["end_frame_id"]):
                    target_cp = cp
                    break
        if target_cp is None:
            target_cp = mutated_cps[-1]

        original_cp = copy.deepcopy(target_cp)
        cp_field = str(opts.get("field", "chain_head"))
        if cp_field == "signature_hex":
            sig = str(target_cp.get("signature_hex", ""))
            target_cp["signature_hex"] = (("1" if not sig.startswith("1") else "2") + sig[1:]) if sig else "0" * 128
        else:
            cp_field = "chain_head"
            target_cp["chain_head"] = _corrupt_hex_hash(str(target_cp.get("chain_head", "")))

        end_fid = int(target_cp["end_frame_id"])
        # Keep resolved_target_id on an existing frame in mutated if available, else end_fid
        try:
            _find_index_by_frame_id(mutated, end_fid)
            resolved_target_id = end_fid
        except KeyError:
            pass
        affected_frame_ids = [resolved_target_id]
        extra_meta["mutated_checkpoints"] = mutated_cps
        extra_meta["original_checkpoint"] = original_cp
        extra_meta["altered_checkpoint"] = copy.deepcopy(target_cp)
        extra_meta["altered_checkpoint_number"] = int(target_cp["checkpoint_number"])
        extra_meta["altered_checkpoint_field"] = cp_field
        message = (
            f"Altered signed Checkpoint #{target_cp['checkpoint_number']} ({cp_field}) on isolated "
            f"checkpoint copy (frames {target_cp['start_frame_id']}-{target_cp['end_frame_id']}); "
            "Ed25519 signature verification and checkpoint chain binding are invalidated."
        )

    elif tamper_type == "smart_chain_forgery":
        # Modify target frame pixels AND recompute EVERY subsequent hash link in the isolated chain!
        # The chain looks internally consistent, EXCEPT it no longer matches the Ed25519 signed checkpoint!
        original_bytes = read_frame_bytes(resolved_target_id)
        if original_bytes is None:
            raise KeyError(
                f"Original encoded frame bytes not found for frame {resolved_target_id}."
            )
        forged_bytes = erase_region_in_jpeg(original_bytes)
        write_frame_bytes(resolved_target_id, forged_bytes)

        recomputed_ids: list[int] = []
        for idx in range(target_idx, len(mutated)):
            rec = mutated[idx]
            fid = int(rec["frame_id"])
            raw = forged_bytes if idx == target_idx else read_frame_bytes(fid)
            if raw is None:
                continue
            new_fh = compute_frame_hash(raw)
            new_dhash = compute_dhash(raw) if rec.get("dhash") is not None else None
            new_prev = (
                str(rec.get("previous_hash") or GENESIS_HASH)
                if idx == 0
                else str(mutated[idx - 1]["chain_hash"])
            )
            if new_dhash is not None and rec.get("chain_protocol", "FS1-LINK") == "FS1-LINK":
                new_ch = compute_fs1_chain_hash(
                    new_prev, new_fh, new_dhash, fid, str(rec["timestamp"])
                )
            else:
                new_ch = compute_chain_hash(fid, str(rec["timestamp"]), new_fh, new_prev)

            rec["frame_hash"] = new_fh
            if new_dhash is not None:
                rec["dhash"] = new_dhash
            rec["previous_hash"] = new_prev
            rec["chain_hash"] = new_ch
            if rec.get("source_chain_hash") is not None:
                src_seq = int(rec.get("source_seq") or (idx + 1))
                src_prev = (
                    str(rec.get("source_previous_hash") or GENESIS_HASH)
                    if idx == 0
                    else str(mutated[idx - 1].get("source_chain_hash") or GENESIS_HASH)
                )
                src_dhash = new_dhash or compute_dhash(raw)
                rec["source_previous_hash"] = src_prev
                rec["source_chain_hash"] = compute_fs1_chain_hash(
                    src_prev, new_fh, src_dhash, src_seq, str(rec["timestamp"])
                )
            rec["byte_size"] = len(raw)
            recomputed_ids.append(fid)

        affected_frame_ids = recomputed_ids or [resolved_target_id]
        message = (
            f"Smart chain forgery: altered frame #{resolved_target_id} and recomputed "
            f"{len(affected_frame_ids)} downstream FS1-LINK chain hashes while retaining "
            "the producer's original Ed25519 signed checkpoint."
        )

    elif tamper_type == "cut_video_stream":
        stream_cut = True
        last_fid = int(mutated[-1]["frame_id"])
        resolved_target_id = last_fid
        affected_frame_ids = [last_fid]
        message = (
            f"Simulated abrupt video stream cut after frame #{last_fid} "
            "(heartbeat timeout without signed stop signal)."
        )

    elif tamper_type == "break_link":
        field = str(opts.get("field", "previous_hash"))
        target_rec = mutated[target_idx]
        if field == "chain_hash":
            target_rec["chain_hash"] = _corrupt_hex_hash(str(target_rec["chain_hash"]))
        else:
            field = "previous_hash"
            target_rec["previous_hash"] = _corrupt_hex_hash(
                str(target_rec["previous_hash"])
            )
        message = f"Corrupted '{field}' link on frame #{resolved_target_id}."

    tamper_metadata = {
        "tamper_id": _next_tamper_id(),
        "tamper_type": tamper_type,
        "target_frame_id": resolved_target_id,
        "affected_frame_ids": affected_frame_ids,
        "applied_at": utc_now_iso(),
        "stream_cut": stream_cut,
        "message": message,
        **extra_meta,
    }
    return mutated, tamper_metadata


class IsolatedTamperSimulator:
    """Non-destructive isolated tamper simulation sandbox."""

    def __init__(
        self,
        records: list[dict[str, Any]],
        frame_bytes_source: dict[int, bytes] | Callable[[int], Optional[bytes]],
        *,
        checkpoints: Optional[list[dict[str, Any]]] = None,
        public_key_pem: Optional[str] = None,
        genesis_hash: str = GENESIS_HASH,
    ) -> None:
        self._genesis_hash = genesis_hash
        self._original_records: list[dict[str, Any]] = copy.deepcopy(records)
        self._original_checkpoints: list[dict[str, Any]] = copy.deepcopy(checkpoints or [])
        self._public_key_pem = public_key_pem
        self._original_frames: dict[int, bytes] = {}

        if isinstance(frame_bytes_source, dict):
            for fid, raw in frame_bytes_source.items():
                self._original_frames[int(fid)] = bytes(raw)
        else:
            for rec in self._original_records:
                fid = int(rec["frame_id"])
                raw = frame_bytes_source(fid)
                if raw is not None:
                    self._original_frames[fid] = bytes(raw)

        self._working_records: list[dict[str, Any]] = copy.deepcopy(self._original_records)
        self._working_frames: dict[int, bytes] = dict(self._original_frames)
        self._working_checkpoints: list[dict[str, Any]] = copy.deepcopy(self._original_checkpoints)
        self._stream_cut: bool = False
        self._tamper_history: list[dict[str, Any]] = []

    @property
    def working_records(self) -> list[dict[str, Any]]:
        return copy.deepcopy(self._working_records)

    @property
    def working_checkpoints(self) -> list[dict[str, Any]]:
        return copy.deepcopy(self._working_checkpoints)

    @property
    def tamper_history(self) -> list[dict[str, Any]]:
        return copy.deepcopy(self._tamper_history)

    @property
    def is_tampered(self) -> bool:
        return len(self._tamper_history) > 0

    def _read_working_bytes(self, frame_id: int) -> Optional[bytes]:
        return self._working_frames.get(int(frame_id))

    def _write_working_bytes(self, frame_id: int, data: bytes) -> None:
        self._working_frames[int(frame_id)] = bytes(data)

    def verify(
        self,
        *,
        start_frame_id: Optional[int] = None,
        end_frame_id: Optional[int] = None,
    ) -> dict[str, Any]:
        return verify_chain(
            self._working_records,
            self._read_working_bytes,
            start_frame_id=start_frame_id,
            end_frame_id=end_frame_id,
            genesis_hash=self._genesis_hash,
            checkpoints=self._working_checkpoints or None,
            public_key_pem=self._public_key_pem,
            stream_cut_detected=self._stream_cut,
        )

    def simulate(
        self,
        tamper_type: str = "erase_object",
        *,
        target_frame_id: Optional[int] = None,
        swap_with_frame_id: Optional[int] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        mutated_records, meta = simulate_tamper(
            self._working_records,
            self._read_working_bytes,
            self._write_working_bytes,
            tamper_type=tamper_type,
            target_frame_id=target_frame_id,
            swap_with_frame_id=swap_with_frame_id,
            details=details,
            checkpoints=self._working_checkpoints,
        )
        self._working_records = mutated_records
        if "mutated_checkpoints" in meta:
            self._working_checkpoints = meta.pop("mutated_checkpoints")
        if meta.get("stream_cut"):
            self._stream_cut = True
        self._tamper_history.append(meta)

        report = self.verify()
        return {
            **meta,
            "snapshot_available": True,
            "first_compromised_frame_id": report["first_compromised_frame_id"],
            "verification": report,
        }

    def simulate_frame_tamper(
        self,
        target_frame_id: Optional[int] = None,
    ) -> dict[str, Any]:
        """Convenience method to simulate modifying frame bytes on a stored frame."""
        return self.simulate("modify_frame_bytes", target_frame_id=target_frame_id)

    def reset(self) -> dict[str, Any]:
        was_tampered = self.is_tampered
        self._working_records = copy.deepcopy(self._original_records)
        self._working_frames = dict(self._original_frames)
        self._working_checkpoints = copy.deepcopy(self._original_checkpoints)
        self._stream_cut = False
        self._tamper_history.clear()

        report = self.verify()
        return {
            "reset_mode": "restore_snapshot" if was_tampered else "noop",
            "restored_records": len(self._working_records),
            "reset_at": utc_now_iso(),
            "integrity_status": report["status"],
            "message": (
                "Restored isolated test copy to original clean state."
                if was_tampered
                else "Isolated test copy was already clean."
            ),
            "verification": report,
        }


def run_isolated_simulation(
    records: list[dict[str, Any]],
    frame_bytes_source: dict[int, bytes] | Callable[[int], Optional[bytes]],
    tamper_type: str = "modify_frame_bytes",
    *,
    target_frame_id: Optional[int] = None,
    swap_with_frame_id: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
    genesis_hash: str = GENESIS_HASH,
) -> tuple[IsolatedTamperSimulator, dict[str, Any]]:
    """Create an isolated simulation sandbox, apply tamper mutation, and run verification.

    Original production records and frame bytes are guaranteed to remain untouched.
    """
    sim = IsolatedTamperSimulator(records, frame_bytes_source, genesis_hash=genesis_hash)
    report = sim.simulate(
        tamper_type=tamper_type,
        target_frame_id=target_frame_id,
        swap_with_frame_id=swap_with_frame_id,
        details=details,
    )
    return sim, report


__all__ = [
    "FRAMSEAL_ATTACK_SCENARIOS",
    "IsolatedTamperSimulator",
    "LEGACY_TAMPER_TYPES",
    "TAMPER_TYPES",
    "erase_region_in_jpeg",
    "mutate_frame_bytes",
    "run_isolated_simulation",
    "simulate_tamper",
]
