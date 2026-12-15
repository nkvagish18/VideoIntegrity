"""Backend runtime configuration for FrameSeal."""

from __future__ import annotations

import os
from pathlib import Path

PRODUCT_NAME: str = "FrameSeal"
PRODUCT_TAGLINE: str = "Every Frame Sealed. Every Edit Caught."
TEAM_NAME: str = "MINUSZERO"

GENESIS_HASH: str = "0" * 64
CHAIN_PROTOCOL: str = "FS1-LINK"
DEFAULT_ENCODING: str = "image/jpeg"
DEFAULT_FPS: float = 2.0
DEFAULT_JPEG_QUALITY: int = 85

CHECKPOINT_INTERVAL: int = int(os.getenv("FRAMESEAL_CHECKPOINT_INTERVAL", "15"))
HEARTBEAT_TIMEOUT_SEC: float = float(os.getenv("FRAMESEAL_HEARTBEAT_TIMEOUT", "5.0"))

BACKEND_ROOT: Path = Path(__file__).resolve().parent.parent
DATA_DIR: Path = Path(
    os.getenv("VIDEOINTEGRITY_DATA_DIR", str(BACKEND_ROOT / "data"))
)
DB_PATH: Path = Path(
    os.getenv("VIDEOINTEGRITY_DB_PATH", str(DATA_DIR / "videointegrity.db"))
)
KEYS_DIR: Path = Path(
    os.getenv("FRAMESEAL_KEYS_DIR", str(DATA_DIR / "keys"))
)
UPLOADS_DIR: Path = Path(
    os.getenv("FRAMESEAL_UPLOADS_DIR", str(DATA_DIR / "uploads"))
)
CROPS_DIR: Path = Path(
    os.getenv("FRAMESEAL_CROPS_DIR", str(DATA_DIR / "crops"))
)
REPO_ROOT: Path = BACKEND_ROOT.parent
CERTS_DIR: Path = Path(
    os.getenv("FRAMESEAL_CERTS_DIR", str(REPO_ROOT / "certs"))
)
FRONTEND_PORT: int = int(os.getenv("FRAMESEAL_FRONTEND_PORT", "5173"))

HOST: str = os.getenv("VIDEOINTEGRITY_HOST", "127.0.0.1")
PORT: int = int(os.getenv("VIDEOINTEGRITY_PORT", "8000"))

STRICT_HOST_AUTH: bool = os.getenv("FRAMESEAL_STRICT_HOST_AUTH", "0") == "1"
HOST_SECRET_ENV: str = os.getenv("FRAMESEAL_HOST_SECRET", "")
OBSERVER_INVITE_TTL_SEC: int = int(os.getenv("FRAMESEAL_OBSERVER_INVITE_TTL", "600"))
OBSERVER_SESSION_TTL_SEC: int = int(os.getenv("FRAMESEAL_OBSERVER_SESSION_TTL", "14400"))
WS_TICKET_TTL_SEC: int = int(os.getenv("FRAMESEAL_WS_TICKET_TTL", "45"))
OBSERVER_COOKIE_NAME: str = "fs_observer_session"

CORS_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.getenv("VIDEOINTEGRITY_CORS_ORIGINS", "*").split(",")
    if origin.strip()
]
