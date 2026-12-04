"""Runs one lead through every stage and records the audit trace.

Invariants:
  * The lead row is committed (status RECEIVED) BEFORE any external call, so a crash,
    timeout or restart never loses a lead.
  * Every stage appends a LeadEvent (stage, ok, detail, duration), which forms the execution trace.
  * Any unexpected exception sends the lead to NEEDS_REVIEW with an explicit reason instead of
    leaving it stuck or bubbling a 500 to the caller.
  * Webhook delivery runs as a background task, so a slow or dead destination never slows ingestion.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from typing import Optional, Set, Tuple
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import SessionLocal
from app.models import Lead, LeadEvent
from app.pipeline import pregate
from app.pipeline.deliver import deliver_lead
from app.pipeline.enrich import enrich
from app.pipeline.extract import extract
from app.pipeline.ground import ground
from app.pipeline.route import route
from app.schemas import Enrichment, Extracted, IngestRequest, Intent, LeadOut, LeadStatus

log = logging.getLogger(__name__)
_background: Set[asyncio.Task] = set()  # strong refs so tasks aren't garbage-collected mid-flight


def spawn(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)
    return task


# ---------------------------------------------------------------- dedup
def content_hash(raw_text: str) -> str:
    """Case- and whitespace-insensitive fingerprint. Source is deliberately excluded, so the
    same text arriving via UI, CSV and webhook is recognised as one lead."""
    normalized = re.sub(r"\s+", " ", raw_text.strip().lower())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


async def find_duplicate(session: AsyncSession, req: IngestRequest) -> Optional[Lead]:
    lead = (await session.execute(
        select(Lead).where(Lead.content_hash == content_hash(req.raw_text))
    )).scalar_one_or_none()
    if lead is None and req.external_id:
        lead = (await session.execute(
            select(Lead).where(Lead.source == req.source.value, Lead.external_id == req.external_id)
        )).scalar_one_or_none()
    return lead


async def create_or_get_lead(
    session: AsyncSession, req: IngestRequest, batch_id: Optional[str] = None, channel: str = "api"
) -> Tuple[Lead, bool]:
    """Returns (lead, is_duplicate). A duplicate is logged on the original lead's trace."""
    existing = await find_duplicate(session, req)
    if existing:
        session.add(LeadEvent(lead_id=existing.id, stage="ingest", ok=True,
                              detail={"duplicate_submission": True, "channel": channel,
                                      "source": req.source.value, "batch_id": batch_id}))
        await session.commit()
        return existing, True

    lead = Lead(id=str(uuid4()), source=req.source.value, raw_text=req.raw_text,
                external_id=req.external_id, content_hash=content_hash(req.raw_text),
                status=LeadStatus.RECEIVED.value, batch_id=batch_id)
    session.add(lead)
    session.add(LeadEvent(lead_id=lead.id, stage="ingest", ok=True,
                          detail={"channel": channel, "source": req.source.value,
                                  "external_id": req.external_id, "batch_id": batch_id,
                                  "chars": len(req.raw_text)}))
    try:
        await session.commit()
    except IntegrityError:
        # Race: an identical lead was inserted concurrently (unique content_hash). Return that one.
        await session.rollback()
        existing = await find_duplicate(session, req)
        if existing:
            return existing, True
        raise
    return lead, False


# ---------------------------------------------------------------- pipeline
def _ms(t0: float) -> int:
    return int((time.perf_counter() - t0) * 1000)


async def _run_pipeline(s: AsyncSession, lead: Lead) -> None:
    t0 = time.perf_counter()
    pg = pregate.check(lead.raw_text)
    s.add(LeadEvent(lead_id=lead.id, stage="pregate", ok=True, duration_ms=_ms(t0),
                    detail={"reject_reason": pg.reject_reason, "force_review": pg.force_review_reason,
                            "signals": pg.signals}))

    if pg.reject_reason:
        extracted = Extracted(intent=Intent.SPAM if pg.reject_kind == "spam" else Intent.UNKNOWN,
                              summary=f"Skipped LLM: {pg.reject_reason}")
        enrichment = Enrichment(enrichment_errors=["skipped: rejected by pre-filter"])
        decision = route(extracted, enrichment, pregate_reject=pg.reject_reason)
    else:
        t0 = time.perf_counter()
        ex = await extract(lead.raw_text, lead.source)
        s.add(LeadEvent(lead_id=lead.id, stage="extract", ok=ex.ok, duration_ms=_ms(t0),
                        detail={"model": ex.model, "attempts": ex.attempts,
                                "raw_extracted": ex.extracted.model_dump(mode="json") if ex.ok else None}))

        base = ex.extracted if ex.ok else Extracted(summary="LLM extraction failed; see trace")
        extracted, notes = ground(base, lead.raw_text)
        s.add(LeadEvent(lead_id=lead.id, stage="ground", ok=True, detail={"notes": notes}))

        t0 = time.perf_counter()
        enrichment, enrich_detail = await enrich(extracted)
        s.add(LeadEvent(lead_id=lead.id, stage="enrich", ok=not enrichment.enrichment_errors,
                        duration_ms=_ms(t0),
                        detail={**enrichment.model_dump(mode="json"), **enrich_detail}))

        decision = route(extracted, enrichment, force_review=pg.force_review_reason, extraction_ok=ex.ok)

    lead.extracted = extracted.model_dump(mode="json")
    lead.enrichment = enrichment.model_dump(mode="json")
    lead.status = decision.status.value
    lead.routing_reason = decision.reason
    s.add(LeadEvent(lead_id=lead.id, stage="route", ok=True,
                    detail={"status": decision.status.value, "reason": decision.reason}))
    await s.commit()


_in_flight: Set[str] = set()  # lead ids currently being processed in this process


async def process_lead(lead_id: str, deliver_inline: bool = False) -> None:
    """Run the full pipeline for a stored lead. Never raises. No-op if already running."""
    if lead_id in _in_flight:  # check+add has no await between them, so it is atomic in asyncio
        return
    _in_flight.add(lead_id)
    try:
        await _process_lead(lead_id, deliver_inline)
    finally:
        _in_flight.discard(lead_id)


async def _process_lead(lead_id: str, deliver_inline: bool) -> None:
    async with SessionLocal() as s:
        lead = await s.get(Lead, lead_id)
        if lead is None:
            return
        try:
            await _run_pipeline(s, lead)
        except Exception as exc:  # last-resort safety net: degrade to human review
            log.exception("pipeline failed for lead %s", lead_id)
            await s.rollback()
            lead = await s.get(Lead, lead_id)
            lead.status = LeadStatus.NEEDS_REVIEW.value
            lead.routing_reason = f"Pipeline error ({type(exc).__name__}); routed to manual review"
            if lead.extracted is None:
                lead.extracted = Extracted(summary="Pipeline error before extraction finished").model_dump(mode="json")
            if lead.enrichment is None:
                lead.enrichment = Enrichment(enrichment_errors=["pipeline aborted before enrichment"]).model_dump(mode="json")
            s.add(LeadEvent(lead_id=lead_id, stage="error", ok=False,
                            detail={"error": f"{type(exc).__name__}: {exc}"[:500]}))
            await s.commit()
        status = lead.status

    if status == LeadStatus.AUTO_QUALIFIED.value:
        if deliver_inline:
            await deliver_lead(lead_id, trigger="auto")
        else:
            spawn(deliver_lead(lead_id, trigger="auto"))


async def ingest(req: IngestRequest, *, batch_id: Optional[str] = None, channel: str = "api",
                 deliver_inline: bool = False) -> Tuple[Lead, bool]:
    """Store, dedupe and (if new) process a lead. Returns the final lead and the duplicate flag."""
    async with SessionLocal() as s:
        lead, duplicate = await create_or_get_lead(s, req, batch_id=batch_id, channel=channel)
    # A duplicate still stuck in RECEIVED was interrupted (e.g. restart mid-batch): finish it now.
    if not duplicate or lead.status == LeadStatus.RECEIVED.value:
        await process_lead(lead.id, deliver_inline=deliver_inline)
    async with SessionLocal() as s:
        return await s.get(Lead, lead.id), duplicate


async def resume_stuck_leads() -> int:
    """On startup: leads left in RECEIVED by a crash/restart are re-run (single instance assumed)."""
    async with SessionLocal() as s:
        ids = (await s.execute(select(Lead.id).where(Lead.status == LeadStatus.RECEIVED.value))).scalars().all()
    for lead_id in ids:
        spawn(process_lead(lead_id))
    return len(ids)


def lead_to_out(lead: Lead, duplicate: bool = False) -> LeadOut:
    return LeadOut(
        lead_id=lead.id,
        status=LeadStatus(lead.status),
        extracted=Extracted.model_validate(lead.extracted or {}),
        enrichment=Enrichment.model_validate(lead.enrichment or {}),
        routing_reason=lead.routing_reason or "processing",
        duplicate=duplicate,
    )
