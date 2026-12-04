"""SSRF guard. Only literal IPs / static rules are used, so no DNS or network is needed."""
import pytest

from app.security.ssrf import UnsafeURLError, assert_public_url


@pytest.mark.parametrize("url", [
    "http://127.0.0.1/",
    "http://localhost/",
    "http://api.localhost/",
    "http://10.0.0.5/",
    "http://172.16.3.4/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data",   # cloud metadata
    "http://100.64.0.1/",                        # carrier-grade NAT
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",                # IPv4-mapped IPv6
    "http://[fe80::1]/",
    "http://224.0.0.1/",                         # multicast
    "http://intranet/",                          # single-label host
    "http://printer.local/",
    "file:///etc/passwd",
    "ftp://example.com/",
    "gopher://example.com/",
    "https://user:pass@example.com/",
    "http://8.8.8.8:22/",                        # non-web port
    "not a url",
])
async def test_blocked(url):
    with pytest.raises(UnsafeURLError):
        await assert_public_url(url)


@pytest.mark.parametrize("url", ["http://8.8.8.8/", "https://1.1.1.1:443/x"])
async def test_public_literal_ip_allowed(url):
    assert (await assert_public_url(url)).host
