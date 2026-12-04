"""Test setup: fully offline and isolated.

Env vars are set BEFORE the app is imported: real env vars beat .env in pydantic-settings, so
the developer's Groq key and database are never touched by tests.
"""
import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="leadtriage-tests-")
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///" + os.path.join(_tmp, "test.db").replace("\\", "/")
os.environ["GROQ_API_KEY"] = ""               # any unpatched LLM call fails fast instead of going live
os.environ["INGEST_RATE_LIMIT"] = "10000/minute"

import time  # noqa: E402
import uuid  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.pipeline import orchestrator  # noqa: E402
from app.pipeline.extract import ExtractionResult  # noqa: E402
from app.schemas import Enrichment, Extracted  # noqa: E402


class FakeLLM:
    """Deterministic stand-in for Groq. Keyed on markers inside the raw text."""

    def __init__(self):
        self.calls = 0

    async def __call__(self, raw_text: str, source: str) -> ExtractionResult:
        self.calls += 1
        t = raw_text.lower()
        if "llm-down" in t:
            return ExtractionResult(extracted=None, attempts=[{"model": "fake", "ok": False, "kind": "timeout"}])
        email = next((w.strip(".,()") for w in raw_text.split() if "@" in w), None)
        intent = "SUPPORT" if "bug" in t else "SALES"
        return ExtractionResult(
            extracted=Extracted(contact_name="Test", email=email, intent=intent, urgency="HIGH",
                                summary="fake", confidence_score=0.9),
            model="fake", attempts=[{"model": "fake", "ok": True}],
        )


async def fake_enrich(x: Extracted):
    """Offline enrichment: domains containing 'dead' fail, free providers are flagged."""
    if not x.email:
        return Enrichment(enrichment_errors=["no email address to verify"]), {}
    domain = x.email.split("@", 1)[1]
    free = domain in ("gmail.com", "yahoo.com")
    dead = "dead" in domain
    return Enrichment(domain_valid=not dead, is_free_email=free, website_live=not (dead or free),
                      website_status_code=None if dead or free else 200,
                      enrichment_errors=[f"{domain} does not exist"] if dead else []), {}


@pytest.fixture
def fake_llm(monkeypatch):
    llm = FakeLLM()
    monkeypatch.setattr(orchestrator, "extract", llm)
    monkeypatch.setattr(orchestrator, "enrich", fake_enrich)
    return llm


@pytest.fixture
def client(fake_llm):
    with TestClient(app) as c:
        yield c


@pytest.fixture
def uniq():
    """Unique suffix so tests don't collide through deduplication."""
    return lambda: uuid.uuid4().hex[:8]


def wait_for(fn, timeout=10.0, interval=0.1):
    deadline = time.time() + timeout
    while time.time() < deadline:
        result = fn()
        if result:
            return result
        time.sleep(interval)
    raise AssertionError("condition not met in time")
