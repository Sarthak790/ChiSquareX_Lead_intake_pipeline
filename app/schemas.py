"""Pydantic contracts: what we accept from the outside world, what we accept from the LLM,
and what we return. Every untrusted input (webhook body, CSV row, LLM JSON) passes through
one of these models before the rest of the code touches it.
"""
from __future__ import annotations

import re
from enum import Enum
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


# ---------------------------------------------------------------- enums
class Source(str, Enum):
    email = "email"
    form = "form"
    dm = "dm"
    transcript = "transcript"
    other = "other"  # unknown/missing sources are normalized here rather than rejected


class Intent(str, Enum):
    SALES = "SALES"
    PARTNERSHIP = "PARTNERSHIP"
    SUPPORT = "SUPPORT"
    SPAM = "SPAM"
    UNKNOWN = "UNKNOWN"


class Urgency(str, Enum):
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"


class LeadStatus(str, Enum):
    RECEIVED = "RECEIVED"          # row written, pipeline not finished yet
    AUTO_QUALIFIED = "AUTO_QUALIFIED"
    NEEDS_REVIEW = "NEEDS_REVIEW"
    APPROVED = "APPROVED"          # human approved from NEEDS_REVIEW
    REJECTED = "REJECTED"


def normalize_source(value: object) -> Source:
    """Be liberal with `source` (it is metadata); be strict with `raw_text` (it is the payload)."""
    if isinstance(value, str):
        try:
            return Source(value.strip().lower())
        except ValueError:
            pass
    return Source.other


# ---------------------------------------------------------------- inbound
class IngestRequest(BaseModel):
    """Body of POST /api/ingest and the shape each CSV row is coerced into."""

    model_config = ConfigDict(extra="ignore")

    source: Source = Source.other
    raw_text: str
    external_id: Optional[str] = Field(default=None, max_length=200)

    @field_validator("source", mode="before")
    @classmethod
    def _source(cls, v: object) -> Source:
        return normalize_source(v)

    @field_validator("raw_text", mode="before")
    @classmethod
    def _raw_text(cls, v: object) -> str:
        # Strict: no coercion of numbers/lists/null into strings.
        if not isinstance(v, str):
            raise ValueError("raw_text must be a string")
        v = v.replace("\x00", "").strip()
        if not v:
            raise ValueError("raw_text must not be empty")
        from app.config import get_settings  # local import avoids import cycle at module load

        limit = get_settings().raw_text_max_chars
        if len(v) > limit:
            raise ValueError(f"raw_text exceeds {limit} characters")
        return v

    @field_validator("external_id", mode="before")
    @classmethod
    def _external_id(cls, v: object) -> Optional[str]:
        if v is None:
            return None
        v = str(v).strip()
        return v or None


# ---------------------------------------------------------------- LLM output
# Fields that count as "missing" when null. Computed in code, never trusted from the model.
TRACKED_FIELDS = ("contact_name", "email", "company_name", "company_domain", "budget")

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")
_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.[a-z]{2,}$")
_NULLISH = {"", "null", "none", "n/a", "na", "unknown", "not provided", "not specified", "-"}


def _clean_str(v: object) -> Optional[str]:
    """LLMs often emit "N/A", "unknown", "" instead of null. Normalize those to None."""
    if v is None:
        return None
    if not isinstance(v, str):
        v = str(v)
    v = v.strip()
    return None if v.lower() in _NULLISH else v


class Extracted(BaseModel):
    """Validated structured extraction. Used both to parse LLM output and in API responses."""

    model_config = ConfigDict(extra="ignore")

    contact_name: Optional[str] = None
    email: Optional[str] = None
    company_name: Optional[str] = None
    company_domain: Optional[str] = None
    intent: Intent = Intent.UNKNOWN
    urgency: Urgency = Urgency.LOW
    budget: Optional[str] = None
    summary: str = ""
    confidence_score: float = Field(default=0.0, ge=0.0, le=1.0)
    missing_fields: List[str] = Field(default_factory=list)

    @field_validator("contact_name", "company_name", "budget", mode="before")
    @classmethod
    def _strs(cls, v: object) -> Optional[str]:
        return _clean_str(v)

    @field_validator("email", mode="before")
    @classmethod
    def _email(cls, v: object) -> Optional[str]:
        v = _clean_str(v)
        if v is None:
            return None
        v = v.lower().strip("<>()[]\"' ")
        if v.startswith("mailto:"):
            v = v[7:]
        return v if _EMAIL_RE.match(v) else None  # invalid email -> treated as missing

    @field_validator("company_domain", mode="before")
    @classmethod
    def _domain(cls, v: object) -> Optional[str]:
        v = _clean_str(v)
        if v is None:
            return None
        v = v.lower()
        v = re.sub(r"^[a-z]+://", "", v)       # strip scheme
        v = v.split("/")[0].split("?")[0].split(":")[0].strip(".")
        if v.startswith("www."):
            v = v[4:]
        return v if _DOMAIN_RE.match(v) else None

    @field_validator("intent", "urgency", mode="before")
    @classmethod
    def _upper_enum(cls, v: object) -> object:
        return v.strip().upper() if isinstance(v, str) else v

    @field_validator("confidence_score", mode="before")
    @classmethod
    def _conf(cls, v: object) -> float:
        # Accept 0.9, "0.9", 90 (percent). Clamp instead of failing the whole extraction.
        try:
            f = float(v)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0.0
        if f > 1.0:
            f = f / 100.0 if f <= 100.0 else 1.0
        return max(0.0, min(1.0, f))

    @field_validator("summary", mode="before")
    @classmethod
    def _summary(cls, v: object) -> str:
        return (_clean_str(v) or "")[:500]

    @model_validator(mode="after")
    def _compute_missing(self) -> "Extracted":
        # Deterministic: whatever the model claimed, missing_fields reflects actual nulls.
        self.missing_fields = [f for f in TRACKED_FIELDS if getattr(self, f) is None]
        return self


class Enrichment(BaseModel):
    domain_valid: bool = False
    is_free_email: bool = False
    website_live: bool = False
    website_status_code: Optional[int] = None
    website_title: Optional[str] = None
    enrichment_errors: List[str] = Field(default_factory=list)


# ---------------------------------------------------------------- outbound
class LeadOut(BaseModel):
    """Response contract for POST /api/ingest (matches the spec) plus a `duplicate` flag."""

    lead_id: str
    status: LeadStatus
    extracted: Extracted
    enrichment: Enrichment
    routing_reason: str
    duplicate: bool = False


class ErrorResponse(BaseModel):
    error: str
    details: Optional[list] = None
