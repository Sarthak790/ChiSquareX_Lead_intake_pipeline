"""SSRF guard for every outbound HTTP request whose URL comes from untrusted input.

Two places need it:
  * website enrichment: the domain comes from the lead text, which anyone can write;
  * outbound webhook: the URL is typed into an open, login-free settings page.
Without a guard, "company domain: 169.254.169.254" or a webhook to http://localhost:8000
would make our server probe its own cloud metadata / internal network.

Defences:
  * only http/https, only ports 80/443, no user:pass@ credentials;
  * resolve the hostname ourselves and reject if ANY address is not globally routable
    (private, loopback, link-local, CGNAT, reserved, multicast, IPv4-mapped IPv6);
  * follow redirects manually, re-validating every hop (a public URL may 302 to localhost);
  * cap the response body and the total wall-clock time.
Known residual risk: DNS rebinding between our check and httpx's own resolution
(a hardening item: pin the connection to the vetted IP).
"""
from __future__ import annotations

import asyncio
import ipaddress
import socket
from dataclasses import dataclass
from typing import Any, Optional

import httpx

ALLOWED_SCHEMES = {"http", "https"}
ALLOWED_PORTS = {80, 443}
BLOCKED_HOST_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet")


class UnsafeURLError(ValueError):
    """URL rejected before any request was sent (unsafe target or unresolvable host)."""


def _is_public(ip: ipaddress._BaseAddress) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


async def assert_public_url(url: str, *, dns_timeout: float = 3.0) -> httpx.URL:
    try:
        u = httpx.URL(url)
    except Exception as exc:  # httpx raises InvalidURL and friends
        raise UnsafeURLError(f"malformed URL: {exc}") from None

    if u.scheme not in ALLOWED_SCHEMES:
        raise UnsafeURLError(f"scheme '{u.scheme}' not allowed (http/https only)")
    if u.userinfo:
        raise UnsafeURLError("credentials in URL are not allowed")
    if u.port is not None and u.port not in ALLOWED_PORTS:
        raise UnsafeURLError(f"port {u.port} not allowed (80/443 only)")

    host = (u.host or "").lower().rstrip(".")
    if not host:
        raise UnsafeURLError("URL has no host")
    if host == "localhost" or host.endswith(BLOCKED_HOST_SUFFIXES):
        raise UnsafeURLError(f"host '{host}' is internal")

    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if not _is_public(literal):
            raise UnsafeURLError(f"address {literal} is not public")
        return u

    if "." not in host:
        raise UnsafeURLError(f"single-label host '{host}' not allowed")

    port = u.port or (443 if u.scheme == "https" else 80)
    loop = asyncio.get_running_loop()
    try:
        infos = await asyncio.wait_for(
            loop.getaddrinfo(host, port, type=socket.SOCK_STREAM), timeout=dns_timeout
        )
    except asyncio.TimeoutError:
        raise UnsafeURLError(f"DNS lookup for {host} timed out") from None
    except socket.gaierror:
        raise UnsafeURLError(f"host {host} does not resolve") from None

    if not infos:
        raise UnsafeURLError(f"host {host} does not resolve")
    for info in infos:
        addr = ipaddress.ip_address(info[4][0].split("%")[0])  # strip IPv6 zone id
        if not _is_public(addr):
            raise UnsafeURLError(f"host {host} resolves to non-public address {addr}")
    return u


@dataclass
class SafeResponse:
    status_code: int
    url: str          # final URL after redirects
    body: bytes       # at most max_bytes
    headers: httpx.Headers
    redirects: int


async def safe_request(
    method: str,
    url: str,
    *,
    timeout: float,
    max_redirects: int = 3,
    max_bytes: int = 64 * 1024,
    json: Optional[Any] = None,
    headers: Optional[dict] = None,
) -> SafeResponse:
    """Send a request with SSRF checks on every hop. `timeout` bounds the WHOLE operation.

    Raises UnsafeURLError (blocked / unresolvable), asyncio.TimeoutError, or httpx.HTTPError.
    """

    async def _run() -> SafeResponse:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            current, m, body = url, method.upper(), json
            hop = 0
            while True:
                vetted = await assert_public_url(current)
                async with client.stream(m, vetted, json=body, headers=headers) as resp:
                    if resp.has_redirect_location and hop < max_redirects:
                        current = str(vetted.join(resp.headers["location"]))
                        if resp.status_code in (301, 302, 303) and m != "GET":
                            m, body = "GET", None
                        hop += 1
                        continue
                    buf = bytearray()
                    async for chunk in resp.aiter_bytes():
                        buf.extend(chunk)
                        if len(buf) >= max_bytes:
                            break
                    return SafeResponse(resp.status_code, str(vetted), bytes(buf[:max_bytes]), resp.headers, hop)

    return await asyncio.wait_for(_run(), timeout=timeout)
