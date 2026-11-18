"""Security verification, Ed25519 signing, and tamper simulation package."""

from .signing import (
    ProducerSigner,
    public_key_fingerprint,
    serialize_checkpoint_payload,
    verify_checkpoint_signature_with_public_key,
)
from .tamper import (
    FRAMSEAL_ATTACK_SCENARIOS,
    IsolatedTamperSimulator,
    LEGACY_TAMPER_TYPES,
    TAMPER_TYPES,
    erase_region_in_jpeg,
    mutate_frame_bytes,
    simulate_tamper,
)
from .verification import (
    GENESIS_HASH,
    canonical_json,
    compute_chain_hash,
    compute_dhash,
    compute_frame_hash,
    compute_fs1_chain_hash,
    verify_chain,
    verify_checkpoints,
)

__all__ = [
    "FRAMSEAL_ATTACK_SCENARIOS",
    "GENESIS_HASH",
    "IsolatedTamperSimulator",
    "LEGACY_TAMPER_TYPES",
    "ProducerSigner",
    "TAMPER_TYPES",
    "canonical_json",
    "compute_chain_hash",
    "compute_dhash",
    "compute_frame_hash",
    "compute_fs1_chain_hash",
    "erase_region_in_jpeg",
    "mutate_frame_bytes",
    "public_key_fingerprint",
    "serialize_checkpoint_payload",
    "simulate_tamper",
    "verify_chain",
    "verify_checkpoint_signature_with_public_key",
    "verify_checkpoints",
]
