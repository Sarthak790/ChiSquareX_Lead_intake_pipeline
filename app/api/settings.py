"""Outbound webhook configuration.

GET  /api/settings        current config
PUT  /api/settings        set/clear outbound_webhook_url (validated by the SSRF guard on save,
                          and again on every delivery, since DNS can change after saving)
POST /api/settings/test   send a test ping to the configured URL and report the response
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_session
from app.models import AppSetting
from app.pipeline.deliver import WEBHOOK_SETTING_KEY, adapt_for_destination, get_webhook_url
from app.security.ssrf import UnsafeURLError, assert_public_url, safe_request

router = APIRouter(prefix="/api/settings", tags=["settings"])


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    outbound_webhook_url: Optional[str] = Field(None, max_length=2000)


@router.get("")
async def read_settings(session: AsyncSession = Depends(get_session)):
    return {"outbound_webhook_url": await get_webhook_url(session)}


@router.put("")
async def write_settings(body: SettingsIn, session: AsyncSession = Depends(get_session)):
    url = (body.outbound_webhook_url or "").strip() or None
    if url:
        try:
            await assert_public_url(url)
        except UnsafeURLError as exc:
            raise HTTPException(400, f"Webhook URL rejected: {exc}") from None
    row = await session.get(AppSetting, WEBHOOK_SETTING_KEY)
    if row is None:
        session.add(AppSetting(key=WEBHOOK_SETTING_KEY, value=url))
    else:
        row.value = url
    await session.commit()
    return {"outbound_webhook_url": url}


@router.post("/test")
async def test_webhook(session: AsyncSession = Depends(get_session)):
    url = await get_webhook_url(session)
    if not url:
        raise HTTPException(400, "No outbound webhook URL configured")
    s = get_settings()
    payload = {
        "event": "test", "status": "TEST", "lead_id": "test", "routing_reason": "Connectivity test",
        "extracted": {"company_name": "Test ping", "summary": "Test from Lead Triage Pipeline"},
        "sent_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        r = await safe_request("POST", url, timeout=s.webhook_timeout_s, max_redirects=0, max_bytes=2048,
                               json=adapt_for_destination(url, payload),
                               headers={"User-Agent": "LeadTriagePipeline/1.0"})
    except UnsafeURLError as exc:
        return {"success": False, "status_code": None, "error": f"blocked: {exc}"}
    except asyncio.TimeoutError:
        return {"success": False, "status_code": None, "error": f"timed out after {s.webhook_timeout_s}s"}
    except httpx.HTTPError as exc:
        return {"success": False, "status_code": None, "error": f"{type(exc).__name__}: {exc}"[:300]}
    return {"success": 200 <= r.status_code < 300, "status_code": r.status_code,
            "response_snippet": r.body[:300].decode("utf-8", errors="replace")}
