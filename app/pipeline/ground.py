"""Stage 2: grounding, the code-level "no hallucination" check.

The prompt asks the model not to invent values; this stage verifies it did not. Every
extracted value must be traceable to the raw text (or deterministically derived from it):
  * email          must appear verbatim in the text; if the LLM missed it but the text holds
                   exactly one email, we fill it by regex
  * company_domain must appear in the text or equal the (non-free) email domain; if absent,
                   it is inferred from a non-free email domain
  * names          at least one token must appear in the text
  * budget         must appear in the text, or its leading number must
Anything failing is set to null and therefore lands in missing_fields.
"""
from __future__ import annotations

import re
from typing import List, Tuple

from app.pipeline.enrich import is_free_email_domain
from app.schemas import Extracted

EMAIL_IN_TEXT = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")


def _tokens_present(value: str, text_l: str) -> bool:
    tokens = [t for t in re.findall(r"[a-z0-9]+", value.lower()) if len(t) >= 2]
    return any(t in text_l for t in tokens)


def ground(x: Extracted, raw_text: str) -> Tuple[Extracted, List[str]]:
    text_l = raw_text.lower()
    data = x.model_dump()
    notes: List[str] = []

    # --- email
    emails_in_text = sorted({e.lower().rstrip(".") for e in EMAIL_IN_TEXT.findall(raw_text)})
    if data["email"] and data["email"] not in text_l:
        notes.append(f"email '{data['email']}' not present in text -> null")
        data["email"] = None
    if not data["email"] and len(emails_in_text) == 1:
        data["email"] = emails_in_text[0]
        notes.append("email filled from text by regex")

    # --- company_domain
    email_domain = data["email"].split("@", 1)[1] if data["email"] else None
    dom = data["company_domain"]
    if dom and is_free_email_domain(dom):
        notes.append(f"company_domain '{dom}' is a free email provider -> null")
        dom = None
    if dom and dom not in text_l and dom != email_domain:
        notes.append(f"company_domain '{dom}' not present in text -> null")
        dom = None
    if not dom and email_domain and not is_free_email_domain(email_domain):
        dom = email_domain
        notes.append(f"company_domain inferred from email domain ({email_domain})")
    data["company_domain"] = dom

    # --- names
    for f in ("contact_name", "company_name"):
        v = data[f]
        if v and not _tokens_present(v, text_l):
            notes.append(f"{f} '{v}' not present in text -> null")
            data[f] = None

    # --- budget
    b = data["budget"]
    if b and b.lower() not in text_l:
        nums = re.findall(r"\d+", b)
        if not nums or nums[0] not in raw_text:
            notes.append(f"budget '{b}' not traceable to text -> null")
            data["budget"] = None

    # Re-validate: recomputes missing_fields from the final nulls.
    return Extracted.model_validate(data), notes
