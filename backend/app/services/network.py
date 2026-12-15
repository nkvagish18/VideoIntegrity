"""LAN IP discovery, TLS SAN certificate generation, and mobile HTTPS URL utilities."""

from __future__ import annotations

import ipaddress
import logging
import socket
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

logger = logging.getLogger("frameseal.network")


def _is_usable_lan_ip(ip_str: str) -> bool:
    try:
        ip_obj = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if ip_obj.version != 4:
        return False
    if ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_unspecified or ip_obj.is_multicast:
        return False
    return True


def _is_virtual_subnet(ip_str: str) -> bool:
    # Deprioritize common local virtual bridge/WSL subnets so real Wi-Fi/Ethernet IPs win
    return ip_str.startswith("172.17.") or ip_str.startswith("192.168.56.") or ip_str.startswith("169.254.")


def get_lan_ipv4_addresses() -> list[str]:
    """Return active LAN IPv4 addresses sorted with primary default-route Wi-Fi/LAN IP first."""
    candidates: list[str] = []

    # 1. Primary default route address via outbound UDP connect (no packets sent)
    for target in (("192.168.1.1", 80), ("10.0.0.1", 80), ("8.8.8.8", 80)):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.settimeout(0.2)
                s.connect(target)
                local_ip = s.getsockname()[0]
                if _is_usable_lan_ip(local_ip) and local_ip not in candidates:
                    candidates.append(local_ip)
        except OSError:
            pass

    # 2. All hostname interface addresses
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addr = str(info[4][0])
            if _is_usable_lan_ip(addr) and addr not in candidates:
                candidates.append(addr)
    except OSError:
        pass

    # 3. Sort standard private Wi-Fi subnets (192.168.x.x / 10.x.x.x) before virtual bridges
    primary_hint = candidates[0] if candidates else None

    def _rank(ip: str) -> tuple[int, int, str]:
        is_primary = 0 if ip == primary_hint and not _is_virtual_subnet(ip) else 1
        is_virt = 1 if _is_virtual_subnet(ip) else 0
        is_192 = 0 if ip.startswith("192.168.") else (1 if ip.startswith("10.") else 2)
        return (is_virt, is_primary, f"{is_192}_{ip}")

    unique = list(dict.fromkeys(candidates))
    unique.sort(key=_rank)
    return unique


def _cert_covers_ips(cert_path: Path, required_ips: list[str]) -> bool:
    if not cert_path.is_file():
        return False
    try:
        cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
        now = datetime.now(timezone.utc)
        if cert.not_valid_after_utc <= now + timedelta(days=1):
            return False
        san_ext = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        existing_ips = {str(ip) for ip in san_ext.get_values_for_type(x509.IPAddress)}
        return all(ip in existing_ips for ip in required_ips)
    except Exception:
        return False


def ensure_local_https_certs(
    certs_dir: Path,
    *,
    extra_ips: Optional[list[str]] = None,
    force: bool = False,
) -> dict[str, Any]:
    """Ensure local Dev Root CA and LAN-SAN leaf server certificate exist for HTTPS mobile access."""
    certs_dir = Path(certs_dir)
    certs_dir.mkdir(parents=True, exist_ok=True)

    ca_cert_path = certs_dir / "frameseal-dev-ca.crt"
    ca_key_path = certs_dir / "frameseal-dev-ca.key"
    server_cert_path = certs_dir / "server.crt"
    server_key_path = certs_dir / "server.key"

    lan_ips = get_lan_ipv4_addresses()
    for ip in extra_ips or []:
        if _is_usable_lan_ip(ip) and ip not in lan_ips:
            lan_ips.append(ip)

    san_ips = ["127.0.0.1", *lan_ips]
    hostname = socket.gethostname()
    dns_names = list(dict.fromkeys(["localhost", hostname, f"{hostname}.local"]))

    # 1. Ensure Root CA exists
    ca_valid = ca_cert_path.is_file() and ca_key_path.is_file() and not force
    if ca_valid:
        try:
            ca_cert = x509.load_pem_x509_certificate(ca_cert_path.read_bytes())
            ca_key = serialization.load_pem_private_key(ca_key_path.read_bytes(), password=None)
            if ca_cert.not_valid_after_utc <= datetime.now(timezone.utc) + timedelta(days=7):
                ca_valid = False
        except Exception:
            ca_valid = False

    if not ca_valid:
        ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        ca_name = x509.Name(
            [
                x509.NameAttribute(NameOID.COUNTRY_NAME, "IN"),
                x509.NameAttribute(NameOID.ORGANIZATION_NAME, "FrameSeal Team MINUSZERO"),
                x509.NameAttribute(NameOID.COMMON_NAME, "FrameSeal Local Dev Root CA"),
            ]
        )
        now = datetime.now(timezone.utc)
        ca_cert = (
            x509.CertificateBuilder()
            .subject_name(ca_name)
            .issuer_name(ca_name)
            .public_key(ca_key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=825))
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
            .add_extension(
                x509.KeyUsage(
                    digital_signature=True,
                    content_commitment=False,
                    key_encipherment=False,
                    data_encipherment=False,
                    key_agreement=False,
                    key_cert_sign=True,
                    crl_sign=True,
                    encipher_only=False,
                    decipher_only=False,
                ),
                critical=True,
            )
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256())
        )
        ca_key_path.write_bytes(
            ca_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )
        ca_cert_path.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))

    # 2. Ensure leaf server cert exists and includes all active LAN IPs
    leaf_valid = (
        not force
        and server_cert_path.is_file()
        and server_key_path.is_file()
        and _cert_covers_ips(server_cert_path, san_ips)
    )
    if not leaf_valid:
        server_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        subj_name = x509.Name(
            [
                x509.NameAttribute(NameOID.ORGANIZATION_NAME, "FrameSeal Team MINUSZERO"),
                x509.NameAttribute(NameOID.COMMON_NAME, lan_ips[0] if lan_ips else "localhost"),
            ]
        )
        san_entries: list[x509.GeneralName] = [x509.DNSName(name) for name in dns_names]
        san_entries.extend(x509.IPAddress(ipaddress.ip_address(ip)) for ip in san_ips)
        san_entries.append(x509.IPAddress(ipaddress.ip_address("::1")))

        now = datetime.now(timezone.utc)
        server_cert = (
            x509.CertificateBuilder()
            .subject_name(subj_name)
            .issuer_name(ca_cert.subject)
            .public_key(server_key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=395))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(
                x509.KeyUsage(
                    digital_signature=True,
                    content_commitment=False,
                    key_encipherment=True,
                    data_encipherment=False,
                    key_agreement=False,
                    key_cert_sign=False,
                    crl_sign=False,
                    encipher_only=False,
                    decipher_only=False,
                ),
                critical=True,
            )
            .add_extension(
                x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),
                critical=False,
            )
            .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
                critical=False,
            )
            .sign(ca_key, hashes.SHA256())
        )
        server_key_path.write_bytes(
            server_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )
        server_cert_path.write_bytes(server_cert.public_bytes(serialization.Encoding.PEM))
        logger.info("Generated FrameSeal HTTPS server cert covering SAN IPs: %s", san_ips)

    return {
        "certs_dir": str(certs_dir),
        "ca_cert_path": str(ca_cert_path),
        "server_cert_path": str(server_cert_path),
        "server_key_path": str(server_key_path),
        "san_ips": san_ips,
        "san_dns": dns_names,
        "https_configured": server_cert_path.is_file() and server_key_path.is_file(),
    }


def _strip_port(host_header: str) -> str:
    if not host_header:
        return ""
    if host_header.startswith("["):
        return host_header.split("]")[0].lstrip("[")
    return host_header.split(":")[0]


def resolve_pairing_origin(
    *,
    certs_dir: Path,
    frontend_port: int = 5173,
    request_host: Optional[str] = None,
    request_scheme: Optional[str] = None,
    forwarded_proto: Optional[str] = None,
    custom_origin: Optional[str] = None,
) -> tuple[str, dict[str, Any]]:
    """Resolve an HTTPS-capable LAN origin for QR codes so phones never receive 'localhost'."""
    lan_ips = get_lan_ipv4_addresses()
    preferred_ip = lan_ips[0] if lan_ips else None
    https_ready = (certs_dir / "server.crt").is_file() and (certs_dir / "server.key").is_file()

    if custom_origin and custom_origin.strip():
        cleaned = custom_origin.strip().rstrip("/")
        if "://" not in cleaned:
            scheme = "https" if https_ready else "http"
            cleaned = f"{scheme}://{cleaned}"
        return cleaned, {
            "lan_ips": lan_ips,
            "preferred_lan_ip": preferred_ip,
            "https_configured": https_ready,
            "used_source": "custom_origin",
        }

    req_hostname = _strip_port(request_host or "")
    is_loopback = req_hostname in ("", "localhost", "127.0.0.1", "0.0.0.0", "::1")

    # Determine effective scheme: prefer HTTPS whenever certs exist or proxy forwarded https
    if forwarded_proto and "https" in forwarded_proto.lower():
        scheme = "https"
    elif request_scheme == "https" or https_ready:
        scheme = "https"
    else:
        scheme = "http"

    if not is_loopback and req_hostname:
        # Preserve non-loopback hostname/tunnel/LAN IP used by the operator
        target_host = f"{req_hostname}:{frontend_port}" if ":" not in (request_host or "") or (request_host or "").endswith(":8000") else str(request_host)
        if target_host.endswith(":443") and scheme == "https":
            target_host = req_hostname
        origin = f"{scheme}://{target_host}"
        source = "request_host"
    elif preferred_ip:
        origin = f"{scheme}://{preferred_ip}:{frontend_port}"
        source = "detected_lan_ip"
    else:
        origin = f"{scheme}://localhost:{frontend_port}"
        source = "loopback_fallback"

    return origin, {
        "lan_ips": lan_ips,
        "preferred_lan_ip": preferred_ip,
        "https_configured": https_ready,
        "used_source": source,
    }


def get_network_info(
    *,
    certs_dir: Path,
    frontend_port: int = 5173,
    backend_port: int = 8000,
    request_host: Optional[str] = None,
    request_scheme: Optional[str] = None,
    forwarded_proto: Optional[str] = None,
) -> dict[str, Any]:
    recommended_origin, meta = resolve_pairing_origin(
        certs_dir=certs_dir,
        frontend_port=frontend_port,
        request_host=request_host,
        request_scheme=request_scheme,
        forwarded_proto=forwarded_proto,
    )
    ca_exists = (certs_dir / "frameseal-dev-ca.crt").is_file()
    https_configured = bool(meta["https_configured"])
    lan_ips = list(meta["lan_ips"])
    preferred_ip = meta["preferred_lan_ip"]

    warning: Optional[str] = None
    if not https_configured:
        warning = (
            "HTTPS certificates not found. Run scripts/generate_https_certs.py before pairing phones over Wi-Fi; "
            "mobile browsers block getUserMedia() camera access on non-HTTPS LAN IPs."
        )
    elif not lan_ips:
        warning = (
            "No active Wi-Fi/LAN IPv4 address was detected. Connect laptop and phones to the same Wi-Fi network."
        )

    return {
        "https_configured": https_configured,
        "ca_cert_available": ca_exists,
        "ca_download_path": "/api/devices/ca-cert" if ca_exists else None,
        "detected_lan_ips": lan_ips,
        "preferred_lan_ip": preferred_ip,
        "frontend_port": frontend_port,
        "backend_port": backend_port,
        "recommended_pairing_origin": recommended_origin,
        "secondary_viewer_url": recommended_origin,
        "warning": warning,
    }
