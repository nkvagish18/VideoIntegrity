# FrameSeal 2.0 — Secure Local Mobile Camera Pairing Setup Guide

## Why HTTPS Is Required for Phones

Browsers on iOS (Safari) and Android (Chrome) enforce Secure Context rules for `navigator.mediaDevices.getUserMedia()`.
- `localhost` only grants camera permissions on the device itself. On Phone 1 and Phone 2, `localhost` points to the phone rather than Laptop 1.
- Accessing Laptop 1 over a Wi-Fi LAN IP via plain `http://192.168.x.x:5173` **will block camera access** (`navigator.mediaDevices` is `undefined` or throws a security error).
- **Solution:** FrameSeal serves the frontend over **HTTPS on port `5173`** with a same-origin reverse proxy for `/api`, `/ws/live`, and `/ws/signaling/*` (`wss://`), using X.509 certificates containing your active Wi-Fi LAN IP in Subject Alternative Names (SAN).

---

## Hardware Topology

| Device | Role | URL Opened |
| :--- | :--- | :--- |
| **Laptop 1** | FrameSeal Host (Loopback FastAPI + HTTPS Vite Proxy + Control UI) | `https://localhost:5173` |
| **Laptop 2** | Read-Only Observer (server-enforced read-only WebRTC + `/ws/live`) | Single-use invite URL (`https://<LAPTOP1_LAN_IP>:5173/?tab=multidevice&role=observer&obs=...`) |
| **Phone 1** | Live Camera Source 1 (rear/front camera via WebRTC) | Scans Pairing QR #1 (`https://<LAPTOP1_LAN_IP>:5173/pair?token=...`) |
| **Phone 2** | Live Camera Source 2 (rear/front camera via WebRTC) | Scans Pairing QR #2 (`https://<LAPTOP1_LAN_IP>:5173/pair?token=...`) |

---

## Step-by-Step Deployment Procedure (Same Wi-Fi Network)

### 1. Connect All 4 Devices to the Same Wi-Fi Network
Ensure Laptop 1, Laptop 2, Phone 1, and Phone 2 are on the same local Wi-Fi SSID (avoid guest/AP-isolated Wi-Fi networks that block peer-to-peer LAN traffic).

### 2. Generate Local HTTPS Certificates with Current LAN IP SANs
Run from the repository root on **Laptop 1** whenever your Wi-Fi IP changes:
```powershell
cd C:\VideoIntegrity\VideoIntegrity
.\backend\.venv\Scripts\python.exe scripts\generate_https_certs.py
```
This creates `certs/frameseal-dev-ca.crt`, `certs/server.crt`, and `certs/server.key`, automatically embedding `localhost`, `127.0.0.1`, machine hostname, and Laptop 1's active Wi-Fi LAN IPv4 address(es).

### 3. Allow Ports Through Windows Firewall (First Time Only)
Allow inbound TCP on port `5173` (HTTPS Vite + Proxy) so Laptop 2, Phone 1, and Phone 2 can reach Laptop 1 on private Wi-Fi:
```powershell
New-NetFirewallRule -DisplayName "FrameSeal HTTPS Frontend Proxy" -Direction Inbound -LocalPort 5173 -Protocol TCP -Action Allow
```
*(Port `8000` does not need external exposure when devices connect via the same-origin HTTPS proxy on port `5173`.)*

### 4. Start Backend & HTTPS Frontend on Laptop 1
**Terminal 1 — Backend (FastAPI + Uvicorn, loopback-only for security):**
```powershell
cd C:\VideoIntegrity\VideoIntegrity\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — HTTPS Frontend & Same-Origin Proxy (Vite):**
```powershell
cd C:\VideoIntegrity\VideoIntegrity\frontend
npm run dev
```
*(Or run `.\scripts\start_demo.ps1 -TrustLocalCA` from the repo root to launch both automatically.)*
Vite automatically detects `certs/server.crt` and `certs/server.key`, listening on **`https://0.0.0.0:5173`** and forwarding `X-Real-IP` + `/api` & `/ws` cleanly over TLS/WSS to `127.0.0.1:8000`. Note: self-signed Dev CA certs are **not** automatically trusted by phones or Laptop 2 until explicitly installed or accepted below.

### 5. Trust the Local Dev CA (`frameseal-dev-ca.crt`) to Avoid `NET::ERR_CERT_AUTHORITY_INVALID`
On **Laptop 1 / Laptop 2 (Windows Chrome & Edge):**
- **Quick temporary option:** Click **Advanced -> Proceed to `<LAPTOP1_LAN_IP>` (unsafe)** once per browser session.
- **Permanent clean HTTPS option (no warning, full `https://` & `wss://` lock icon):** Install the Dev Root CA into your Windows user trust store:
  ```powershell
  certutil -user -addstore Root C:\VideoIntegrity\VideoIntegrity\certs\frameseal-dev-ca.crt
  ```
  Or run `.\backend\.venv\Scripts\python.exe scripts\generate_https_certs.py --trust` cleanly (remove anytime with `certutil -user -delstore Root "FrameSeal Local Dev Root CA"`).

On **Phone 1 / Phone 2:**
- **Android Chrome:** Tap **Advanced -> Proceed to `<IP>` (unsafe)** once, OR install `https://<LAPTOP1_LAN_IP>:5173/api/devices/ca-cert` under Android CA certificates.
- **iOS Safari (Recommended to ensure `wss://` WebRTC signaling works smoothly):**
  1. Download `https://<LAPTOP1_LAN_IP>:5173/api/devices/ca-cert` (link also inside the Connect Device modal).
  2. iOS **Settings -> General -> VPN & Device Management -> FrameSeal Local Dev Root CA -> Install**.
  3. iOS **Settings -> General -> About -> Certificate Trust Settings -> Enable full trust for FrameSeal Local Dev Root CA**.

### 6. Pair Phone 1, Phone 2, and Authorize Laptop 2 Observer
1. On **Laptop 1**, open `https://localhost:5173`, enter Workspace -> **Multi-Device Wall**.
2. Click **Pair Phone 1**, confirm the detected Wi-Fi LAN IP (`https://<LAPTOP1_LAN_IP>:5173`), and scan the QR code with **Phone 1**. Allow camera permission.
3. Click **Pair Phone 2**, generate a fresh QR code for **Phone 2**, and scan with **Phone 2**.
4. Click **Mint & Copy Observer Invite** (or **Observer QR**) and open the single-use invite link on **Laptop 2**. Laptop 2 automatically exchanges `?obs=...` for an `HttpOnly` read-only Observer session and displays synchronized feeds side-by-side.
