"""Stage 5: outbound webhook delivery.

Fires when a lead becomes AUTO_QUALIFIED (automatically) or APPROVED (human), and from the
manual Retry button. Every attempt is stored in webhook_deliveries for the trace.

* The URL comes from the open settings page, so it goes through the SSRF guard. Redirects are
  not followed, because a POST should not be bounced elsewhere.
* Retries: up to N attempts with exponential backoff on network errors, 5xx and 429.
  Other 4xx responses are not retried, since the payload or URL is wrong and resending won't help.
* Discord and Slack reject arbitrary JSON, so their payloads are wrapped in the shape they expect.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Optional

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import SessionLocal
from app.models import AppSetting, Lead, LeadEvent, WebhookDelivery
from app.security.ssrf import UnsafeURLError, safe_request

log = logging.getLogger(__name__)
WEBHOOK_SETTING_KEY = "outbound_webhook_url"


async def get_webhook_url(session: AsyncSession) -> Optional[str]:
    row = await session.get(AppSetting, WEBHOOK_SETTING_KEY)
    return row.value if row and row.value else None


def build_payload(lead: Lead) -> dict:
    return {
        "event": f"lead.{lead.status.lower()}",
        "lead_id": lead.id,
        "status": lead.status,
        "source": lead.source,
        "external_id": lead.external_id,
        "extracted": lead.extracted,
        "enrichment": lead.enrichment,
        "routing_reason": lead.routing_reason,
        "reviewed_by_human": lead.reviewed_by_human,
        "created_at": lead.created_at.isoformat() if lead.created_at else None,
    }


def adapt_for_destination(url: str, payload: dict) -> dict:
    """Generic URLs get the structured lead JSON as-is. Discord/Slack only accept their own
    message shapes, so they get a readable summary PLUS the structured JSON in a code block."""
    host = (httpx.URL(url).host or "").lower()
    is_discord = host.endswith(("discord.com", "discordapp.com")) and "/api/webhooks/" in url
    is_slack = host == "hooks.slack.com"
    if not (is_discord or is_slack):
        return payload
    x = payload.get("extracted") or {}
    header = (
        f"New lead {payload['status']}: {x.get('company_name') or 'Unknown company'} "
        f"({x.get('email') or 'no email'})\n"
        f"Intent: {x.get('intent')} | Urgency: {x.get('urgency')} | Budget: {x.get('budget') or 'n/a'}\n"
        f"Reason: {payload.get('routing_reason')}\n"
    )
    structured = {
        "lead_id": payload["lead_id"], "status": payload["status"], "source": payload.get("source"),
        "extracted": {k: x.get(k) for k in ("contact_name", "email", "company_name", "company_domain",
                                            "intent", "urgency", "budget", "confidence_score", "summary")},
        "enrichment": payload.get("enrichment"),
    }
    blob = json.dumps(structured, indent=1, ensure_ascii=False)
    budget = 1900 - len(header) - 12  # Discord caps content at 2000 chars
    if len(blob) > budget:  # keep the most important part if a long summary/enrichment overflows
        structured.pop("enrichment", None)
        blob = json.dumps(structured, separators=(",", ":"), ensure_ascii=False)[:budget]
    text = f"{header}```json\n{blob}\n```"
    return {"content": text} if is_discord else {"text": text}


async def deliver_lead(lead_id: str, trigger: str = "auto") -> bool:
    """Deliver one lead. Opens its own session (runs as a background task). Returns success."""
    s = get_settings()
    async with SessionLocal() as session:
        lead = await session.get(Lead, lead_id)
        if lead is None:
            return False
        url = await get_webhook_url(session)
        if not url:
            session.add(WebhookDelivery(lead_id=lead_id, url="", attempt=1, success=False,
                                        error="no outbound webhook URL configured", trigger=trigger))
            session.add(LeadEvent(lead_id=lead_id, stage="webhook", ok=False,
                                  detail={"trigger": trigger, "error": "no outbound webhook URL configured"}))
            await session.commit()
            return False

        body = adapt_for_destination(url, build_payload(lead))
        success = False
        last_error = None
        for attempt in range(1, s.webhook_max_attempts + 1):
            t0 = time.perf_counter()
            rec = WebhookDelivery(lead_id=lead_id, url=url, attempt=attempt, trigger=trigger)
            retryable = True
            try:
                r = await safe_request("POST", url, timeout=s.webhook_timeout_s, max_redirects=0,
                                       max_bytes=2048, json=body,
                                       headers={"User-Agent": "LeadTriagePipeline/1.0"})
                rec.status_code = r.status_code
                rec.response_snippet = r.body[:300].decode("utf-8", errors="replace")
                success = 200 <= r.status_code < 300
                if not success:
                    rec.error = last_error = f"HTTP {r.status_code}"
                    retryable = r.status_code >= 500 or r.status_code == 429
            except UnsafeURLError as exc:
                rec.error = last_error = f"blocked: {exc}"
                retryable = False
            except asyncio.TimeoutError:
                rec.error = last_error = f"timed out after {s.webhook_timeout_s}s"
            except httpx.HTTPError as exc:
                rec.error = last_error = f"{type(exc).__name__}: {exc}"[:300]
            rec.success = success
            session.add(rec)
            await session.commit()  # persist each attempt immediately for the trace
            log.info("webhook lead=%s attempt=%s ok=%s %sms", lead_id, attempt, success,
                     int((time.perf_counter() - t0) * 1000))
            if success or not retryable:
                break
            if attempt < s.webhook_max_attempts:
                await asyncio.sleep(2 ** (attempt - 1))  # 1s, 2s, ...

        session.add(LeadEvent(lead_id=lead_id, stage="webhook", ok=success,
                              detail={"trigger": trigger, "url": url, "attempts": attempt,
                                      "error": None if success else last_error}))
        await session.commit()
        return success
