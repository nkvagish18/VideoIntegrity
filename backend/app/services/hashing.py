"""Deterministic SHA-256, perceptual dHash, and FrameSeal FS1-LINK hash-chain utilities.

FrameSeal FS1-LINK Chain Hash Specification:
    frame_hash = SHA256(actual_encoded_jpeg_bytes)          # 64-char lowercase hex
    dhash      = 64-bit horizontal difference hash          # 16-char lowercase hex
    payload    = f"FS1-LINK|{prev_chain_hash}|{frame_hash}|{dhash}|{seq}|{timestamp}".encode("utf-8")
    chain_hash = SHA256(payload).hexdigest()                # 64-char lowercase hex

Legacy canonical JSON helpers are retained for backward compatibility with existing tests.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Optional

import cv2
import numpy as np

from app.config import CHAIN_PROTOCOL, DEFAULT_ENCODING, GENESIS_HASH


def utc_now_iso() -> str:
    """Return current UTC timestamp formatted as YYYY-MM-DDTHH:MM:SS.mmmZ."""
    now = datetime.now(timezone.utc)
    ms = now.microsecond // 1000
    return now.strftime(f"%Y-%m-%dT%H:%M:%S.{ms:03d}Z")


def compute_frame_hash(frame_bytes: bytes) -> str:
    """Compute lowercase 64-char SHA-256 hex digest from actual encoded frame bytes."""
    if not isinstance(frame_bytes, (bytes, bytearray, memoryview)):
        raise TypeError("frame_bytes must be a bytes-like object.")
    raw = bytes(frame_bytes)
    if len(raw) == 0:
        raise ValueError("frame_bytes must not be empty.")
    return hashlib.sha256(raw).hexdigest()


def compute_dhash(frame_bytes: bytes) -> str:
    """Compute deterministic 64-bit perceptual difference hash (16-char lowercase hex).

    Decodes the JPEG frame into grayscale, resizes to 9x8, and compares horizontally
    adjacent pixels (col[x+1] > col[x]) to produce 64 bits.
    For non-image raw byte payloads (e.g. unit test fixtures), uses a deterministic
    16-hex SHA-256 fallback.
    """
    if not isinstance(frame_bytes, (bytes, bytearray, memoryview)):
        raise TypeError("frame_bytes must be a bytes-like object.")
    raw = bytes(frame_bytes)
    if len(raw) == 0:
        raise ValueError("frame_bytes must not be empty.")

    arr = np.frombuffer(raw, dtype=np.uint8)
    gray = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    if gray is None or gray.size == 0:
        return hashlib.sha256(b"FS1-DHASH-FALLBACK|" + raw).hexdigest()[:16]

    resized = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = 0
    for val in diff.flatten():
        bits = (bits << 1) | int(bool(val))
    return f"{bits:016x}"


def dhash_hamming_distance(dhash_a: Optional[str], dhash_b: Optional[str]) -> Optional[int]:
    """Return Hamming distance (0..64) between two 16-char hex dHash values."""
    if not dhash_a or not dhash_b or len(dhash_a) != 16 or len(dhash_b) != 16:
        return None
    try:
        return (int(dhash_a, 16) ^ int(dhash_b, 16)).bit_count()
    except ValueError:
        return None


def serialize_fs1_link(
    prev_chain_hash: str,
    frame_hash: str,
    dhash: str,
    seq: int,
    timestamp: str,
) -> bytes:
    """Deterministic UTF-8 byte serialization for FrameSeal FS1-LINK chain hash."""
    if not isinstance(prev_chain_hash, str) or len(prev_chain_hash) != 64:
        raise ValueError("prev_chain_hash must be a 64-character hex string.")
    if not isinstance(frame_hash, str) or len(frame_hash) != 64:
        raise ValueError("frame_hash must be a 64-character hex string.")
    if not isinstance(dhash, str) or len(dhash) != 16:
        raise ValueError("dhash must be a 16-character hex string.")
    if not isinstance(seq, int) or isinstance(seq, bool) or seq < 1:
        raise ValueError("seq must be a positive integer.")
    if not isinstance(timestamp, str) or not timestamp:
        raise ValueError("timestamp must be a non-empty string.")

    return f"FS1-LINK|{prev_chain_hash}|{frame_hash}|{dhash}|{seq}|{timestamp}".encode(
        "utf-8"
    )


def compute_fs1_chain_hash(
    prev_chain_hash: str,
    frame_hash: str,
    dhash: str,
    seq: int,
    timestamp: str,
) -> str:
    """Compute SHA-256 chain hash over FrameSeal FS1-LINK deterministic serialization."""
    return hashlib.sha256(
        serialize_fs1_link(prev_chain_hash, frame_hash, dhash, seq, timestamp)
    ).hexdigest()


def canonical_json(
    frame_id: int,
    timestamp: str,
    frame_hash: str,
    previous_hash: str,
) -> bytes:
    """Serialize legacy canonical JSON chain payload (backward compatibility)."""
    if not isinstance(frame_id, int) or isinstance(frame_id, bool) or frame_id < 1:
        raise ValueError("frame_id must be a positive integer.")
    if not isinstance(timestamp, str) or not timestamp:
        raise ValueError("timestamp must be a non-empty string.")
    if not isinstance(frame_hash, str) or len(frame_hash) != 64:
        raise ValueError("frame_hash must be a 64-character hex string.")
    if not isinstance(previous_hash, str) or len(previous_hash) != 64:
        raise ValueError("previous_hash must be a 64-character hex string.")

    payload = {
        "frame_id": frame_id,
        "timestamp": timestamp,
        "frame_hash": frame_hash,
        "previous_hash": previous_hash,
    }
    return json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


def compute_chain_hash(
    frame_id: int,
    timestamp: str,
    frame_hash: str,
    previous_hash: str,
    *,
    dhash: Optional[str] = None,
) -> str:
    """Compute chain hash: uses FrameSeal FS1-LINK when dhash is provided, else canonical JSON."""
    if dhash is not None:
        return compute_fs1_chain_hash(
            prev_chain_hash=previous_hash,
            frame_hash=frame_hash,
            dhash=dhash,
            seq=frame_id,
            timestamp=timestamp,
        )
    return hashlib.sha256(
        canonical_json(frame_id, timestamp, frame_hash, previous_hash)
    ).hexdigest()


def build_chain_record(
    *,
    sequence_index: int,
    frame_id: int,
    timestamp: str,
    frame_bytes: bytes,
    previous_hash: str,
    session_id: str = "default",
    source_type: str = "webcam",
    encoding: str = DEFAULT_ENCODING,
    use_fs1_link: bool = True,
) -> dict[str, Any]:
    """Build a complete FrameSeal ChainRecord dictionary from actual encoded frame bytes."""
    frame_hash = compute_frame_hash(frame_bytes)
    dhash = compute_dhash(frame_bytes)
    if use_fs1_link:
        chain_hash = compute_fs1_chain_hash(
            prev_chain_hash=previous_hash,
            frame_hash=frame_hash,
            dhash=dhash,
            seq=frame_id,
            timestamp=timestamp,
        )
        protocol = CHAIN_PROTOCOL
    else:
        chain_hash = compute_chain_hash(
            frame_id=frame_id,
            timestamp=timestamp,
            frame_hash=frame_hash,
            previous_hash=previous_hash,
        )
        protocol = "CANONICAL-JSON-V1"

    return {
        "sequence_index": sequence_index,
        "frame_id": frame_id,
        "seq": frame_id,
        "session_id": session_id,
        "source_type": source_type,
        "timestamp": timestamp,
        "frame_hash": frame_hash,
        "dhash": dhash,
        "previous_hash": previous_hash,
        "chain_hash": chain_hash,
        "chain_protocol": protocol,
        "byte_size": len(frame_bytes),
        "encoding": encoding,
    }


__all__ = [
    "CHAIN_PROTOCOL",
    "GENESIS_HASH",
    "build_chain_record",
    "canonical_json",
    "compute_chain_hash",
    "compute_dhash",
    "compute_frame_hash",
    "compute_fs1_chain_hash",
    "dhash_hamming_distance",
    "serialize_fs1_link",
    "utc_now_iso",
]
