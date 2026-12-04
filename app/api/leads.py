"""Dashboard + human review queue.

GET   /api/leads?status=&q=          filtered list + per-status counts (tab badges)
GET   /api/leads/export.csv?status=   CSV of the active filtered view
GET   /api/leads/{id}                 full execution trace (raw input, extraction, enrichment,
                                      routing, every stage event, every webhook attempt)
PATCH /api/leads/{id}                 reviewer edits extracted fields (NEEDS_REVIEW only)
POST  /api/leads/{id}/approve         NEEDS_REVIEW -> APPROVED, fires the outbound webhook
POST  /api/leads/{id}/reject          NEEDS_REVIEW -> REJECTED
POST  /api/leads/{id}/retry-webhook   re-deliver an AUTO_QUALIFIED / APPROVED lead

Status transitions use a conditional UPDATE (… WHERE status='NEEDS_REVIEW'), so two reviewers
clicking at once can't both win, and approving twice can't fire the webhook twice.
"""
from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.db import get_session
from app.models import Lead, LeadEvent, WebhookDelivery
from app.pipeline.deliver import deliver_lead
from app.pipeline.orchestrator import spawn
from app.schemas import Extracted, Intent, LeadStatus, Urgency

router = APIRouter(prefix="/api/leads", tags=["leads"])
VALID_FILTERS = {s.value for s in LeadStatus}
DELIVERABLE = (LeadStatus.AUTO_QUALIFIED.value, LeadStatus.APPROVED.value)
EXPORT_CAP = 5000


# ---------------------------------------------------------------- serializers
def _delivery_dict(d: WebhookDelivery) -> dict:
    return {"attempt": d.attempt, "trigger": d.trigger, "success": d.success, "status_code": d.status_code,
            "error": d.error, "response_snippet": d.response_snippet, "url": d.url,
            "created_at": d.created_at.isoformat()}


def _summary(lead: Lead, last: Optional[WebhookDelivery] = None) -> dict:
    x = lead.extracted or {}
    return {
        "lead_id": lead.id, "status": lead.status, "source": lead.source, "external_id": lead.external_id,
        "created_at": lead.created_at.isoformat(), "updated_at": lead.updated_at.isoformat(),
        "contact_name": x.get("contact_name"), "email": x.get("email"), "company_name": x.get("company_name"),
        "company_domain": x.get("company_domain"), "intent": x.get("intent"), "urgency": x.get("urgency"),
        "budget": x.get("budget"), "confidence_score": x.get("confidence_score"), "summary": x.get("summary"),
        "routing_reason": lead.routing_reason, "reviewed_by_human": lead.reviewed_by_human,
        "batch_id": lead.batch_id, "raw_preview": lead.raw_text[:160],
        "webhook": None if last is None else {"success": last.success, "status_code": last.status_code,
                                              "error": last.error, "at": last.created_at.isoformat()},
    }


def _detail(lead: Lead) -> dict:
    return {
        **_summary(lead, lead.deliveries[-1] if lead.deliveries else None),
        "raw_text": lead.raw_text,
        "extracted": lead.extracted,
        "enrichment": lead.enrichment,
        "trace": [{"stage": e.stage, "ok": e.ok, "duration_ms": e.duration_ms, "detail": e.detail,
                   "at": e.created_at.isoformat()} for e in lead.events],
        "webhook_deliveries": [_delivery_dict(d) for d in lead.deliveries],
    }


# ---------------------------------------------------------------- queries
def _filtered(status: Optional[str], q: Optional[str]):
    stmt = select(Lead)
    if status and status.upper() != "ALL":
        st = status.upper()
        if st not in VALID_FILTERS:
            raise HTTPException(400, f"unknown status filter '{status}'; use ALL or one of {sorted(VALID_FILTERS)}")
        stmt = stmt.where(Lead.status == st)
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(or_(func.lower(Lead.raw_text).like(like), func.lower(Lead.routing_reason).like(like)))
    return stmt.order_by(Lead.created_at.desc())


async def _load(session: AsyncSession, lead_id: str) -> Lead:
    lead = (await session.execute(
        select(Lead).where(Lead.id == lead_id)
        .options(selectinload(Lead.events), selectinload(Lead.deliveries))
        .execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if lead is None:
        raise HTTPException(404, "lead not found")
    return lead


async def _last_deliveries(session: AsyncSession, lead_ids: list) -> dict:
    if not lead_ids:
        return {}
    rows = (await session.execute(
        select(WebhookDelivery).where(WebhookDelivery.lead_id.in_(lead_ids)).order_by(WebhookDelivery.id)
    )).scalars().all()
    return {d.lead_id: d for d in rows}  # later rows overwrite earlier -> latest attempt per lead


# ---------------------------------------------------------------- list / export
@router.get("")
async def list_leads(
    status: str = "ALL", q: Optional[str] = None,
    limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
    session: AsyncSession = Depends(get_session),
):
    stmt = _filtered(status, q)
    total = (await session.execute(select(func.count()).select_from(stmt.order_by(None).subquery()))).scalar_one()
    leads = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    last = await _last_deliveries(session, [l.id for l in leads])
    counts = dict((await session.execute(select(Lead.status, func.count()).group_by(Lead.status))).all())
    counts["ALL"] = sum(counts.values())
    return {"items": [_summary(l, last.get(l.id)) for l in leads], "total": total, "counts": counts}


EXPORT_COLUMNS = [
    "lead_id", "created_at", "status", "source", "external_id", "contact_name", "email", "company_name",
    "company_domain", "intent", "urgency", "budget", "confidence_score", "summary", "missing_fields",
    "domain_valid", "is_free_email", "website_live", "website_status_code", "website_title",
    "enrichment_errors", "routing_reason", "reviewed_by_human", "webhook_delivered", "raw_text",
]


def _safe_cell(v) -> str:
    """Neutralise spreadsheet formula injection (=, +, -, @ at cell start) in untrusted text."""
    if v is None:
        return ""
    if isinstance(v, (list, tuple)):
        v = "; ".join(map(str, v))
    v = str(v)
    return "'" + v if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


@router.get("/export.csv")
async def export_csv(status: str = "ALL", q: Optional[str] = None, session: AsyncSession = Depends(get_session)):
    leads = (await session.execute(_filtered(status, q).limit(EXPORT_CAP))).scalars().all()
    last = await _last_deliveries(session, [l.id for l in leads])
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(EXPORT_COLUMNS)
    for l in leads:
        x, e, d = l.extracted or {}, l.enrichment or {}, last.get(l.id)
        row = {**x, **e, "lead_id": l.id, "created_at": l.created_at.isoformat(), "status": l.status,
               "source": l.source, "external_id": l.external_id, "routing_reason": l.routing_reason,
               "reviewed_by_human": l.reviewed_by_human, "webhook_delivered": bool(d and d.success),
               "raw_text": l.raw_text}
        w.writerow([_safe_cell(row.get(c)) for c in EXPORT_COLUMNS])
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return Response(
        content="﻿" + buf.getvalue(),  # BOM so Excel opens UTF-8 correctly
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="leads_{status.lower()}_{stamp}.csv"'},
    )


# ---------------------------------------------------------------- detail / review
@router.get("/{lead_id}")
async def get_lead(lead_id: str, session: AsyncSession = Depends(get_session)):
    return _detail(await _load(session, lead_id))


class LeadEdit(BaseModel):
    """Fields a reviewer may correct. Omitted = unchanged; explicit null = clear."""
    model_config = ConfigDict(extra="forbid")

    contact_name: Optional[str] = Field(None, max_length=200)
    email: Optional[str] = Field(None, max_length=320)
    company_name: Optional[str] = Field(None, max_length=200)
    company_domain: Optional[str] = Field(None, max_length=253)
    budget: Optional[str] = Field(None, max_length=100)
    intent: Optional[Intent] = None
    urgency: Optional[Urgency] = None
    summary: Optional[str] = Field(None, max_length=500)


@router.patch("/{lead_id}")
async def edit_lead(lead_id: str, edit: LeadEdit, session: AsyncSession = Depends(get_session)):
    lead = await _load(session, lead_id)
    if lead.status != LeadStatus.NEEDS_REVIEW.value:
        raise HTTPException(409, f"only NEEDS_REVIEW leads can be edited (this lead is {lead.status})")
    changes = edit.model_dump(exclude_unset=True, mode="json")
    if not changes:
        raise HTTPException(400, "no fields to update")
    before = dict(lead.extracted or {})
    merged = Extracted.model_validate({**before, **changes})
    for f in ("email", "company_domain"):  # the validators null out bad values; tell the human instead
        if changes.get(f) and getattr(merged, f) is None:
            raise HTTPException(400, f"'{changes[f]}' is not a valid {f.replace('_', ' ')}")
    after = merged.model_dump(mode="json")
    diff = {k: [before.get(k), after.get(k)] for k in changes if before.get(k) != after.get(k)}
    lead.extracted = after
    session.add(LeadEvent(lead_id=lead.id, stage="review", ok=True, detail={"action": "edit", "changes": diff}))
    await session.commit()
    return _detail(await _load(session, lead_id))


async def _transition(session: AsyncSession, lead_id: str, to: LeadStatus, action: str) -> Lead:
    lead = await _load(session, lead_id)
    # Capture plain values now: after rollback() the ORM object is expired, and touching it would
    # trigger a sync lazy-load (MissingGreenlet under asyncio).
    original, current = lead.routing_reason, lead.status
    res = await session.execute(
        update(Lead)
        .where(Lead.id == lead_id, Lead.status == LeadStatus.NEEDS_REVIEW.value)
        .values(status=to.value, reviewed_by_human=True, updated_at=datetime.now(timezone.utc),
                routing_reason=f"{action.capitalize()}d by human reviewer. Original routing: {original}")
    )
    if res.rowcount == 0:
        await session.rollback()
        raise HTTPException(409, f"only NEEDS_REVIEW leads can be {action}d (this lead is {current})")
    session.add(LeadEvent(lead_id=lead_id, stage="review", ok=True,
                          detail={"action": action, "from": LeadStatus.NEEDS_REVIEW.value, "to": to.value}))
    await session.commit()
    return await _load(session, lead_id)


@router.post("/{lead_id}/approve")
async def approve_lead(lead_id: str, session: AsyncSession = Depends(get_session)):
    lead = await _transition(session, lead_id, LeadStatus.APPROVED, "approve")
    spawn(deliver_lead(lead_id, trigger="approve"))
    return {**_detail(lead), "webhook_scheduled": True}


@router.post("/{lead_id}/reject")
async def reject_lead(lead_id: str, session: AsyncSession = Depends(get_session)):
    return _detail(await _transition(session, lead_id, LeadStatus.REJECTED, "reject"))


@router.post("/{lead_id}/retry-webhook")
async def retry_webhook(lead_id: str, session: AsyncSession = Depends(get_session)):
    lead = await _load(session, lead_id)
    if lead.status not in DELIVERABLE:
        raise HTTPException(409, f"only AUTO_QUALIFIED or APPROVED leads are delivered (this lead is {lead.status})")
    success = await deliver_lead(lead_id, trigger="retry")  # inline: the user is waiting for the result
    lead = await _load(session, lead_id)
    return {"success": success, "latest": _delivery_dict(lead.deliveries[-1]) if lead.deliveries else None,
            "lead": _detail(lead)}
