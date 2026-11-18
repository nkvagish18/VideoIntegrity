"""Thread-safe SQLite vault for FrameSeal frames, FS1-LINK chain, Ed25519 checkpoints,
derived crops, incidents, uploaded videos, and isolated tamper simulation overlays.

Security guarantee:
- Production tables (`chain_records`, `frame_blobs`, `signed_checkpoints`) are NEVER
  overwritten or mutated by tamper simulations or frame cropping.
- All 7 attack scenarios execute exclusively on isolated copy tables (`sim_*`).
"""

from __future__ import annotations

import base64
from contextlib import contextmanager
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Iterator, Optional

from app.config import (
    CHAIN_PROTOCOL,
    CHECKPOINT_INTERVAL,
    DB_PATH,
    DEFAULT_ENCODING,
    GENESIS_HASH,
)
from app.models.schemas import IntegrityStatus
from app.services.hashing import build_chain_record, utc_now_iso


class IntegrityDatabase:
    """Synchronized SQLite repository persisting original frame bytes, FS1-LINK chain, and checkpoints."""

    def __init__(
        self,
        db_path: Path | str = DB_PATH,
        *,
        signer: Optional[Any] = None,
        checkpoint_interval: int = CHECKPOINT_INTERVAL,
    ) -> None:
        self.db_path = Path(db_path)
        self._signer = signer
        self.checkpoint_interval = max(1, int(checkpoint_interval))
        self._lock = threading.RLock()
        self._init_db()

    def set_signer(self, signer: Any) -> None:
        with self._lock:
            self._signer = signer

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(
            str(self.db_path),
            timeout=30.0,
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute("PRAGMA foreign_keys=OFF;")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _ensure_column(
        self, conn: sqlite3.Connection, table: str, col: str, col_def: str
    ) -> None:
        existing = {
            row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
        }
        if col not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")

    def _init_db(self) -> None:
        """Create/migrate tables without wiping any persisted production data."""
        with self._lock:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            with self._connect() as conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS chain_records (
                        sequence_index INTEGER PRIMARY KEY,
                        frame_id INTEGER NOT NULL,
                        session_id TEXT NOT NULL DEFAULT 'default',
                        source_type TEXT NOT NULL DEFAULT 'webcam',
                        timestamp TEXT NOT NULL,
                        frame_hash TEXT NOT NULL,
                        dhash TEXT,
                        previous_hash TEXT NOT NULL,
                        chain_hash TEXT NOT NULL,
                        chain_protocol TEXT NOT NULL DEFAULT 'FS1-LINK',
                        checkpoint_id INTEGER,
                        byte_size INTEGER NOT NULL,
                        encoding TEXT NOT NULL DEFAULT 'image/jpeg'
                    );

                    CREATE INDEX IF NOT EXISTS idx_chain_records_frame_id
                        ON chain_records(frame_id);

                    CREATE TABLE IF NOT EXISTS frame_blobs (
                        frame_id INTEGER PRIMARY KEY,
                        frame_bytes BLOB NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS frame_thumbnails (
                        frame_id INTEGER PRIMARY KEY,
                        thumb_bytes BLOB NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS trusted_references (
                        reference_id TEXT PRIMARY KEY,
                        session_id TEXT NOT NULL,
                        upload_id TEXT,
                        filename TEXT NOT NULL,
                        file_sha256 TEXT,
                        extract_fps REAL NOT NULL DEFAULT 2.0,
                        max_frames INTEGER NOT NULL DEFAULT 40,
                        jpeg_quality INTEGER NOT NULL DEFAULT 85,
                        total_frames INTEGER NOT NULL DEFAULT 0,
                        checkpoints_count INTEGER NOT NULL DEFAULT 0,
                        chain_head TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS verification_history (
                        job_id TEXT PRIMARY KEY,
                        upload_id TEXT,
                        filename TEXT NOT NULL,
                        mode TEXT NOT NULL,
                        verdict TEXT NOT NULL,
                        verified_frames INTEGER NOT NULL DEFAULT 0,
                        total_frames INTEGER NOT NULL DEFAULT 0,
                        affected_frames INTEGER NOT NULL DEFAULT 0,
                        first_affected_frame INTEGER,
                        reason TEXT,
                        reference_id TEXT,
                        duration_ms REAL NOT NULL DEFAULT 0.0,
                        created_at TEXT NOT NULL,
                        details_json TEXT NOT NULL DEFAULT '{}'
                    );

                    CREATE TABLE IF NOT EXISTS signed_checkpoints (
                        checkpoint_number INTEGER PRIMARY KEY,
                        session_id TEXT NOT NULL,
                        start_frame_id INTEGER NOT NULL,
                        end_frame_id INTEGER NOT NULL,
                        chain_head TEXT NOT NULL,
                        algorithm TEXT NOT NULL DEFAULT 'Ed25519',
                        public_key_fingerprint TEXT NOT NULL,
                        signature_hex TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS sim_chain_records (
                        sequence_index INTEGER PRIMARY KEY,
                        frame_id INTEGER NOT NULL,
                        session_id TEXT NOT NULL DEFAULT 'default',
                        source_type TEXT NOT NULL DEFAULT 'webcam',
                        timestamp TEXT NOT NULL,
                        frame_hash TEXT NOT NULL,
                        dhash TEXT,
                        previous_hash TEXT NOT NULL,
                        chain_hash TEXT NOT NULL,
                        chain_protocol TEXT NOT NULL DEFAULT 'FS1-LINK',
                        checkpoint_id INTEGER,
                        byte_size INTEGER NOT NULL,
                        encoding TEXT NOT NULL DEFAULT 'image/jpeg'
                    );

                    CREATE TABLE IF NOT EXISTS sim_frame_blobs (
                        frame_id INTEGER PRIMARY KEY,
                        frame_bytes BLOB NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS sim_signed_checkpoints (
                        checkpoint_number INTEGER PRIMARY KEY,
                        session_id TEXT NOT NULL,
                        start_frame_id INTEGER NOT NULL,
                        end_frame_id INTEGER NOT NULL,
                        chain_head TEXT NOT NULL,
                        algorithm TEXT NOT NULL DEFAULT 'Ed25519',
                        public_key_fingerprint TEXT NOT NULL,
                        signature_hex TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS incidents (
                        incident_id TEXT PRIMARY KEY,
                        timestamp TEXT NOT NULL,
                        session_id TEXT NOT NULL,
                        frame_id INTEGER,
                        incident_type TEXT NOT NULL,
                        severity TEXT NOT NULL,
                        expected_hash TEXT,
                        actual_hash TEXT,
                        verification_result TEXT NOT NULL,
                        signature_status TEXT,
                        description TEXT NOT NULL,
                        details_json TEXT NOT NULL DEFAULT '{}'
                    );

                    CREATE TABLE IF NOT EXISTS derived_crops (
                        crop_id TEXT PRIMARY KEY,
                        frame_id INTEGER NOT NULL,
                        created_at TEXT NOT NULL,
                        file_path TEXT NOT NULL,
                        x INTEGER NOT NULL,
                        y INTEGER NOT NULL,
                        width INTEGER NOT NULL,
                        height INTEGER NOT NULL,
                        crop_hash TEXT NOT NULL,
                        label TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS uploaded_videos (
                        upload_id TEXT PRIMARY KEY,
                        filename TEXT NOT NULL,
                        file_path TEXT NOT NULL,
                        file_size_bytes INTEGER NOT NULL,
                        duration_sec REAL NOT NULL,
                        fps REAL NOT NULL,
                        total_frames INTEGER NOT NULL,
                        width INTEGER NOT NULL,
                        height INTEGER NOT NULL,
                        file_sha256 TEXT NOT NULL,
                        uploaded_at TEXT NOT NULL,
                        session_id TEXT
                    );

                    CREATE TABLE IF NOT EXISTS system_state (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );
                    """
                )
                # Forward-migrate any older database schema cleanly
                for tbl in ("chain_records", "sim_chain_records"):
                    self._ensure_column(conn, tbl, "session_id", "TEXT NOT NULL DEFAULT 'default'")
                    self._ensure_column(conn, tbl, "source_type", "TEXT NOT NULL DEFAULT 'webcam'")
                    self._ensure_column(conn, tbl, "dhash", "TEXT")
                    self._ensure_column(conn, tbl, "chain_protocol", "TEXT NOT NULL DEFAULT 'FS1-LINK'")
                    self._ensure_column(conn, tbl, "checkpoint_id", "INTEGER")
                self._ensure_default_state(conn)

    def _ensure_default_state(self, conn: sqlite3.Connection) -> None:
        count = conn.execute("SELECT COUNT(*) FROM chain_records").fetchone()[0]
        default_status = (
            IntegrityStatus.EMPTY.value if count == 0 else IntegrityStatus.INTACT.value
        )
        defaults = {
            "integrity_status": default_status,
            "tamper_active": "0",
            "active_tamper_count": "0",
            "snapshot_available": "0",
            "sim_stream_cut": "0",
            "valid_records": str(count),
            "compromised_records": "0",
            "active_session_id": "default",
        }
        for key, value in defaults.items():
            conn.execute(
                "INSERT OR IGNORE INTO system_state (key, value) VALUES (?, ?)",
                (key, value),
            )

        current_status = self._get_state_value(conn, "integrity_status", default_status)
        if count == 0 and current_status != IntegrityStatus.EMPTY.value:
            self._set_state_value(conn, "integrity_status", IntegrityStatus.EMPTY.value)
            self._set_state_value(conn, "valid_records", "0")
            self._set_state_value(conn, "compromised_records", "0")
        elif count > 0 and current_status == IntegrityStatus.EMPTY.value:
            self._set_state_value(conn, "integrity_status", IntegrityStatus.INTACT.value)
            self._set_state_value(conn, "valid_records", str(count))
            self._set_state_value(conn, "compromised_records", "0")

    @staticmethod
    def _get_state_value(conn: sqlite3.Connection, key: str, default: str) -> str:
        row = conn.execute(
            "SELECT value FROM system_state WHERE key = ?", (key,)
        ).fetchone()
        return row["value"] if row is not None else default

    @staticmethod
    def _set_state_value(conn: sqlite3.Connection, key: str, value: str) -> None:
        conn.execute(
            """
            INSERT INTO system_state (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (key, value),
        )

    def _is_simulation_active(self, conn: sqlite3.Connection) -> bool:
        return (
            self._get_state_value(conn, "tamper_active", "0") == "1"
            and self._get_state_value(conn, "snapshot_available", "0") == "1"
        )

    @staticmethod
    def _row_to_record(row: sqlite3.Row) -> dict[str, Any]:
        keys = row.keys()
        fid = int(row["frame_id"])
        return {
            "sequence_index": int(row["sequence_index"]),
            "frame_id": fid,
            "seq": fid,
            "session_id": str(row["session_id"]) if "session_id" in keys and row["session_id"] else "default",
            "source_type": str(row["source_type"]) if "source_type" in keys and row["source_type"] else "webcam",
            "timestamp": str(row["timestamp"]),
            "frame_hash": str(row["frame_hash"]),
            "dhash": str(row["dhash"]) if "dhash" in keys and row["dhash"] is not None else None,
            "previous_hash": str(row["previous_hash"]),
            "chain_hash": str(row["chain_hash"]),
            "chain_protocol": str(row["chain_protocol"]) if "chain_protocol" in keys and row["chain_protocol"] else CHAIN_PROTOCOL,
            "checkpoint_id": int(row["checkpoint_id"]) if "checkpoint_id" in keys and row["checkpoint_id"] is not None else None,
            "byte_size": int(row["byte_size"]),
            "encoding": str(row["encoding"]),
        }

    @staticmethod
    def _row_to_checkpoint(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "checkpoint_number": int(row["checkpoint_number"]),
            "session_id": str(row["session_id"]),
            "start_frame_id": int(row["start_frame_id"]),
            "end_frame_id": int(row["end_frame_id"]),
            "chain_head": str(row["chain_head"]),
            "algorithm": str(row["algorithm"]),
            "public_key_fingerprint": str(row["public_key_fingerprint"]),
            "signature_hex": str(row["signature_hex"]),
            "created_at": str(row["created_at"]),
        }

    # ------------------------------------------------------------------
    # Production Chain Append + Automatic Ed25519 Signed Checkpoints
    # ------------------------------------------------------------------

    def append_frame_with_checkpoint(
        self,
        frame_bytes: bytes,
        timestamp: str,
        *,
        session_id: str = "default",
        source_type: str = "webcam",
        encoding: str = DEFAULT_ENCODING,
        thumb_bytes: Optional[bytes] = None,
    ) -> tuple[dict[str, Any], Optional[dict[str, Any]]]:
        """Atomically hash (SHA-256 + dHash + FS1-LINK), persist, and sign Ed25519 checkpoint every 15 frames."""
        records, checkpoints, _summary = self.append_frames_batch_with_checkpoints(
            items=[(frame_bytes, timestamp, thumb_bytes)],
            session_id=session_id,
            source_type=source_type,
            encoding=encoding,
        )
        return records[0], (checkpoints[0] if checkpoints else None)

    def append_frames_batch_with_checkpoints(
        self,
        items: list[tuple[bytes, str, Optional[bytes]]],
        *,
        session_id: str = "default",
        source_type: str = "upload",
        encoding: str = DEFAULT_ENCODING,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
        """Batch-persist sealed frames, thumbnails, and automatic Ed25519 checkpoints in ONE SQLite transaction.

        Preserves exact SHA-256, dHash, FS1-LINK chain linking, and 15-frame Ed25519 checkpoint signing.
        """
        if not items:
            return [], [], self.get_summary()

        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                tail = conn.execute(
                    """
                    SELECT sequence_index, chain_hash
                    FROM chain_records
                    ORDER BY sequence_index DESC
                    LIMIT 1
                    """
                ).fetchone()
                max_frame_row = conn.execute(
                    "SELECT MAX(frame_id) AS max_id FROM chain_records"
                ).fetchone()
                max_blob_row = conn.execute(
                    "SELECT MAX(frame_id) AS max_id FROM frame_blobs"
                ).fetchone()

                if tail is None:
                    sequence_index = 0
                    previous_hash = GENESIS_HASH
                else:
                    sequence_index = int(tail["sequence_index"]) + 1
                    previous_hash = str(tail["chain_hash"])

                max_existing_id = max(
                    int(max_frame_row["max_id"] or 0),
                    int(max_blob_row["max_id"] or 0),
                )
                frame_id = max_existing_id

                created_records: list[dict[str, Any]] = []
                created_checkpoints: list[dict[str, Any]] = []

                record_rows: list[tuple[Any, ...]] = []
                blob_rows: list[tuple[Any, ...]] = []
                thumb_rows: list[tuple[Any, ...]] = []
                cp_backfills: list[tuple[int, int, int]] = []
                cp_rows: list[tuple[Any, ...]] = []

                for frame_bytes, timestamp, thumb_bytes in items:
                    frame_id += 1
                    record = build_chain_record(
                        sequence_index=sequence_index,
                        frame_id=frame_id,
                        timestamp=timestamp,
                        frame_bytes=frame_bytes,
                        previous_hash=previous_hash,
                        session_id=session_id,
                        source_type=source_type,
                        encoding=encoding,
                        use_fs1_link=True,
                    )

                    checkpoint_id: Optional[int] = None
                    if (
                        self._signer is not None
                        and frame_id % self.checkpoint_interval == 0
                    ):
                        cp_num = frame_id // self.checkpoint_interval
                        start_fid = frame_id - self.checkpoint_interval + 1
                        checkpoint = self._signer.sign_checkpoint(
                            checkpoint_number=cp_num,
                            session_id=session_id,
                            start_frame_id=start_fid,
                            end_frame_id=frame_id,
                            chain_head=record["chain_hash"],
                        )
                        checkpoint_id = cp_num
                        created_checkpoints.append(checkpoint)
                        cp_rows.append(
                            (
                                checkpoint["checkpoint_number"],
                                checkpoint["session_id"],
                                checkpoint["start_frame_id"],
                                checkpoint["end_frame_id"],
                                checkpoint["chain_head"],
                                checkpoint["algorithm"],
                                checkpoint["public_key_fingerprint"],
                                checkpoint["signature_hex"],
                                checkpoint["created_at"],
                            )
                        )
                        cp_backfills.append((cp_num, start_fid, frame_id))
                        # Also tag earlier in-memory records in this batch
                        for prev_rec in created_records:
                            if start_fid <= prev_rec["frame_id"] < frame_id:
                                prev_rec["checkpoint_id"] = cp_num

                    record["checkpoint_id"] = checkpoint_id
                    created_records.append(record)

                    record_rows.append(
                        (
                            record["sequence_index"],
                            record["frame_id"],
                            record["session_id"],
                            record["source_type"],
                            record["timestamp"],
                            record["frame_hash"],
                            record["dhash"],
                            record["previous_hash"],
                            record["chain_hash"],
                            record["chain_protocol"],
                            record["checkpoint_id"],
                            record["byte_size"],
                            record["encoding"],
                        )
                    )
                    blob_rows.append((record["frame_id"], sqlite3.Binary(frame_bytes)))
                    if thumb_bytes:
                        thumb_rows.append((record["frame_id"], sqlite3.Binary(thumb_bytes)))

                    previous_hash = record["chain_hash"]
                    sequence_index += 1

                conn.executemany(
                    """
                    INSERT INTO chain_records (
                        sequence_index, frame_id, session_id, source_type, timestamp,
                        frame_hash, dhash, previous_hash, chain_hash,
                        chain_protocol, checkpoint_id, byte_size, encoding
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    record_rows,
                )
                conn.executemany(
                    "INSERT INTO frame_blobs (frame_id, frame_bytes) VALUES (?, ?)",
                    blob_rows,
                )
                if thumb_rows:
                    conn.executemany(
                        "INSERT OR REPLACE INTO frame_thumbnails (frame_id, thumb_bytes) VALUES (?, ?)",
                        thumb_rows,
                    )
                if cp_rows:
                    conn.executemany(
                        """
                        INSERT OR REPLACE INTO signed_checkpoints (
                            checkpoint_number, session_id, start_frame_id, end_frame_id,
                            chain_head, algorithm, public_key_fingerprint,
                            signature_hex, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        cp_rows,
                    )
                for cp_num, start_fid, end_fid in cp_backfills:
                    conn.execute(
                        """
                        UPDATE chain_records
                        SET checkpoint_id = ?
                        WHERE frame_id >= ? AND frame_id < ?
                        """,
                        (cp_num, start_fid, end_fid),
                    )

                self._set_state_value(conn, "active_session_id", str(session_id))

                total_records = int(
                    conn.execute("SELECT COUNT(*) FROM chain_records").fetchone()[0]
                )
                checkpoints_count = int(
                    conn.execute("SELECT COUNT(*) FROM signed_checkpoints").fetchone()[0]
                )
                incidents_count = int(
                    conn.execute("SELECT COUNT(*) FROM incidents").fetchone()[0]
                )
                sim_active = self._is_simulation_active(conn)
                current_status = self._get_state_value(
                    conn, "integrity_status", IntegrityStatus.EMPTY.value
                )
                if not sim_active:
                    if current_status in (
                        IntegrityStatus.EMPTY.value,
                        IntegrityStatus.INTACT.value,
                    ):
                        integrity_status = IntegrityStatus.INTACT.value
                        valid_records = total_records
                        compromised_records = 0
                        self._set_state_value(conn, "integrity_status", integrity_status)
                        self._set_state_value(conn, "valid_records", str(valid_records))
                        self._set_state_value(conn, "compromised_records", "0")
                    else:
                        integrity_status = current_status
                        compromised_records = int(
                            self._get_state_value(conn, "compromised_records", "0")
                        )
                        valid_records = max(0, total_records - compromised_records)
                        self._set_state_value(conn, "valid_records", str(valid_records))
                else:
                    integrity_status = current_status
                    valid_records = int(self._get_state_value(conn, "valid_records", str(total_records)))
                    compromised_records = int(self._get_state_value(conn, "compromised_records", "0"))

                conn.commit()
                last_rec = created_records[-1]
                summary = {
                    "total_records": total_records,
                    "valid_records": valid_records,
                    "compromised_records": compromised_records,
                    "latest_frame_id": last_rec["frame_id"],
                    "latest_chain_hash": last_rec["chain_hash"],
                    "integrity_status": integrity_status,
                    "tamper_active": sim_active,
                    "active_tamper_count": int(self._get_state_value(conn, "active_tamper_count", "0")),
                    "checkpoints_count": checkpoints_count,
                    "incidents_count": incidents_count,
                    "heartbeat_ok": self._get_state_value(conn, "sim_stream_cut", "0") != "1",
                }
                return created_records, created_checkpoints, summary

    def append_frame(
        self,
        frame_bytes: bytes,
        timestamp: str,
        encoding: str = DEFAULT_ENCODING,
        *,
        session_id: str = "default",
        source_type: str = "webcam",
    ) -> dict[str, Any]:
        """Backward-compatible wrapper returning just the newly appended ChainRecord."""
        record, _checkpoint = self.append_frame_with_checkpoint(
            frame_bytes=frame_bytes,
            timestamp=timestamp,
            session_id=session_id,
            source_type=source_type,
            encoding=encoding,
        )
        return record

    # ------------------------------------------------------------------
    # Immutable Production Vault Readers
    # ------------------------------------------------------------------

    def get_production_records(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM chain_records ORDER BY sequence_index ASC"
                ).fetchall()
                return [self._row_to_record(row) for row in rows]

    def get_production_record(self, frame_id: int) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM chain_records WHERE frame_id = ? LIMIT 1",
                    (frame_id,),
                ).fetchone()
                return self._row_to_record(row) if row is not None else None

    def read_production_frame_bytes(self, frame_id: int) -> Optional[bytes]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT frame_bytes FROM frame_blobs WHERE frame_id = ?",
                    (frame_id,),
                ).fetchone()
                return bytes(row["frame_bytes"]) if row is not None else None

    def get_production_checkpoints(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM signed_checkpoints ORDER BY checkpoint_number ASC"
                ).fetchall()
                return [self._row_to_checkpoint(row) for row in rows]

    # ------------------------------------------------------------------
    # Active View Queries (isolated simulation overlay when active)
    # ------------------------------------------------------------------

    def get_all_records(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                table = (
                    "sim_chain_records"
                    if self._is_simulation_active(conn)
                    else "chain_records"
                )
                rows = conn.execute(
                    f"SELECT * FROM {table} ORDER BY sequence_index ASC"
                ).fetchall()
                return [self._row_to_record(row) for row in rows]

    def get_active_record(self, frame_id: int) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                table = (
                    "sim_chain_records"
                    if self._is_simulation_active(conn)
                    else "chain_records"
                )
                row = conn.execute(
                    f"SELECT * FROM {table} WHERE frame_id = ? LIMIT 1",
                    (frame_id,),
                ).fetchone()
                return self._row_to_record(row) if row is not None else None

    def get_checkpoints(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                table = (
                    "sim_signed_checkpoints"
                    if self._is_simulation_active(conn)
                    else "signed_checkpoints"
                )
                rows = conn.execute(
                    f"SELECT * FROM {table} ORDER BY checkpoint_number ASC"
                ).fetchall()
                return [self._row_to_checkpoint(row) for row in rows]

    def get_chain_page(
        self, limit: int = 200, offset: int = 0
    ) -> tuple[int, list[dict[str, Any]]]:
        with self._lock:
            with self._connect() as conn:
                table = (
                    "sim_chain_records"
                    if self._is_simulation_active(conn)
                    else "chain_records"
                )
                total = int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
                rows = conn.execute(
                    f"""
                    SELECT * FROM {table}
                    ORDER BY sequence_index ASC
                    LIMIT ? OFFSET ?
                    """,
                    (limit, offset),
                ).fetchall()
                return total, [self._row_to_record(row) for row in rows]

    def get_frames_page(
        self,
        *,
        limit: int = 50,
        offset: int = 0,
        order: str = "desc",
        include_image: bool = False,
    ) -> tuple[int, list[dict[str, Any]]]:
        direction = "ASC" if order.lower() == "asc" else "DESC"
        with self._lock:
            with self._connect() as conn:
                sim_active = self._is_simulation_active(conn)
                rec_table = "sim_chain_records" if sim_active else "chain_records"
                blob_table = "sim_frame_blobs" if sim_active else "frame_blobs"

                total = int(
                    conn.execute(f"SELECT COUNT(*) FROM {rec_table}").fetchone()[0]
                )
                if include_image:
                    rows = conn.execute(
                        f"""
                        SELECT c.*, b.frame_bytes
                        FROM {rec_table} c
                        LEFT JOIN {blob_table} b ON b.frame_id = c.frame_id
                        ORDER BY c.sequence_index {direction}
                        LIMIT ? OFFSET ?
                        """,
                        (limit, offset),
                    ).fetchall()
                    items: list[dict[str, Any]] = []
                    for row in rows:
                        rec = self._row_to_record(row)
                        raw = row["frame_bytes"]
                        rec["image_base64"] = (
                            base64.b64encode(bytes(raw)).decode("ascii")
                            if raw is not None
                            else None
                        )
                        items.append(rec)
                    return total, items

                rows = conn.execute(
                    f"""
                    SELECT * FROM {rec_table}
                    ORDER BY sequence_index {direction}
                    LIMIT ? OFFSET ?
                    """,
                    (limit, offset),
                ).fetchall()
                items = []
                for row in rows:
                    rec = self._row_to_record(row)
                    rec["image_base64"] = None
                    items.append(rec)
                return total, items

    def read_frame_bytes(self, frame_id: int) -> Optional[bytes]:
        with self._lock:
            with self._connect() as conn:
                blob_table = (
                    "sim_frame_blobs"
                    if self._is_simulation_active(conn)
                    else "frame_blobs"
                )
                row = conn.execute(
                    f"SELECT frame_bytes FROM {blob_table} WHERE frame_id = ?",
                    (frame_id,),
                ).fetchone()
                return bytes(row["frame_bytes"]) if row is not None else None

    def read_frame_thumbnail(
        self, frame_id: int, *, view: str = "received"
    ) -> Optional[bytes]:
        """Return lightweight thumbnail bytes (or active simulated bytes when tampered)."""
        with self._lock:
            with self._connect() as conn:
                sim_active = self._is_simulation_active(conn)
                if view == "received" and sim_active:
                    row = conn.execute(
                        "SELECT frame_bytes FROM sim_frame_blobs WHERE frame_id = ?",
                        (frame_id,),
                    ).fetchone()
                    return bytes(row["frame_bytes"]) if row is not None else None
                trow = conn.execute(
                    "SELECT thumb_bytes FROM frame_thumbnails WHERE frame_id = ?",
                    (frame_id,),
                ).fetchone()
                if trow is not None:
                    return bytes(trow["thumb_bytes"])
                row = conn.execute(
                    "SELECT frame_bytes FROM frame_blobs WHERE frame_id = ?",
                    (frame_id,),
                ).fetchone()
                return bytes(row["frame_bytes"]) if row is not None else None

    # ------------------------------------------------------------------
    # Isolated Tamper Simulation Overlay (NEVER mutates production tables)
    # ------------------------------------------------------------------

    def ensure_simulation_copy(self) -> bool:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                already_cloned = (
                    self._get_state_value(conn, "snapshot_available", "0") == "1"
                )
                if already_cloned:
                    conn.commit()
                    return True

                conn.execute("DELETE FROM sim_chain_records")
                conn.execute("DELETE FROM sim_frame_blobs")
                conn.execute("DELETE FROM sim_signed_checkpoints")
                conn.execute(
                    "INSERT INTO sim_chain_records SELECT * FROM chain_records"
                )
                conn.execute("INSERT INTO sim_frame_blobs SELECT * FROM frame_blobs")
                conn.execute(
                    "INSERT INTO sim_signed_checkpoints SELECT * FROM signed_checkpoints"
                )
                self._set_state_value(conn, "snapshot_available", "1")
                conn.commit()
                return True

    def get_simulation_records(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM sim_chain_records ORDER BY sequence_index ASC"
                ).fetchall()
                return [self._row_to_record(row) for row in rows]

    def read_sim_frame_bytes(self, frame_id: int) -> Optional[bytes]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT frame_bytes FROM sim_frame_blobs WHERE frame_id = ?",
                    (frame_id,),
                ).fetchone()
                return bytes(row["frame_bytes"]) if row is not None else None

    def write_sim_frame_bytes(self, frame_id: int, frame_bytes: bytes) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT INTO sim_frame_blobs (frame_id, frame_bytes) VALUES (?, ?)
                    ON CONFLICT(frame_id) DO UPDATE SET frame_bytes = excluded.frame_bytes
                    """,
                    (frame_id, sqlite3.Binary(frame_bytes)),
                )
                conn.commit()

    def replace_sim_records(
        self, records: list[dict[str, Any]], *, stream_cut: bool = False
    ) -> int:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute("DELETE FROM sim_chain_records")
                for idx, rec in enumerate(records):
                    seq_idx = int(rec.get("sequence_index", idx))
                    conn.execute(
                        """
                        INSERT INTO sim_chain_records (
                            sequence_index, frame_id, session_id, source_type, timestamp,
                            frame_hash, dhash, previous_hash, chain_hash,
                            chain_protocol, checkpoint_id, byte_size, encoding
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            seq_idx,
                            int(rec["frame_id"]),
                            str(rec.get("session_id", "default")),
                            str(rec.get("source_type", "webcam")),
                            str(rec["timestamp"]),
                            str(rec["frame_hash"]),
                            rec.get("dhash"),
                            str(rec["previous_hash"]),
                            str(rec["chain_hash"]),
                            str(rec.get("chain_protocol", CHAIN_PROTOCOL)),
                            rec.get("checkpoint_id"),
                            int(rec["byte_size"]),
                            str(rec.get("encoding", DEFAULT_ENCODING)),
                        ),
                    )
                count = int(self._get_state_value(conn, "active_tamper_count", "0")) + 1
                self._set_state_value(conn, "tamper_active", "1")
                self._set_state_value(conn, "active_tamper_count", str(count))
                if stream_cut:
                    self._set_state_value(conn, "sim_stream_cut", "1")
                conn.commit()
                return count

    def is_stream_cut_simulated(self) -> bool:
        with self._lock:
            with self._connect() as conn:
                return self._get_state_value(conn, "sim_stream_cut", "0") == "1"

    def get_active_session_id(self) -> str:
        with self._lock:
            with self._connect() as conn:
                return self._get_state_value(conn, "active_session_id", "default")

    def reset_simulation(self) -> tuple[str, int]:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                was_active = (
                    self._get_state_value(conn, "snapshot_available", "0") == "1"
                    or self._get_state_value(conn, "tamper_active", "0") == "1"
                    or self._get_state_value(conn, "sim_stream_cut", "0") == "1"
                )
                conn.execute("DELETE FROM sim_chain_records")
                conn.execute("DELETE FROM sim_frame_blobs")
                conn.execute("DELETE FROM sim_signed_checkpoints")

                prod_count = int(
                    conn.execute("SELECT COUNT(*) FROM chain_records").fetchone()[0]
                )
                self._set_state_value(conn, "snapshot_available", "0")
                self._set_state_value(conn, "tamper_active", "0")
                self._set_state_value(conn, "active_tamper_count", "0")
                self._set_state_value(conn, "sim_stream_cut", "0")
                status = (
                    IntegrityStatus.EMPTY.value
                    if prod_count == 0
                    else IntegrityStatus.INTACT.value
                )
                self._set_state_value(conn, "integrity_status", status)
                self._set_state_value(conn, "valid_records", str(prod_count))
                self._set_state_value(conn, "compromised_records", "0")
                conn.commit()
                return ("restore_snapshot" if was_active else "noop"), prod_count

    def clear_all(self, *, preserve_history: bool = False) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute("DELETE FROM chain_records")
                conn.execute("DELETE FROM frame_blobs")
                conn.execute("DELETE FROM frame_thumbnails")
                conn.execute("DELETE FROM signed_checkpoints")
                conn.execute("DELETE FROM sim_chain_records")
                conn.execute("DELETE FROM sim_frame_blobs")
                conn.execute("DELETE FROM sim_signed_checkpoints")
                conn.execute("DELETE FROM incidents")
                conn.execute("DELETE FROM derived_crops")
                conn.execute("DELETE FROM trusted_references")
                if not preserve_history:
                    conn.execute("DELETE FROM verification_history")
                self._set_state_value(
                    conn, "integrity_status", IntegrityStatus.EMPTY.value
                )
                self._set_state_value(conn, "tamper_active", "0")
                self._set_state_value(conn, "active_tamper_count", "0")
                self._set_state_value(conn, "snapshot_available", "0")
                self._set_state_value(conn, "sim_stream_cut", "0")
                self._set_state_value(conn, "valid_records", "0")
                self._set_state_value(conn, "compromised_records", "0")
                conn.commit()

    # ------------------------------------------------------------------
    # Forensic Incidents, Derived Crops & Uploaded Videos
    # ------------------------------------------------------------------

    def record_incident(
        self,
        *,
        incident_id: str,
        session_id: str,
        frame_id: Optional[int],
        incident_type: str,
        severity: str,
        expected_hash: Optional[str],
        actual_hash: Optional[str],
        verification_result: str,
        signature_status: Optional[str],
        description: str,
        details: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        ts = utc_now_iso()
        record = {
            "incident_id": incident_id,
            "timestamp": ts,
            "session_id": session_id,
            "frame_id": frame_id,
            "incident_type": incident_type,
            "severity": severity,
            "expected_hash": expected_hash,
            "actual_hash": actual_hash,
            "verification_result": verification_result,
            "signature_status": signature_status,
            "description": description,
            "details": details or {},
        }
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT OR REPLACE INTO incidents (
                        incident_id, timestamp, session_id, frame_id,
                        incident_type, severity, expected_hash, actual_hash,
                        verification_result, signature_status, description, details_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        incident_id,
                        ts,
                        session_id,
                        frame_id,
                        incident_type,
                        severity,
                        expected_hash,
                        actual_hash,
                        verification_result,
                        signature_status,
                        description,
                        json.dumps(details or {}),
                    ),
                )
                conn.commit()
        return record

    def list_incidents(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM incidents ORDER BY timestamp DESC LIMIT ?",
                    (limit,),
                ).fetchall()
                return [
                    {
                        "incident_id": str(r["incident_id"]),
                        "timestamp": str(r["timestamp"]),
                        "session_id": str(r["session_id"]),
                        "frame_id": int(r["frame_id"]) if r["frame_id"] is not None else None,
                        "incident_type": str(r["incident_type"]),
                        "severity": str(r["severity"]),
                        "expected_hash": r["expected_hash"],
                        "actual_hash": r["actual_hash"],
                        "verification_result": str(r["verification_result"]),
                        "signature_status": r["signature_status"],
                        "description": str(r["description"]),
                        "details": json.loads(r["details_json"] or "{}"),
                    }
                    for r in rows
                ]

    def save_derived_crop(self, crop: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT INTO derived_crops (
                        crop_id, frame_id, created_at, file_path,
                        x, y, width, height, crop_hash, label
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        crop["crop_id"],
                        int(crop["frame_id"]),
                        crop["created_at"],
                        crop["file_path"],
                        int(crop["x"]),
                        int(crop["y"]),
                        int(crop["width"]),
                        int(crop["height"]),
                        crop["crop_hash"],
                        crop["label"],
                    ),
                )
                conn.commit()
        return crop

    def list_crops_for_frame(self, frame_id: int) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM derived_crops WHERE frame_id = ? ORDER BY created_at DESC",
                    (frame_id,),
                ).fetchall()
                return [dict(r) for r in rows]

    def get_crop(self, crop_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM derived_crops WHERE crop_id = ?", (crop_id,)
                ).fetchone()
                return dict(row) if row is not None else None

    def save_uploaded_video(self, video: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT OR REPLACE INTO uploaded_videos (
                        upload_id, filename, file_path, file_size_bytes,
                        duration_sec, fps, total_frames, width, height,
                        file_sha256, uploaded_at, session_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        video["upload_id"],
                        video["filename"],
                        video["file_path"],
                        int(video["file_size_bytes"]),
                        float(video["duration_sec"]),
                        float(video["fps"]),
                        int(video["total_frames"]),
                        int(video["width"]),
                        int(video["height"]),
                        video["file_sha256"],
                        video["uploaded_at"],
                        video.get("session_id"),
                    ),
                )
                conn.commit()
        return video

    def update_uploaded_video_session(self, upload_id: str, session_id: str) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    "UPDATE uploaded_videos SET session_id = ? WHERE upload_id = ?",
                    (session_id, upload_id),
                )
                conn.commit()

    def get_uploaded_video(self, upload_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM uploaded_videos WHERE upload_id = ?",
                    (upload_id,),
                ).fetchone()
                return dict(row) if row is not None else None

    def list_uploaded_videos(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM uploaded_videos ORDER BY uploaded_at DESC"
                ).fetchall()
                return [dict(r) for r in rows]

    # ------------------------------------------------------------------
    # Trusted FrameSeal References & Verification History
    # ------------------------------------------------------------------

    def save_trusted_reference(self, ref: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT OR REPLACE INTO trusted_references (
                        reference_id, session_id, upload_id, filename, file_sha256,
                        extract_fps, max_frames, jpeg_quality, total_frames,
                        checkpoints_count, chain_head, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ref["reference_id"],
                        ref["session_id"],
                        ref.get("upload_id"),
                        ref["filename"],
                        ref.get("file_sha256"),
                        float(ref.get("extract_fps", 2.0)),
                        int(ref.get("max_frames", 40)),
                        int(ref.get("jpeg_quality", 85)),
                        int(ref.get("total_frames", 0)),
                        int(ref.get("checkpoints_count", 0)),
                        ref.get("chain_head"),
                        ref["created_at"],
                    ),
                )
                conn.commit()
        return ref

    def list_trusted_references(self) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM trusted_references ORDER BY created_at DESC"
                ).fetchall()
                return [dict(r) for r in rows]

    def get_trusted_reference(self, reference_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM trusted_references WHERE reference_id = ? OR session_id = ? LIMIT 1",
                    (reference_id, reference_id),
                ).fetchone()
                return dict(row) if row is not None else None

    def record_verification_history(self, entry: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    INSERT OR REPLACE INTO verification_history (
                        job_id, upload_id, filename, mode, verdict,
                        verified_frames, total_frames, affected_frames,
                        first_affected_frame, reason, reference_id,
                        duration_ms, created_at, details_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        entry["job_id"],
                        entry.get("upload_id"),
                        entry["filename"],
                        entry["mode"],
                        entry["verdict"],
                        int(entry.get("verified_frames", 0)),
                        int(entry.get("total_frames", 0)),
                        int(entry.get("affected_frames", 0)),
                        entry.get("first_affected_frame"),
                        entry.get("reason"),
                        entry.get("reference_id"),
                        float(entry.get("duration_ms", 0.0)),
                        entry["created_at"],
                        json.dumps(entry.get("details", {})),
                    ),
                )
                conn.commit()
        return entry

    def list_verification_history(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM verification_history ORDER BY created_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
                return [
                    {
                        "job_id": str(r["job_id"]),
                        "upload_id": r["upload_id"],
                        "filename": str(r["filename"]),
                        "mode": str(r["mode"]),
                        "verdict": str(r["verdict"]),
                        "verified_frames": int(r["verified_frames"]),
                        "total_frames": int(r["total_frames"]),
                        "affected_frames": int(r["affected_frames"]),
                        "first_affected_frame": (
                            int(r["first_affected_frame"])
                            if r["first_affected_frame"] is not None
                            else None
                        ),
                        "reason": r["reason"],
                        "reference_id": r["reference_id"],
                        "duration_ms": float(r["duration_ms"]),
                        "created_at": str(r["created_at"]),
                        "details": json.loads(r["details_json"] or "{}"),
                    }
                    for r in rows
                ]

    def get_verification_history_item(self, job_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                r = conn.execute(
                    "SELECT * FROM verification_history WHERE job_id = ?",
                    (job_id,),
                ).fetchone()
                if r is None:
                    return None
                return {
                    "job_id": str(r["job_id"]),
                    "upload_id": r["upload_id"],
                    "filename": str(r["filename"]),
                    "mode": str(r["mode"]),
                    "verdict": str(r["verdict"]),
                    "verified_frames": int(r["verified_frames"]),
                    "total_frames": int(r["total_frames"]),
                    "affected_frames": int(r["affected_frames"]),
                    "first_affected_frame": (
                        int(r["first_affected_frame"])
                        if r["first_affected_frame"] is not None
                        else None
                    ),
                    "reason": r["reason"],
                    "reference_id": r["reference_id"],
                    "duration_ms": float(r["duration_ms"]),
                    "created_at": str(r["created_at"]),
                    "details": json.loads(r["details_json"] or "{}"),
                }

    def update_integrity_state(
        self,
        *,
        integrity_status: str,
        valid_records: int,
        compromised_records: int,
    ) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                self._set_state_value(conn, "integrity_status", str(integrity_status))
                self._set_state_value(conn, "valid_records", str(int(valid_records)))
                self._set_state_value(
                    conn, "compromised_records", str(int(compromised_records))
                )
                conn.commit()

    def get_summary(self) -> dict[str, Any]:
        with self._lock:
            with self._connect() as conn:
                sim_active = self._is_simulation_active(conn)
                table = "sim_chain_records" if sim_active else "chain_records"
                cp_table = "sim_signed_checkpoints" if sim_active else "signed_checkpoints"

                total_records = int(
                    conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                )
                checkpoints_count = int(
                    conn.execute(f"SELECT COUNT(*) FROM {cp_table}").fetchone()[0]
                )
                incidents_count = int(
                    conn.execute("SELECT COUNT(*) FROM incidents").fetchone()[0]
                )
                tail = conn.execute(
                    f"""
                    SELECT frame_id, chain_hash
                    FROM {table}
                    ORDER BY sequence_index DESC
                    LIMIT 1
                    """
                ).fetchone()

                default_status = (
                    IntegrityStatus.EMPTY.value
                    if total_records == 0
                    else IntegrityStatus.INTACT.value
                )
                integrity_status = self._get_state_value(
                    conn, "integrity_status", default_status
                )
                if total_records == 0:
                    integrity_status = IntegrityStatus.EMPTY.value

                valid_records = int(
                    self._get_state_value(conn, "valid_records", str(total_records))
                )
                compromised_records = int(
                    self._get_state_value(conn, "compromised_records", "0")
                )
                tamper_active = (
                    self._get_state_value(conn, "tamper_active", "0") == "1"
                )
                active_tamper_count = int(
                    self._get_state_value(conn, "active_tamper_count", "0")
                )
                snapshot_available = (
                    self._get_state_value(conn, "snapshot_available", "0") == "1"
                )
                stream_cut = self._get_state_value(conn, "sim_stream_cut", "0") == "1"

                return {
                    "total_records": total_records,
                    "valid_records": valid_records,
                    "compromised_records": compromised_records,
                    "latest_frame_id": int(tail["frame_id"]) if tail else None,
                    "latest_chain_hash": str(tail["chain_hash"]) if tail else None,
                    "integrity_status": integrity_status,
                    "tamper_active": tamper_active,
                    "active_tamper_count": active_tamper_count,
                    "snapshot_available": snapshot_available,
                    "checkpoints_count": checkpoints_count,
                    "incidents_count": incidents_count,
                    "stream_cut": stream_cut,
                }
