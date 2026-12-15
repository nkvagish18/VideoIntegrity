<#
.SYNOPSIS
    Starts FrameSeal 2.0 securely on Laptop 1 for a 4-device HTTPS LAN demonstration.
.DESCRIPTION
    1. Verifies LAN IPv4 and generates/updates local TLS SAN certificates if needed.
    2. Binds FastAPI backend strictly to loopback 127.0.0.1 (never raw 0.0.0.0 HTTP).
    3. Launches HTTPS Vite same-origin proxy on port 5173 in a separate window.
#>

param(
    [int]$BackendPort = 8000,
    [int]$FrontendPort = 5173,
    [switch]$TrustLocalCA,
    [switch]$StrictHostAuth
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
    throw "Missing backend Python virtual environment at $VenvPython"
}

Write-Host "Step 1/3: Generating/verifying HTTPS LAN certificates..." -ForegroundColor Cyan
$certArgs = @("scripts\generate_https_certs.py")
if ($TrustLocalCA) {
    $certArgs += "--trust"
}
Push-Location $RepoRoot
try {
    & $VenvPython @certArgs
} finally {
    Pop-Location
}

Write-Host ""
Write-Host "Step 2/3: Launching FastAPI backend (127.0.0.1:$BackendPort -- loopback-only)..." -ForegroundColor Cyan
$strictVal = if ($StrictHostAuth) { "1" } else { "0" }
$backendCmd = "Set-Location '$BackendDir'; `$env:FRAMESEAL_STRICT_HOST_AUTH='$strictVal'; `$env:FRAMESEAL_FRONTEND_PORT='$FrontendPort'; .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port $BackendPort"
Start-Process powershell -ArgumentList @("-NoExit", "-Command", $backendCmd)

Write-Host "Step 3/3: Launching HTTPS Frontend + Reverse Proxy (port $FrontendPort)..." -ForegroundColor Cyan
$frontendCmd = "Set-Location '$FrontendDir'; `$env:FRAMESEAL_BACKEND_URL='http://127.0.0.1:$BackendPort'; npm run dev"
Start-Process powershell -ArgumentList @("-NoExit", "-Command", $frontendCmd)

Write-Host ""
Write-Host "FrameSeal 2.0 services started cleanly in two terminal windows." -ForegroundColor Green
Write-Host "Open on Laptop 1 (Host): https://localhost:$FrontendPort" -ForegroundColor White
Write-Host "Notice: Phone 1, Phone 2, and Laptop 2 must install or accept certs/frameseal-dev-ca.crt (self-signed certs are not auto-trusted)." -ForegroundColor Yellow
