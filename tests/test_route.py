"""The routing table from the spec, as executable cases."""
import pytest

from app.pipeline.route import route
from app.schemas import Enrichment, Extracted, LeadStatus

BIZ = dict(email="neha@freightpulse.com", intent="SALES", confidence_score=0.9)
VERIFIED = Enrichment(domain_valid=True, website_live=True, website_status_code=200)


def X(**kw):
    return Extracted(**{**BIZ, **kw})


def test_auto_qualified_happy_path():
    d = route(X(), VERIFIED)
    assert d.status == LeadStatus.AUTO_QUALIFIED
    assert "verified" in d.reason


@pytest.mark.parametrize("enrichment", [
    Enrichment(domain_valid=True, website_live=False),   # MX ok, site down
    Enrichment(domain_valid=False, website_live=True),   # DNS lookup failed, site up
])
def test_either_proof_is_enough_for_business_email(enrichment):
    assert route(X(), enrichment).status == LeadStatus.AUTO_QUALIFIED


def test_partnership_qualifies():
    assert route(X(intent="PARTNERSHIP"), VERIFIED).status == LeadStatus.AUTO_QUALIFIED


def test_threshold_is_inclusive():
    assert route(X(confidence_score=0.75), VERIFIED).status == LeadStatus.AUTO_QUALIFIED
    assert route(X(confidence_score=0.74), VERIFIED).status == LeadStatus.NEEDS_REVIEW


@pytest.mark.parametrize("x,e,fragment", [
    (X(intent="SUPPORT"), VERIFIED, "SUPPORT"),
    (X(confidence_score=0.5), VERIFIED, "confidence"),
    (X(email=None), VERIFIED, "no contact email"),
    (X(email="doc@gmail.com"), Enrichment(domain_valid=True, is_free_email=True, website_live=True), "free email"),
    (X(), Enrichment(domain_valid=False, website_live=False, enrichment_errors=["NXDOMAIN"]), "unverified"),
])
def test_needs_review_cases(x, e, fragment):
    d = route(x, e)
    assert d.status == LeadStatus.NEEDS_REVIEW
    assert fragment in d.reason


def test_review_reason_lists_every_blocker():
    d = route(X(intent="SUPPORT", confidence_score=0.2, email=None), VERIFIED)
    assert "SUPPORT" in d.reason and "confidence" in d.reason and "no contact email" in d.reason


@pytest.mark.parametrize("kwargs,x", [
    ({"pregate_reject": "spam patterns matched"}, X()),
    ({}, X(intent="SPAM")),
    ({}, X(intent="UNKNOWN", email=None)),
])
def test_rejected_cases(kwargs, x):
    assert route(x, VERIFIED, **kwargs).status == LeadStatus.REJECTED


def test_unknown_intent_with_contact_goes_to_review_not_reject():
    assert route(X(intent="UNKNOWN"), VERIFIED).status == LeadStatus.NEEDS_REVIEW


def test_llm_failure_routes_to_review():
    assert route(Extracted(), Enrichment(), extraction_ok=False).status == LeadStatus.NEEDS_REVIEW


def test_prompt_injection_can_never_auto_qualify():
    d = route(X(confidence_score=1.0), VERIFIED, force_review="possible prompt injection")
    assert d.status == LeadStatus.NEEDS_REVIEW
    assert "prompt injection" in d.reason
