# FrameSeal 2.0 — Security Architecture, RBAC & Trust Boundaries

> **Every Frame Sealed. Every Edit Caught.** — Team MINUSZERO  

---

## 1. Role-Based Access Control (Server-Enforced)

FrameSeal enforces role authorization strictly on the FastAPI backend (`backend/app/security/auth.py` and `backend/app/routes/auth.py`). Frontend observer guards improve UX, but backend enforcement blocks unauthorized direct HTTP, WebSocket, and WebRTC operations regardless of UI state.

| Role | Credential Type | Storage Model | Permitted Scope | Rejected Scope |
| :--- | :--- | :--- | :--- | :--- |
| **`HOST`** | Loopback Host (`127.0.0.1`/`localhost`) or Bearer `fshost_*` (mandatory when `FRAMESEAL_STRICT_HOST_AUTH=1` or from non-loopback origin) | SHA-256 hash (`auth_tokens.token_hash`) | All REST endpoints, capture start/stop, QR generation, phone commands/disconnect, verification, simulations, resets, uploads, cropping, observer mint/revoke, session shutdown | Blocked from non-loopback `host/bootstrap` (`403`) |
| **`OBSERVER`** | Single-use invite code `obsinv_*` exchanged once via `POST /api/auth/observer/exchange` -> Bearer `fsobs_*` + `HttpOnly` cookie `fs_observer_session` | Invite & session token stored ONLY as SHA-256 hashes; invite cleared after claim | Read-only REST (`GET /api/frames`, `/api/chain`, `/api/sources`, `/api/devices`, `/api/checkpoints`, `/api/incidents`, `/api/reports/export`, `/api/replay/*`, `/api/system/health`), `/ws/live`, `/ws/signaling/{ch}?role=receiver` | **All** mutating HTTP (`403`), Host pairing tokens (`403`), Camera routes (`403`), WebRTC `role=sender` (`4003`), WebRTC `remote_command` relay (`RECEIVER_CONTROL_FORBIDDEN`) |
| **`CAMERA_SOURCE`** | Scoped device secret `rec_*` minted once at single-use QR claim (`POST /api/devices/pairing-session/{token}/pair`) | SHA-256 hash (`devices.reconnect_token_hash`), plaintext cleared from SQLite | Frame ingestion (`POST /api/devices/{self}/frames`), state (`POST /api/devices/{self}/state`), heartbeat, reconnect, signaling `role=sender` for its own `channel_id` | Cross-device frame/state/signaling access (`403`), Host & Observer read routes (`403`), revoked/disconnected reconnect (`410`) |
| **`ANONYMOUS`** | Unauthenticated remote LAN caller | N/A | `GET /health`, `GET /api/health`, `GET /api/devices/ca-cert`, `GET /api/devices/network-info`, claim valid pairing QR `pair_*`, exchange valid observer `obsinv_*` | Protected Host/Observer REST (`401`), `/ws/live` (`4003`), remote signaling receiver (`4003`) |

---

## 2. Credential Hygiene & Secret Management

- **Hashed Credentials at Rest:** Host tokens (`fshost_*`), Observer invite codes (`obsinv_*`), Observer session tokens (`fsobs_*`), WebSocket tickets (`wst_*`), and Camera `reconnect_token` values (`rec_*`) are hashed with SHA-256 before persistence and compared with constant-time `secrets.compare_digest`.
- **No Long-Lived Secrets in URLs:**
  - Observer links use short-lived, single-use `?obs=<invite_code>` tokens that are claimed immediately via `POST /api/auth/observer/exchange` into an `HttpOnly`, `SameSite=Lax` cookie + tab `sessionStorage`, and immediately removed from the browser address bar with `window.history.replaceState`.
  - Authenticated `/ws/live` and WebRTC receiver connections exchange credentials via `POST /api/auth/ws-ticket` for single-use 45-second `wst_*` tickets.
- **No Secret Broadcast Leaks:** Pairing secrets (`token`, `pairing_url`), `invite_code`, and `reconnect_token` values are redacted from shared `/ws/live` events, error responses, and observer list APIs.
- **Ed25519 Private Key Isolation:** The producer signing key (`KEYS_DIR/producer_ed25519.pem`) remains server-side on disk with restrictive permissions (`0600` on POSIX) and is never served over REST or WebSockets. Only `GET /api/checkpoints/public-key` exposes the PEM public key and SHA-256 fingerprint.

---

## 3. Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VIDEOINTEGRITY_HOST` | `127.0.0.1` | FastAPI listen interface. Keep `127.0.0.1` behind the HTTPS Vite proxy unless a hardened reverse proxy fronts it. |
| `VIDEOINTEGRITY_PORT` | `8000` | FastAPI backend HTTP port. |
| `VIDEOINTEGRITY_DATA_DIR` | `backend/data` | SQLite DB, keys, uploads, crops base directory. |
| `VIDEOINTEGRITY_DB_PATH` | `backend/data/videointegrity.db` | SQLite vault database path. |
| `FRAMESEAL_KEYS_DIR` | `backend/data/keys` | Ed25519 producer keypair directory. |
| `FRAMESEAL_CHECKPOINT_INTERVAL` | `15` | Frames between signed Ed25519 checkpoints. |
| `FRAMESEAL_STRICT_HOST_AUTH` | `0` | Set to `1` to require explicit `Authorization: Bearer fshost_...` even from loopback clients (`127.0.0.1`). |
| `FRAMESEAL_HOST_SECRET` | *(unset)* | Optional static Host Bearer secret for CI/automation (if set, accepted alongside `fshost_*` tokens). |
| `FRAMESEAL_OBSERVER_INVITE_TTL` | `600` | Single-use Observer invite code TTL in seconds. |
| `FRAMESEAL_OBSERVER_SESSION_TTL` | `14400` | Observer authorized session TTL in seconds (4 hours). |
| `FRAMESEAL_WS_TICKET_TTL` | `45` | Single-use WebSocket upgrade ticket TTL in seconds. |
| `FRAMESEAL_BACKEND_URL` | `http://127.0.0.1:8000` | Frontend Vite proxy target backend URL. |
| `FRAMESEAL_HTTP_ONLY` | *(unset)* | Set to `1` ONLY for local single-machine automated testing; phones over Wi-Fi require HTTPS (`server.crt`/`server.key`). |

---

## 4. Known Honest Security Boundaries & Limitations

- **Self-Signed LAN CA:** `scripts/generate_https_certs.py` creates a local development CA (`frameseal-dev-ca.crt`). It is **not** trusted by browsers automatically; users must either trust it on their test devices or explicitly accept the browser prompt during LAN setup.
- **No TURN Server Configured:** `webrtc.js` uses local LAN host candidates plus Google STUN (`stun.l.google.com:19302`). Devices across strict symmetric NATs, cellular carriers, or AP-isolated public Wi-Fi cannot traverse P2P media without deploying a TURN relay.
- **Vite Proxy Loopback Model:** The production demo assumes Phone 1, Phone 2, and Laptop 2 communicate through the HTTPS Vite reverse proxy on port `5173`, which forwards `X-Real-IP` / `X-Forwarded-For` to Uvicorn bound on `127.0.0.1:8000`. Do not expose raw HTTP port `8000` to untrusted public networks.
- **No HSM / Hardware Enclave / RFC-3161 TSA:** Ed25519 keys protect integrity relative to the local Host's key file; external timestamping authorities and mobile hardware-backed attestation are out of scope for the current build.
