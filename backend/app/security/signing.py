"""Producer-side Ed25519 signing and Verifier-side public-key verification for FrameSeal.

Security boundaries:
- Private Ed25519 key is generated once, persisted on disk under KEYS_DIR, and NEVER
  exposed through any REST endpoint, WebSocket message, or browser payload.
- Verifier operations accept ONLY the public key (Ed25519PublicKey / PEM).
- Signature validity proves authenticity relative to the trusted producer public key.
"""

from __future__ import annotations

import hashlib
import os
import threading
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from app.config import KEYS_DIR
from app.services.hashing import utc_now_iso

PRIVATE_KEY_FILENAME = "producer_ed25519.pem"
PUBLIC_KEY_FILENAME = "producer_ed25519.pub.pem"


def serialize_checkpoint_payload(
    *,
    checkpoint_number: int,
    session_id: str,
    start_frame_id: int,
    end_frame_id: int,
    chain_head: str,
    created_at: str,
) -> bytes:
    """Deterministic UTF-8 byte message signed by Ed25519 for each checkpoint."""
    return (
        f"FS1-CHECKPOINT|{int(checkpoint_number)}|{session_id}|"
        f"{int(start_frame_id)}|{int(end_frame_id)}|{chain_head}|{created_at}"
    ).encode("utf-8")


def public_key_fingerprint(public_key: Ed25519PublicKey) -> str:
    """Return SHA-256 hex fingerprint of raw 32-byte Ed25519 public key."""
    raw_pub = public_key.public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return hashlib.sha256(raw_pub).hexdigest()


def verify_checkpoint_signature_with_public_key(
    checkpoint: dict[str, Any],
    public_key_pem: str,
) -> tuple[bool, str]:
    """Verifier-side Ed25519 signature validation using ONLY the trusted public key."""
    try:
        pub = serialization.load_pem_public_key(public_key_pem.encode("utf-8"))
        if not isinstance(pub, Ed25519PublicKey):
            return False, "Loaded key is not an Ed25519 public key."
    except Exception as exc:
        return False, f"Invalid Ed25519 public key PEM: {exc}"

    sig_hex = checkpoint.get("signature_hex")
    if not isinstance(sig_hex, str) or len(sig_hex) != 128:
        return False, "Checkpoint signature is missing or malformed (expected 128-char hex)."

    try:
        sig_bytes = bytes.fromhex(sig_hex)
    except ValueError:
        return False, "Checkpoint signature is not valid hexadecimal."

    expected_fp = public_key_fingerprint(pub)
    stored_fp = checkpoint.get("public_key_fingerprint")
    if stored_fp and stored_fp != expected_fp:
        return False, (
            f"Checkpoint public key fingerprint mismatch (expected {expected_fp[:16]}..., "
            f"got {str(stored_fp)[:16]}...)."
        )

    payload = serialize_checkpoint_payload(
        checkpoint_number=int(checkpoint["checkpoint_number"]),
        session_id=str(checkpoint["session_id"]),
        start_frame_id=int(checkpoint["start_frame_id"]),
        end_frame_id=int(checkpoint["end_frame_id"]),
        chain_head=str(checkpoint["chain_head"]),
        created_at=str(checkpoint["created_at"]),
    )
    try:
        pub.verify(sig_bytes, payload)
        return True, "Ed25519 signature verified against trusted producer public key."
    except InvalidSignature:
        return False, "Ed25519 signature verification FAILED (invalid signature or altered payload)."
    except Exception as exc:
        return False, f"Ed25519 verification error: {exc}"


class ProducerSigner:
    """Persistent Producer-side Ed25519 keypair manager.

    Private key remains strictly inside this producer component and on disk.
    Only public key metadata is exported to the verifier and dashboard.
    """

    def __init__(self, keys_dir: Path | str = KEYS_DIR) -> None:
        self.keys_dir = Path(keys_dir)
        self._lock = threading.RLock()
        self._private_key: Ed25519PrivateKey
        self._public_key: Ed25519PublicKey
        self._public_key_pem: str
        self._public_key_hex: str
        self._fingerprint: str
        self._load_or_create_keypair()

    def _load_or_create_keypair(self) -> None:
        with self._lock:
            self.keys_dir.mkdir(parents=True, exist_ok=True)
            priv_path = self.keys_dir / PRIVATE_KEY_FILENAME
            pub_path = self.keys_dir / PUBLIC_KEY_FILENAME

            if priv_path.is_file():
                priv_bytes = priv_path.read_bytes()
                loaded = serialization.load_pem_private_key(priv_bytes, password=None)
                if not isinstance(loaded, Ed25519PrivateKey):
                    raise RuntimeError("Persisted producer key is not an Ed25519 private key.")
                self._private_key = loaded
            else:
                self._private_key = Ed25519PrivateKey.generate()
                priv_pem = self._private_key.private_bytes(
                    encoding=serialization.Encoding.PEM,
                    format=serialization.PrivateFormat.PKCS8,
                    encryption_algorithm=serialization.NoEncryption(),
                )
                priv_path.write_bytes(priv_pem)
                try:
                    os.chmod(priv_path, 0o600)
                except OSError:
                    pass

            self._public_key = self._private_key.public_key()
            pub_pem_bytes = self._public_key.public_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PublicFormat.SubjectPublicKeyInfo,
            )
            if not pub_path.is_file() or pub_path.read_bytes() != pub_pem_bytes:
                pub_path.write_bytes(pub_pem_bytes)

            self._public_key_pem = pub_pem_bytes.decode("utf-8")
            self._public_key_hex = self._public_key.public_bytes(
                encoding=serialization.Encoding.Raw,
                format=serialization.PublicFormat.Raw,
            ).hex()
            self._fingerprint = public_key_fingerprint(self._public_key)

    def get_public_identity(self) -> dict[str, Any]:
        """Return safe public-key identity metadata (NEVER includes private key)."""
        return {
            "algorithm": "Ed25519",
            "key_id": self._fingerprint[:16],
            "public_key_fingerprint": self._fingerprint,
            "public_key_hex": self._public_key_hex,
            "public_key_pem": self._public_key_pem,
            "key_storage": "Persistent local producer keystore (private key isolated producer-side)",
            "trust_note": (
                "A valid Ed25519 signature establishes authenticity only relative to "
                "this trusted producer public key."
            ),
        }

    def sign_checkpoint(
        self,
        *,
        checkpoint_number: int,
        session_id: str,
        start_frame_id: int,
        end_frame_id: int,
        chain_head: str,
    ) -> dict[str, Any]:
        """Sign a checkpoint chain head with the producer's Ed25519 private key."""
        with self._lock:
            created_at = utc_now_iso()
            payload = serialize_checkpoint_payload(
                checkpoint_number=checkpoint_number,
                session_id=session_id,
                start_frame_id=start_frame_id,
                end_frame_id=end_frame_id,
                chain_head=chain_head,
                created_at=created_at,
            )
            signature_bytes = self._private_key.sign(payload)
            return {
                "checkpoint_number": int(checkpoint_number),
                "session_id": str(session_id),
                "start_frame_id": int(start_frame_id),
                "end_frame_id": int(end_frame_id),
                "chain_head": str(chain_head),
                "algorithm": "Ed25519",
                "public_key_fingerprint": self._fingerprint,
                "signature_hex": signature_bytes.hex(),
                "created_at": created_at,
            }


__all__ = [
    "ProducerSigner",
    "public_key_fingerprint",
    "serialize_checkpoint_payload",
    "verify_checkpoint_signature_with_public_key",
]
