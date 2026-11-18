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

HOST: str = os.getenv("VIDEOINTEGRITY_HOST", "0.0.0.0")
PORT: int = int(os.getenv("VIDEOINTEGRITY_PORT", "8000"))

CORS_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.getenv("VIDEOINTEGRITY_CORS_ORIGINS", "*").split(",")
    if origin.strip()
]
