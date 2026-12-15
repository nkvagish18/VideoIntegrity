<#
.SYNOPSIS
    Pre-flight Windows diagnostic script for FrameSeal 2.0 4-Device HTTPS LAN Demonstration.
.DESCRIPTION
    Checks Python venv, Node.js, active LAN IPv4 addresses, TLS SAN certificate readiness,
    Windows Firewall inbound rules for port 5173, and TCP port availability without
    exposing any private keys or session secrets.
#>

param(
    [int]$BackendPort = 8000,
    [int]$FrontendPort = 5173
)

$ErrorActionPreference = "Continue"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $RepoRoot "backend\.venv\Scripts\python.exe"
$CertsDir = Join-Path $RepoRoot "certs"

Write-Host "=== FrameSeal 2.0 Four-Device LAN Readiness Check ===" -ForegroundColor Cyan

# 1. Python & Node runtime check
if (Test-Path $VenvPython) {
    $pyVer = & $VenvPython --version 2>&1
    Write-Host "[OK] Python venv : $pyVer" -ForegroundColor Green
} else {
    Write-Host "[FAIL] Missing backend venv at $VenvPython" -ForegroundColor Red
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
    Write-Host "[OK] Node.js     : $(& node --version)" -ForegroundColor Green
} else {
    Write-Host "[FAIL] Node.js not found on PATH" -ForegroundColor Red
}

# 2. Discover active non-loopback IPv4 LAN addresses & certificate SAN check
if (Test-Path $VenvPython) {
    $netScript = @"
import json, sys
sys.path.insert(0, r'$RepoRoot\backend')
from pathlib import Path
from app.services.network import get_lan_ipv4_addresses, _cert_covers_ips
ips = get_lan_ipv4_addresses()
cert_path = Path(r'$CertsDir\server.crt')
ca_path = Path(r'$CertsDir\frameseal-dev-ca.crt')
print(json.dumps({
    'lan_ips': ips,
    'ca_exists': ca_path.is_file(),
    'cert_exists': cert_path.is_file(),
    'cert_covers_lan': bool(ips) and _cert_covers_ips(cert_path, ['127.0.0.1', ips[0]]) if cert_path.is_file() else False,
}))
"@
    $netJson = & $VenvPython -c $netScript 2>$null | ConvertFrom-Json
    if ($netJson.lan_ips -and $netJson.lan_ips.Count -gt 0) {
        Write-Host "[OK] Active LAN IPv4s : $($netJson.lan_ips -join ', ')" -ForegroundColor Green
        $PrimaryIp = $netJson.lan_ips[0]
    } else {
        Write-Host "[WARN] No active LAN IPv4 address detected (connect Laptop 1 to Wi-Fi)" -ForegroundColor Yellow
        $PrimaryIp = "localhost"
    }

    if ($netJson.ca_exists -and $netJson.cert_exists) {
        if ($netJson.cert_covers_lan) {
            Write-Host "[OK] HTTPS TLS certs cover 127.0.0.1 and $PrimaryIp" -ForegroundColor Green
        } else {
            Write-Host "[WARN] Server certificate does not cover $PrimaryIp -- re-run: .\backend\.venv\Scripts\python.exe scripts\generate_https_certs.py --trust" -ForegroundColor Yellow
        }
    } else {
        Write-Host "[FAIL] HTTPS certificates missing in $CertsDir" -ForegroundColor Red
        Write-Host "       Run: .\\backend\\.venv\\Scripts\\python.exe scripts\\generate_https_certs.py --trust" -ForegroundColor Yellow
    }
}

# 3. Port availability check
foreach ($p in @($BackendPort, $FrontendPort)) {
    $listeners = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if ($listeners) {
        Write-Host "[INFO] Port $p already listening (PID: $(($listeners | Select-Object -First 1).OwningProcess))" -ForegroundColor Cyan
    } else {
        Write-Host "[OK] Port $p is free" -ForegroundColor Green
    }
}

# 4. Windows Firewall check for HTTPS frontend proxy port
$fwRule = Get-NetFirewallPortFilter -Protocol TCP -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -eq "$FrontendPort" } |
    Get-NetFirewallRule -ErrorAction SilentlyContinue |
    Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' }

if ($fwRule) {
    Write-Host "[OK] Inbound firewall allow rule found for TCP port $FrontendPort" -ForegroundColor Green
} else {
    Write-Host "[WARN] No explicit inbound firewall rule detected for TCP port $FrontendPort" -ForegroundColor Yellow
    Write-Host "       If Phone 1 / Phone 2 / Laptop 2 time out, run in elevated PowerShell:" -ForegroundColor Yellow
    Write-Host "       New-NetFirewallRule -DisplayName `"FrameSeal HTTPS Proxy`" -Direction Inbound -LocalPort $FrontendPort -Protocol TCP -Action Allow" -ForegroundColor Gray
}

Write-Host ""
Write-Host "Security Reminder:" -ForegroundColor Cyan
Write-Host "  * Keep Uvicorn bound ONLY to 127.0.0.1:$BackendPort (never expose raw HTTP backend publicly)."
Write-Host "  * Self-signed Dev Root CA certs are NOT auto-trusted by phones or Laptop 2 until installed or accepted."
Write-Host "  * Laptop 1 Host UI : https://localhost:$FrontendPort"
Write-Host "  * Laptop 2 / Phones: https://${PrimaryIp}:$FrontendPort (via generated single-use invite/QR)"
