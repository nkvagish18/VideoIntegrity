# FRAMESEAL — Real-Time Video Integrity & Tamper Detection System

> **Every Frame Sealed. Every Edit Caught.**
> **Team MINUSZERO**

**FrameSeal** is a real-time video integrity and forensic tamper-detection platform built on **deterministic SHA-256 frame fingerprinting**, **64-bit perceptual difference hashing (`dHash`)**, **FS1-LINK cryptographic hash chaining**, and **Ed25519 digitally signed checkpoints** (every 15 frames).

---

## Core Architecture

```text
PRODUCER (Trusted Camera / Upload Side)
  Webcam / Uploaded Video (MP4, MOV, AVI)
      │
      ▼  OpenCV JPEG Encoding -> Immutable Original Vault (SQLite)
      ▼  frame_hash = SHA256(encoded_jpeg_bytes)
      ▼  dhash      = 64-bit Perceptual Difference Hash
      ▼  chain_hash = SHA256("FS1-LINK|" + prev_chain_hash + "|" + frame_hash + "|" + dhash + "|" + seq + "|" + timestamp)
      ▼  Every 15 frames: Ed25519 Signed Checkpoint (Private Key strictly producer-side)

CHANNEL (Untrusted Network / Isolated Attack Simulation Overlay)
  7 Controlled Attack Scenarios on isolated sim_* tables (original vault never overwritten):
  1. Erase an Object        2. Delete Frames          3. Insert a Fake Frame
  4. Swap Frames            5. Replay Old Footage     6. Smart Chain Forgery
  7. Cut the Video Stream

VERIFIER (Viewer Side — Public Key Only)
  Ed25519 Public-Key Signature Verification + SHA-256 Recomputation + FS1-LINK Continuity
  + Session/Sequence Validation + Heartbeat Monitoring + Incident Forensics
```

---

## Key Features

- **Cinematic FrameSeal Landing Page:** Animated 3D cryptographic shield, 6-stage pipeline visualization, architecture breakdown, live backend telemetry preview, 7 attack scenarios, real-world applications, and clearly labelled future scope.
- **Forensic Operations Workspace (9 Views + Light/Dark/System Theme):**
  1. **Overview** — Live backend metrics, integrity timeline, latest sealed frame & incident.
  2. **Live Monitor** — Full-screen-capable webcam/stream preview, FPS controls, live FS1-LINK & heartbeat telemetry.
  3. **Video Analysis** — Streaming MP4/MOV/AVI upload, HTML5 preview/seek, cancellable OpenCV frame extraction, and honest 4-category **Video Authenticity Assessment** (never claims AI deepfake detection).
  4. **Frame Explorer** — Searchable frame gallery, zoom, original frame download, **Original vs Received** side-by-side SHA-256/dHash forensic diff, and **non-destructive rectangular cropping** (saved as clearly labelled derived copies).
  5. **Hash Chain** — Interactive connected FS1-LINK cryptographic block visualizer.
  6. **Signed Checkpoints** — Persistent producer Ed25519 public key viewer & 15-frame checkpoint verifier.
  7. **Incident Forensics** — Interactive 7-scenario isolated attack lab + persisted incident timeline.
  8. **Verification Reports** — Full verification runner + exportable JSON forensic report.
  9. **Settings** — Backend URL/health probe, theme selector, and session vault controls.

---

## Setup & Running Commands

### Prerequisites
- Python `3.10+`
- Node.js `18+` & `npm`

### 1. Run Backend (FastAPI + Uvicorn)

**Windows (PowerShell):**
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
- REST API: `http://localhost:8000`
- Swagger UI: `http://localhost:8000/docs`
- WebSocket: `ws://localhost:8000/ws/live`

### 2. Run Frontend (React + Vite)

```powershell
cd frontend
npm install
npm run dev
```
- Application URL: `http://localhost:5173`

### 3. Run Automated Tests (Pytest)

From repository root:
```powershell
.\backend\.venv\Scripts\pytest.exe tests -v
```

---

## Future Scope (Roadmap — Not Yet Implemented)
- Hardware Security Module (HSM) key storage integration
- External RFC-3161 / transparency-log timestamp anchoring
- Multi-camera synchronized verification
- Scalable cloud deployment
