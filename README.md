# FRAMESEAL 2.0 — Real-Time Cryptographic Video Integrity & Tamper Detection

> **Every Frame Sealed. Every Edit Caught.**
> **Team MINUSZERO**

**FrameSeal 2.0** is a real-time multi-source video integrity and forensic platform built on **backend-authoritative SHA-256 frame fingerprinting**, **64-bit perceptual difference hashing (`dHash`)**, **FS1-LINK cryptographic hash chaining**, **per-source independent sequence tracking**, and **Ed25519 digitally signed checkpoints** (every 15 frames).

---

## Core Architecture

```text
CAMERA & MEDIA SOURCES
  Phone 1 + Phone 2 (HTTPS QR Pairing -> WebRTC Video + Timed Sealed Frames)
  Laptop Webcam / File Stream / Uploaded Video (MP4, MOV, AVI)
      │
      ▼  Backend Trusted Ingest Boundary (FastAPI + OpenCV + SQLite Vault)
         • Client hashes NEVER trusted — SHA-256 recomputed strictly server-side
         • frame_hash = SHA256(original_encoded_bytes)
         • dhash      = 64-bit Perceptual Difference Hash
         • source_chain_hash + global FS1-LINK chain digest
         • Every 15 frames: Ed25519 Signed Checkpoint (Private Key producer-side only)

ISOLATED ATTACK SIMULATION LAB (sim_* Tables)
  7 Controlled Attack Modes executed on isolated copies — production vault stays untouched:
  1. Pixel Manipulation       2. Frame Deletion          3. Fake Frame Insertion
  4. Frame Swap / Reordering  5. Earlier Frame Replay    6. Chain Hash Alteration
  7. Signed Checkpoint Alteration

MULTI-LAPTOP VERIFICATION & FORENSIC WORKSPACE
  Laptop 1 (Host + Proxy) & Laptop 2 (Secondary Viewer synced via WebSocket /ws/live)
  12 Views: Overview • Live Surveillance • Device Manager (QR + WebRTC) • Video Verification •
            Attack Simulation Lab • Forensic Replay • 3D Hash Chain (React Three Fiber) •
            Frame Explorer • Signed Checkpoints • Incident Forensics • Reports • Settings
```

---

## Setup & Exact Startup Commands (Windows / PowerShell)

### Prerequisites
- Python `3.11` (`backend/.venv`)
- Node.js `18+` & `npm`

### 1. Generate & Trust Local HTTPS Certificates (Required for Mobile Cameras)
Phone browsers (`iOS Safari`, `Android Chrome`) block `getUserMedia()` camera access on plain `http://<LAN_IP>` origins.

Run from the repository root (`C:\VideoIntegrity\VideoIntegrity`):
```powershell
.\backend\.venv\Scripts\python.exe scripts\generate_https_certs.py --trust
```
- Creates `certs/frameseal-dev-ca.crt`, `certs/server.crt`, and `certs/server.key` with your active Wi-Fi LAN IPv4 address in X.509 SANs.
- `--trust` adds the dev root CA into your Windows user trust store so Chrome/Edge avoid `NET::ERR_CERT_AUTHORITY_INVALID`.
- See [Mobile HTTPS Setup Guide](docs/MOBILE_HTTPS_SETUP.md) for iOS/Android CA trust and firewall setup.

### 2. Start Backend (Terminal 1 — Loopback Only by Default)
```powershell
cd C:\VideoIntegrity\VideoIntegrity\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```
> **Security Default:** FastAPI listens strictly on `127.0.0.1:8000` (`VIDEOINTEGRITY_HOST=127.0.0.1`) and relies on the HTTPS Vite reverse proxy on port `5173` forwarding `X-Real-IP`/`X-Forwarded-Proto`. Never expose raw HTTP port `8000` directly to public or untrusted networks. If port `8000` conflicts with Windows reserved ports (`WinError 10013`), set `$env:FRAMESEAL_BACKEND_URL="http://127.0.0.1:8001"` before `npm run dev` and launch Uvicorn on `--port 8001`.

### 3. Start HTTPS Frontend & Proxy (Terminal 2) — or Use One-Command Script
```powershell
cd C:\VideoIntegrity\VideoIntegrity\frontend
npm run dev
```
Or pre-check your LAN IP, certs & firewall and launch both services in two PowerShell terminals cleanly:
```powershell
cd C:\VideoIntegrity\VideoIntegrity
.\scripts\check_demo_network.ps1
.\scripts\start_demo.ps1 -TrustLocalCA
```
- **Laptop 1 Host URL:** `https://localhost:5173` (`HOST` role — full session, capture, verification, simulation & revocation controls)
- **Laptop 2 Observer URL:** Generate a single-use invite via **Mint & Copy Observer Invite** on Laptop 1 (`?tab=multidevice&role=observer&obs=...` -> claims a scoped `HttpOnly` + Bearer `OBSERVER` session, scrubs the URL code, enforces read-only access server-side)
- **Phone 1 / Phone 2:** Scan single-use QR codes displayed in **Multi-Device Wall** (`https://<LAPTOP1_LAN_IP>:5173/pair?token=...` -> scoped `CAMERA_SOURCE` `reconnect_token` hashed at rest)

---

## Documentation Index

- [**Four-Device Live Demonstration Guide (16-Step Choreography)**](docs/FOUR_DEVICE_DEMO.md)
- [**Security Architecture, RBAC Roles & Environment Variables**](docs/SECURITY.md)
- [**Mobile HTTPS & Dev CA Trust Setup**](docs/MOBILE_HTTPS_SETUP.md)
- [**Troubleshooting & Failure Recovery**](docs/TROUBLESHOOTING.md)
- [**API & Cryptographic Contract**](docs/API_CONTRACT.md)

---

## Automated Verification Commands

### Backend & Security Test Suite (Pytest)
```powershell
cd C:\VideoIntegrity\VideoIntegrity
.\backend\.venv\Scripts\python.exe -m pytest tests -v
```

### Frontend Production Build (Vite)
```powershell
cd C:\VideoIntegrity\VideoIntegrity\frontend
npm run build
```

---

## Known Limitations & Future Scope (Roadmap)
- **Local Dev CA Requires Manual Trust / Browser Acceptance:** Self-signed LAN certificates (`certs/frameseal-dev-ca.crt`) are not trusted automatically by mobile or secondary devices until installed or accepted cleanly.
- **No TURN Relay Server Configured:** WebRTC uses local LAN host candidates plus public STUN; restrictive NAT/AP-isolated Wi-Fi networks require a local router/hotspot without client isolation.
- **Future Scope (Not Yet Implemented):** Hardware Security Module (HSM) key storage, external RFC-3161 / transparency-log timestamp anchoring, hardware-enforced mobile camera enclave signing, and multi-region cloud vault replication.
