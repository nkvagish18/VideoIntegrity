"""Generate local HTTPS TLS certificates with dynamic Wi-Fi/LAN IP SANs for FrameSeal 2.0.

Allows real smartphones (iOS Safari / Android Chrome) and secondary viewer laptops
on the same Wi-Fi network to open FrameSeal over HTTPS and grant camera access
via navigator.mediaDevices.getUserMedia().

Usage:
    .\backend\.venv\Scripts\python.exe scripts\generate_https_certs.py
"""

from __future__ import annotations

import argparse
import platform
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import CERTS_DIR, FRONTEND_PORT
from app.services.network import ensure_local_https_certs, get_lan_ipv4_addresses


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate FrameSeal local HTTPS certs for mobile camera pairing.")
    parser.add_argument("--force", action="store_true", help="Regenerate CA and server certificates cleanly.")
    parser.add_argument("--ip", action="append", default=[], help="Additional LAN IP address(es) to embed in SAN.")
    parser.add_argument(
        "--trust",
        action="store_true",
        help="On Windows, install frameseal-dev-ca.crt into CurrentUser\\Root so Chrome/Edge trust LAN HTTPS without warnings.",
    )
    args = parser.parse_args()

    result = ensure_local_https_certs(CERTS_DIR, extra_ips=args.ip, force=args.force)
    lan_ips = get_lan_ipv4_addresses()

    print("=== FrameSeal Local HTTPS Certificate Setup ===")
    print(f"Cert directory : {result['certs_dir']}")
    print(f"Dev Root CA    : {result['ca_cert_path']}")
    print(f"Server Cert    : {result['server_cert_path']}")
    print(f"Server Key     : {result['server_key_path']}")
    print(f"SAN DNS Names  : {', '.join(result['san_dns'])}")
    print(f"SAN IPv4/IPv6  : {', '.join(result['san_ips'])}")
    print("")
    if args.trust:
        if platform.system().lower() == "windows":
            print("Installing FrameSeal Local Dev Root CA into Windows CurrentUser\\Root...")
            subprocess.run(["certutil", "-user", "-addstore", "Root", result["ca_cert_path"]], check=True)
            print("Installed cleanly. Restart or refresh Chrome/Edge.")
        else:
            print(f"Trust {result['ca_cert_path']} manually in your OS keychain.")
    if lan_ips:
        print(f"Primary LAN URL (Laptop 2 & Phones): https://{lan_ips[0]}:{FRONTEND_PORT}")
    else:
        print(f"Local HTTPS URL: https://localhost:{FRONTEND_PORT}")
    print("Tip: To trust on Windows Desktop without warnings, run with --trust or click Advanced -> Proceed.")


if __name__ == "__main__":
    main()
