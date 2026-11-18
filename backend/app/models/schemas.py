"""Pydantic models and enums for FrameSeal (backward-compatible with API_CONTRACT.md v1.0.0)."""

from __future__ import annotations

from enum import Enum
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field


class StreamState(str, Enum):
    IDLE = "IDLE"
    RUNNING = "RUNNING"
    ERROR = "ERROR"
    CUT = "CUT"


class StreamSource(str, Enum):
    SYNTHETIC = "synthetic"
    WEBCAM = "webcam"
    FILE = "file"
    UPLOAD = "upload"


class IntegrityStatus(str, Enum):
    INTACT = "INTACT"
    COMPROMISED = "COMPROMISED"
    EMPTY = "EMPTY"


class TamperType(str, Enum):
    # FrameSeal 7 presentation attack scenarios
    ERASE_OBJECT = "erase_object"
    DELETE_FRAMES = "delete_frames"
    INSERT_FAKE_FRAME = "insert_fake_frame"
    SWAP_FRAMES = "swap_frames"
    REPLAY_OLD_FOOTAGE = "replay_old_footage"
    SMART_CHAIN_FORGERY = "smart_chain_forgery"
    CUT_VIDEO_STREAM = "cut_video_stream"
    # Legacy v1.0.0 API_CONTRACT aliases (preserved for full backward compatibility)
    MODIFY_FRAME_BYTES = "modify_frame_bytes"
    MODIFY_METADATA = "modify_metadata"
    DELETE_RECORD = "delete_record"
    REORDER_RECORDS = "reorder_records"
    BREAK_LINK = "break_link"


class ViolationType(str, Enum):
    MISSING_FRAME_BYTES = "MISSING_FRAME_BYTES"
    FRAME_HASH_MISMATCH = "FRAME_HASH_MISMATCH"
    DHASH_MISMATCH = "DHASH_MISMATCH"
    CHAIN_HASH_MISMATCH = "CHAIN_HASH_MISMATCH"
    INVALID_GENESIS_LINK = "INVALID_GENESIS_LINK"
    BROKEN_PREVIOUS_LINK = "BROKEN_PREVIOUS_LINK"
    DELETED_RECORD = "DELETED_RECORD"
    REORDERED_RECORD = "REORDERED_RECORD"
    INSERTED_FAKE_FRAME = "INSERTED_FAKE_FRAME"
    REPLAY_ATTACK_DETECTED = "REPLAY_ATTACK_DETECTED"
    CHECKPOINT_SIGNATURE_INVALID = "CHECKPOINT_SIGNATURE_INVALID"
    SMART_CHAIN_FORGERY = "SMART_CHAIN_FORGERY"
    STREAM_CUT_DETECTED = "STREAM_CUT_DETECTED"


class AlertSeverity(str, Enum):
    CRITICAL = "CRITICAL"
    WARNING = "WARNING"


class AssessmentCategory(str, Enum):
    MATCHES_TRUSTED_REFERENCE = "MATCHES TRUSTED REFERENCE"
    INTEGRITY_MISMATCH_DETECTED = "INTEGRITY MISMATCH DETECTED"
    UNVERIFIABLE_NO_TRUSTED_REFERENCE = "UNVERIFIABLE – NO TRUSTED REFERENCE"
    FORENSIC_INDICATORS_REQUIRE_REVIEW = "FORENSIC INDICATORS REQUIRE REVIEW"


class VerificationVerdict(str, Enum):
    INTEGRITY_VERIFIED = "INTEGRITY_VERIFIED"
    TAMPERING_DETECTED = "TAMPERING_DETECTED"
    AUTHENTICITY_UNVERIFIED = "AUTHENTICITY_UNVERIFIED"


class AnalyzeVideoMode(str, Enum):
    VERIFY_REFERENCE = "verify_reference"
    CREATE_BASELINE = "create_baseline"
    INSPECT_UNREFERENCED = "inspect_unreferenced"


class APIError(Exception):
    """Structured API error rendered according to Section 7 of API_CONTRACT.md."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details if details is not None else {}


class ErrorDetail(BaseModel):
    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    error: ErrorDetail


class ChainRecord(BaseModel):
    sequence_index: int = Field(..., ge=0)
    frame_id: int = Field(..., ge=1)
    seq: Optional[int] = None
    session_id: str = "default"
    source_type: str = "webcam"
    timestamp: str
    frame_hash: str
    dhash: Optional[str] = None
    previous_hash: str
    chain_hash: str
    chain_protocol: str = "FS1-LINK"
    checkpoint_id: Optional[int] = None
    byte_size: int = Field(..., ge=0)
    encoding: str = "image/jpeg"


class FrameItem(ChainRecord):
    image_base64: Optional[str] = None


class SignedCheckpoint(BaseModel):
    checkpoint_number: int = Field(..., ge=1)
    session_id: str
    start_frame_id: int
    end_frame_id: int
    chain_head: str
    algorithm: str = "Ed25519"
    public_key_fingerprint: str
    signature_hex: str
    created_at: str
    signature_valid: Optional[bool] = None
    chain_consistent: Optional[bool] = None
    verified_at: Optional[str] = None
    status_message: Optional[str] = None


class VerificationViolation(BaseModel):
    sequence_index: int
    frame_id: int
    violation_type: str
    message: str
    expected: Optional[str] = None
    actual: Optional[str] = None


class VerificationReport(BaseModel):
    verification_id: str
    verified_at: str
    status: IntegrityStatus
    is_valid: bool
    total_records: int
    valid_records: int
    compromised_records: int
    first_compromised_frame_id: Optional[int] = None
    genesis_hash: str
    duration_ms: float
    chain_consistent: bool = True
    signatures_valid: bool = True
    checkpoints_verified: int = 0
    checkpoint_results: list[dict[str, Any]] = Field(default_factory=list)
    public_key_fingerprint: Optional[str] = None
    trust_note: str = (
        "A valid Ed25519 signature establishes authenticity only relative to "
        "the trusted producer public key."
    )
    violations: list[VerificationViolation] = Field(default_factory=list)


class StreamStartRequest(BaseModel):
    source: str = "webcam"
    fps: float = Field(default=2.0, ge=0.5, le=15.0)
    device_index: int = Field(default=0, ge=0)
    file_path: Optional[str] = None
    reset_existing: bool = False
    jpeg_quality: int = Field(default=85, ge=30, le=95)


class StreamStartResponse(BaseModel):
    status: StreamState
    stream_id: str
    source: StreamSource
    fps: float
    started_at: str
    frames_captured: int
    message: str


class StreamStopResponse(BaseModel):
    status: StreamState
    stream_id: str
    stopped_at: str
    frames_captured: int
    message: str


class StreamStatusResponse(BaseModel):
    status: StreamState
    stream_id: Optional[str] = None
    source: Optional[StreamSource] = None
    fps: Optional[float] = None
    started_at: Optional[str] = None
    stopped_at: Optional[str] = None
    frames_captured: int
    valid_records: int = 0
    compromised_records: int = 0
    latest_frame_id: Optional[int] = None
    latest_chain_hash: Optional[str] = None
    integrity_status: IntegrityStatus
    tamper_active: bool
    active_tamper_count: int
    checkpoints_count: int = 0
    checkpoint_interval: int = 15
    heartbeat_ok: bool = True
    last_heartbeat_at: Optional[str] = None
    incidents_count: int = 0
    public_key_fingerprint: Optional[str] = None
    connected_ws_clients: int


class FramesListResponse(BaseModel):
    total: int
    limit: int
    offset: int
    frames: list[FrameItem]


class ChainListResponse(BaseModel):
    genesis_hash: str
    chain_protocol: str = "FS1-LINK"
    total_records: int
    limit: int
    offset: int
    integrity_status: IntegrityStatus
    latest_chain_hash: Optional[str] = None
    records: list[ChainRecord]


class VerifyRequest(BaseModel):
    start_frame_id: Optional[int] = Field(default=None, ge=1)
    end_frame_id: Optional[int] = Field(default=None, ge=1)


class TamperSimulateRequest(BaseModel):
    tamper_type: str
    target_frame_id: Optional[int] = Field(default=None, ge=1)
    swap_with_frame_id: Optional[int] = Field(default=None, ge=1)
    details: dict[str, Any] = Field(default_factory=dict)


class TamperSimulateResponse(BaseModel):
    tamper_id: str
    tamper_type: TamperType
    target_frame_id: int
    affected_frame_ids: list[int]
    applied_at: str
    snapshot_available: bool
    message: str
    verification: VerificationReport


class TamperResetRequest(BaseModel):
    clear_all: bool = False


class TamperResetResponse(BaseModel):
    reset_mode: Literal["restore_snapshot", "clear_all", "noop"]
    restored_records: int
    reset_at: str
    integrity_status: IntegrityStatus
    message: str
    verification: Optional[VerificationReport] = None


class CropRequest(BaseModel):
    x: float = Field(..., ge=0.0)
    y: float = Field(..., ge=0.0)
    width: float = Field(..., gt=0.0)
    height: float = Field(..., gt=0.0)
    normalized: bool = True
    label: Optional[str] = None


class ExtractVideoRequest(BaseModel):
    extract_fps: float = Field(default=2.0, ge=0.25, le=15.0)
    max_frames: int = Field(default=40, ge=1, le=300)
    jpeg_quality: int = Field(default=85, ge=30, le=95)
    reset_existing: bool = True


class AnalyzeVideoRequest(BaseModel):
    mode: AnalyzeVideoMode = AnalyzeVideoMode.VERIFY_REFERENCE
    reference_id: Optional[str] = None
    extract_fps: float = Field(default=2.0, ge=0.25, le=15.0)
    max_frames: int = Field(default=40, ge=1, le=300)
    jpeg_quality: int = Field(default=85, ge=30, le=95)
    reset_existing: bool = True


class AssessmentRequest(BaseModel):
    upload_id: str
    reference_session_id: Optional[str] = None


class WSEnvelope(BaseModel):
    event: str
    timestamp: str
    data: dict[str, Any]
