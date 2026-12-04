"""Stage 3: live enrichment, with real network lookups and nothing mocked.

* Email domain: DNS MX lookup (falling back to an A record, the RFC 5321 "implicit MX")
* Free-provider flag: static list in app/data/free_email_domains.txt
* Company website: SSRF-guarded GET with a strict timeout; capture status code and <title>

The DNS and HTTP checks run concurrently. Any failure becomes a human-readable entry in
enrichment_errors; this stage never raises.
"""
from __future__ import annotations

import asyncio
import html
import re
import time
from functools import lru_cache
from pathlib import Path
from typing import Optional, Tuple

import dns.asyncresolver
import dns.exception
import dns.resolver
import httpx

from app.config import get_settings
from app.schemas import Enrichment, Extracted
from app.security.ssrf import UnsafeURLError, safe_request

_FREE_FILE = Path(__file__).resolve().parent.parent / "data" / "free_email_domains.txt"
_FREE_PREFIXES = ("yahoo.", "hotmail.", "outlook.", "live.", "gmx.", "yandex.")
# Status codes that prove a server exists even though it refused our bot (e.g. Cloudflare 403).
BOT_BLOCK_CODES = {401, 403, 405, 429}
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; LeadTriageBot/1.0)",
    "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
}


@lru_cache
def free_email_domains() -> frozenset:
    lines = _FREE_FILE.read_text(encoding="utf-8").splitlines()
    return frozenset(l.strip().lower() for l in lines if l.strip() and not l.startswith("#"))


def is_free_email_domain(domain: Optional[str]) -> bool:
    if not domain:
        return False
    d = domain.lower()
    return d in free_email_domains() or d.startswith(_FREE_PREFIXES)


# ---------------------------------------------------------------- DNS
async def check_mail_domain(domain: str) -> Tuple[bool, dict, Optional[str]]:
    s = get_settings()
    resolver = dns.asyncresolver.Resolver()
    resolver.timeout = resolver.lifetime = s.dns_timeout_s
    try:
        answer = await resolver.resolve(domain, "MX")
        hosts = [str(r.exchange).rstrip(".") for r in sorted(answer, key=lambda r: r.preference)]
        if not any(hosts):  # RFC 7505 "null MX": domain explicitly accepts no mail
            return False, {"mx": []}, f"{domain} publishes a null MX (accepts no email)"
        return True, {"mx": hosts[:5]}, None
    except dns.resolver.NXDOMAIN:
        return False, {}, f"email domain {domain} does not exist (NXDOMAIN)"
    except dns.resolver.NoAnswer:
        try:
            await resolver.resolve(domain, "A")
            return True, {"mx": [], "implicit_mx_via_a_record": True}, None
        except Exception:
            return False, {}, f"email domain {domain} has no MX or A records"
    except dns.exception.Timeout:
        return False, {}, f"DNS lookup for {domain} timed out after {s.dns_timeout_s}s"
    except Exception as exc:  # NoNameservers, malformed names, ...
        return False, {}, f"DNS error for {domain}: {type(exc).__name__}"


# ---------------------------------------------------------------- website
def _extract_title(body: bytes) -> Optional[str]:
    m = _TITLE_RE.search(body.decode("utf-8", errors="replace"))
    if not m:
        return None
    title = re.sub(r"\s+", " ", html.unescape(m.group(1))).strip()
    return title[:200] or None


async def check_website(domain: str) -> Tuple[dict, list]:
    s = get_settings()
    errors: list = []
    for scheme in ("https", "http"):
        url = f"{scheme}://{domain}/"
        try:
            r = await safe_request(
                "GET", url, timeout=s.http_timeout_s, max_redirects=s.http_max_redirects,
                max_bytes=s.http_max_body_bytes, headers=_HEADERS,
            )
        except asyncio.TimeoutError:
            errors.append(f"{url} timed out after {s.http_timeout_s}s")
            break  # a slow host will be slow over http too
        except UnsafeURLError as exc:
            errors.append(f"website check for {domain} not performed: {exc}")
            break
        except httpx.HTTPError as exc:
            errors.append(f"{url} failed: {type(exc).__name__}")
            continue  # TLS/connection failure: retry over plain http
        live = r.status_code < 400 or r.status_code in BOT_BLOCK_CODES
        if not live:
            errors.append(f"{url} returned HTTP {r.status_code}")
        return {
            "website_live": live,
            "website_status_code": r.status_code,
            "website_title": _extract_title(r.body),
            "final_url": r.url,
        }, errors
    return {"website_live": False, "website_status_code": None, "website_title": None}, errors


# ---------------------------------------------------------------- stage entrypoint
async def enrich(x: Extracted) -> Tuple[Enrichment, dict]:
    """Returns (Enrichment for the API, extra detail for the audit trace)."""
    t0 = time.perf_counter()
    errors: list = []
    detail: dict = {}

    email_domain = x.email.split("@", 1)[1] if x.email else None
    is_free = is_free_email_domain(email_domain)
    site_domain = x.company_domain or (email_domain if email_domain and not is_free else None)
    detail.update(email_domain=email_domain, website_target=site_domain)

    async def _noop():
        return None

    mx_res, site_res = await asyncio.gather(
        check_mail_domain(email_domain) if email_domain else _noop(),
        check_website(site_domain) if site_domain else _noop(),
        return_exceptions=True,
    )

    domain_valid = False
    if email_domain is None:
        errors.append("no email address to verify")
    elif isinstance(mx_res, BaseException):
        errors.append(f"DNS check crashed: {type(mx_res).__name__}")
    else:
        domain_valid, mx_detail, err = mx_res
        detail["dns"] = mx_detail
        if err:
            errors.append(err)

    site = {"website_live": False, "website_status_code": None, "website_title": None}
    if site_domain is None:
        errors.append("no company domain to check")
    elif isinstance(site_res, BaseException):
        errors.append(f"website check crashed: {type(site_res).__name__}")
    else:
        site, site_errors = site_res
        errors.extend(site_errors)
        detail["final_url"] = site.pop("final_url", None)

    detail["ms"] = int((time.perf_counter() - t0) * 1000)
    return Enrichment(
        domain_valid=domain_valid,
        is_free_email=is_free,
        enrichment_errors=errors,
        **site,
    ), detail
