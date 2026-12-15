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
    # Additional scenario aliases for FrameSeal 2.0
    PIXEL_MANIPULATION = "pixel_manipulation"
    CHAIN_ALTERATION = "chain_alteration"
    CHECKPOINT_ALTERATION = "checkpoint_alteration"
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
    device_id: Optional[str] = None
    source_id: Optional[str] = None
    source_seq: Optional[int] = None
    client_seq: Optional[int] = None
    timestamp: str
    frame_hash: str
    dhash: Optional[str] = None
    previous_hash: str
    chain_hash: str
    source_previous_hash: Optional[str] = None
    source_chain_hash: Optional[str] = None
    ingestion_status: str = "ok"
    chain_protocol: str = "FS1-LINK"
    checkpoint_id: Optional[int] = None
    byte_size: int = Field(..., ge=0)
    encoding: str = "image/jpeg"
    media_timestamp_ms: Optional[float] = None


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
    device_id: Optional[str] = None
    source_id: Optional[str] = None


class TamperSimulateRequest(BaseModel):
    tamper_type: str
    target_frame_id: Optional[int] = Field(default=None, ge=1)
    swap_with_frame_id: Optional[int] = Field(default=None, ge=1)
    source_id: Optional[str] = None
    session_id: Optional[str] = None
    upload_id: Optional[str] = None
    fresh_snapshot: bool = False
    details: dict[str, Any] = Field(default_factory=dict)


class AttackTimelineStep(BaseModel):
    step_id: str
    title: str
    description: str
    status: Literal["completed", "active", "warning", "error"]
    timestamp: str
    details: Optional[dict[str, Any]] = None


class TamperSimulateResponse(BaseModel):
    tamper_id: str
    tamper_type: TamperType
    target_frame_id: int
    affected_frame_ids: list[int]
    applied_at: str
    snapshot_available: bool
    message: str
    source_id: Optional[str] = None
    session_id: Optional[str] = None
    upload_id: Optional[str] = None
    incident_ids: list[str] = Field(default_factory=list)
    forensic_diff: Optional[dict[str, Any]] = None
    verification: VerificationReport
    execution_timeline: list[AttackTimelineStep] = Field(default_factory=list)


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
    reset_existing: bool = False


class AssessmentRequest(BaseModel):
    upload_id: str
    reference_session_id: Optional[str] = None


class WSEnvelope(BaseModel):
    event: str
    timestamp: str
    data: dict[str, Any]


# ============================================================================
# FrameSeal 2.0 Multi-Device & Mobile Pairing Schemas
# ============================================================================

class DeviceStatus(str, Enum):
    CONNECTED = "connected"
    STREAMING = "streaming"
    IDLE = "idle"
    PAUSED = "paused"
    RECONNECTING = "reconnecting"
    PERMISSION_DENIED = "permission_denied"
    CAMERA_ERROR = "camera_error"
    EXPIRED = "expired"
    DISCONNECTED = "disconnected"


class DeviceType(str, Enum):
    LAPTOP_WEBCAM = "laptop_webcam"
    MOBILE_CAMERA = "mobile_camera"
    UPLOAD_FEED = "upload_feed"
    REMOTE_STREAM = "remote_stream"


class DeviceItem(BaseModel):
    device_id: str
    source_id: Optional[str] = None
    channel_id: Optional[str] = None
    device_name: str
    device_type: str
    status: str
    session_id: Optional[str] = None
    fps: float = 0.0
    frame_count: int = 0
    last_heartbeat: str
    created_at: str
    session_expires_at: Optional[str] = None
    last_error: Optional[str] = None
    camera_facing: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DevicesListResponse(BaseModel):
    total: int
    devices: list[DeviceItem]


class PairingSessionCreateRequest(BaseModel):
    device_name: Optional[str] = "Mobile Camera"
    ttl_seconds: int = Field(default=300, ge=30, le=3600)
    origin_override: Optional[str] = None


class PairingSessionResponse(BaseModel):
    token: str
    channel_id: str
    device_id: str
    source_id: Optional[str] = None
    device_name: str
    pairing_url: str
    expires_at: str
    expires_in_sec: int
    status: str
    https_enabled: bool = True


class PairingCompleteRequest(BaseModel):
    device_name: Optional[str] = None
    client_info: dict[str, Any] = Field(default_factory=dict)
    camera_facing: Optional[str] = None


class PairingCompleteResponse(BaseModel):
    token: str
    device_id: str
    source_id: str
    device_name: str
    channel_id: str
    status: str
    session_id: str
    reconnect_token: str
    session_expires_at: str
    signaling_ws_url: str


class DeviceReconnectRequest(BaseModel):
    reconnect_token: str
    device_name: Optional[str] = None
    client_info: dict[str, Any] = Field(default_factory=dict)


class DeviceReconnectResponse(BaseModel):
    device_id: str
    source_id: str
    device_name: str
    channel_id: str
    session_id: str
    status: str
    session_expires_at: str
    signaling_ws_url: str


class DeviceStateUpdateRequest(BaseModel):
    status: str
    reconnect_token: Optional[str] = None
    session_id: Optional[str] = None
    last_error: Optional[str] = None
    camera_facing: Optional[str] = None
    webrtc_state: Optional[str] = None
    available_cameras: Optional[list[dict[str, Any]]] = None


class DeviceCommandRequest(BaseModel):
    command: Literal["start", "stop", "switch_camera"]
    camera_facing: Optional[str] = None


class DeviceHeartbeatRequest(BaseModel):
    fps: Optional[float] = 0.0
    frame_count: Optional[int] = None
    battery_level: Optional[float] = None
    latency_ms: Optional[float] = None
    reconnect_token: Optional[str] = None


class DeviceIngestFrameRequest(BaseModel):
    image_base64: str
    timestamp: Optional[str] = None
    session_id: Optional[str] = None
    device_id: Optional[str] = None
    reconnect_token: Optional[str] = None
    client_seq: Optional[int] = None
    client_frame_hash: Optional[str] = None
    fps: Optional[float] = None


class DeviceIngestFrameResponse(BaseModel):
    frame_id: int
    sequence_index: int
    source_device: str
    source_id: Optional[str] = None
    session_id: Optional[str] = None
    source_seq: Optional[int] = None
    client_seq: Optional[int] = None
    timestamp: str
    frame_hash: str
    previous_hash: str
    chain_hash: str
    source_previous_hash: Optional[str] = None
    source_chain_hash: Optional[str] = None
    hash_authority: str = "backend_sha256"
    verification_state: str
    ingestion_status: str = "ok"
    duplicate: bool = False
    delayed: bool = False
    missing_sequences: list[int] = Field(default_factory=list)
    checkpoint_created: bool = False
    checkpoint_id: Optional[int] = None


class SourceChainSummary(BaseModel):
    source_id: str
    device_id: str
    device_name: str
    source_type: str
    session_id: str
    status: str
    fps: float = 0.0
    total_frames: int = 0
    valid_frames: int = 0
    compromised_frames: int = 0
    latest_frame_id: Optional[int] = None
    latest_source_seq: int = 0
    latest_frame_hash: Optional[str] = None
    chain_head: str
    latest_timestamp: Optional[str] = None
    verification_status: str = "EMPTY"
    last_heartbeat: str
    missing_seq_count: int = 0
    duplicate_count: int = 0
    delayed_count: int = 0


class SourcesListResponse(BaseModel):
    total: int
    connected_devices: int
    streaming_devices: int
    sources: list[SourceChainSummary]


# ============================================================================
# FrameSeal 2.0 Phase 9 RBAC, Session Control & Health Schemas
# ============================================================================

class ObserverSessionCreateRequest(BaseModel):
    label: Optional[str] = "Laptop 2 Observer"
    invite_ttl_seconds: int = Field(default=600, ge=30, le=3600)
    session_ttl_seconds: int = Field(default=14400, ge=60, le=86400)
    origin_override: Optional[str] = None


class ObserverExchangeRequest(BaseModel):
    invite_code: str
    client_info: dict[str, Any] = Field(default_factory=dict)


class DemoSessionCreateRequest(BaseModel):
    label: Optional[str] = "Four-Device Live Demonstration"


class HostLockRequest(BaseModel):
    locked: bool = True


class WsTicketRequest(BaseModel):
    channel_id: Optional[str] = None
    role: Optional[str] = None

