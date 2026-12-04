"""Bulk CSV ingestion.

POST /api/batches          upload a CSV -> 202 + batch_id (processing continues in the background)
GET  /api/batches          recent batches
GET  /api/batches/{id}     progress + per-row status (the UI polls this)

Design:
  * The whole file is validated up front: headers, size, row count, encoding. A row-level problem
    (bad column count, empty raw_text) marks only that row FAILED; the rest still run.
  * Rows are persisted as PENDING in batch_rows before any work starts. That table is the queue,
    so a restart resumes where it stopped (Render's free tier has no worker dynos / Redis).
  * A semaphore caps concurrent rows; the process-wide Groq limiter caps LLM calls/minute, which is
    shared with webhook traffic so a CSV can't starve it of quota or trip 429s.
"""
from __future__ import annotations

import asyncio
import csv
import io
import logging
from collections import Counter
from dataclasses import dataclass
from typing import List, Optional, Set

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import error_response, format_validation_error
from app.config import get_settings
from app.db import SessionLocal, get_session
from app.models import Batch, BatchRow, Lead
from app.pipeline.orchestrator import ingest, spawn
from app.schemas import IngestRequest

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/batches", tags=["batches"])

REQUIRED_COLUMNS = ("source", "raw_text")
OPTIONAL_COLUMNS = ("external_id",)
FINISHED = ("DONE", "FAILED", "DUPLICATE")
_running: Set[str] = set()


# ---------------------------------------------------------------- parsing (pure, testable)
class CsvFormatError(ValueError):
    """The file as a whole is unusable (rejected with 400; nothing is processed)."""


@dataclass
class ParsedRow:
    row_number: int            # 1-based data row
    line: int                  # physical line in the file (quoted fields can span lines)
    raw: dict
    request: Optional[IngestRequest]
    error: Optional[str]


def parse_csv(text: str, max_rows: int) -> List[ParsedRow]:
    reader = csv.reader(io.StringIO(text, newline=""))
    try:
        header = next(reader)
    except StopIteration:
        raise CsvFormatError("CSV file is empty") from None
    except csv.Error as exc:
        raise CsvFormatError(f"could not parse CSV header: {exc}") from None

    cols = [h.strip().lower().lstrip("﻿") for h in header]
    missing = [c for c in REQUIRED_COLUMNS if c not in cols]
    if missing:
        raise CsvFormatError(
            f"missing required column(s) {missing}; found {cols}. Expected header: source,raw_text[,external_id]"
        )
    dupes = sorted({c for c in cols if c and cols.count(c) > 1})
    if dupes:
        raise CsvFormatError(f"duplicate column(s) in header: {dupes}")
    index = {c: cols.index(c) for c in REQUIRED_COLUMNS + OPTIONAL_COLUMNS if c in cols}

    rows: List[ParsedRow] = []
    try:
        for cells in reader:
            if not any(c.strip() for c in cells):
                continue  # ignore blank lines
            if len(rows) >= max_rows:
                raise CsvFormatError(f"too many rows: the limit is {max_rows} per file")
            raw = {k: (cells[i] if i < len(cells) else None) for k, i in index.items()}
            req, err = None, None
            if len(cells) > len(cols):
                err = f"malformed row: {len(cells)} values for {len(cols)} columns (unquoted comma?)"
            else:
                try:
                    req = IngestRequest.model_validate(
                        {**raw, "raw_text": raw.get("raw_text") if raw.get("raw_text") is not None else ""}
                    )
                except ValidationError as exc:
                    err = format_validation_error(exc)[0]
            rows.append(ParsedRow(len(rows) + 1, reader.line_num, raw, req, err))
    except csv.Error as exc:
        raise CsvFormatError(f"CSV syntax error near line {reader.line_num}: {exc}") from None

    if not rows:
        raise CsvFormatError("CSV has a header but no data rows")
    return rows


# ---------------------------------------------------------------- background worker
async def run_batch(batch_id: str) -> None:
    if batch_id in _running:
        return
    _running.add(batch_id)
    try:
        async with SessionLocal() as s:
            row_ids = (await s.execute(
                select(BatchRow.id).where(BatchRow.batch_id == batch_id, BatchRow.status == "PENDING")
                .order_by(BatchRow.row_number)
            )).scalars().all()
        sem = asyncio.Semaphore(get_settings().batch_concurrency)
        await asyncio.gather(*(_process_row(rid, sem) for rid in row_ids))
        async with SessionLocal() as s:
            batch = await s.get(Batch, batch_id)
            if batch:
                batch.status = "DONE"
                await s.commit()
        log.info("batch %s finished (%d rows processed)", batch_id, len(row_ids))
    finally:
        _running.discard(batch_id)


async def _process_row(row_id: int, sem: asyncio.Semaphore) -> None:
    async with sem:
        async with SessionLocal() as s:
            row = await s.get(BatchRow, row_id)
            row.status = "PROCESSING"
            raw, batch_id = dict(row.raw), row.batch_id
            await s.commit()
        status, error, lead_id = "FAILED", None, None
        try:
            lead, duplicate = await ingest(IngestRequest.model_validate(raw), batch_id=batch_id, channel="csv")
            status, lead_id = ("DUPLICATE" if duplicate else "DONE"), lead.id
        except Exception as exc:  # isolate: one bad row never stops the batch
            log.exception("batch row %s failed", row_id)
            error = f"{type(exc).__name__}: {exc}"[:300]
        async with SessionLocal() as s:
            row = await s.get(BatchRow, row_id)
            row.status, row.error, row.lead_id = status, error, lead_id
            await s.commit()


async def resume_unfinished_batches() -> int:
    """On startup: rows interrupted mid-flight go back to PENDING, unfinished batches restart."""
    async with SessionLocal() as s:
        await s.execute(update(BatchRow).where(BatchRow.status == "PROCESSING").values(status="PENDING"))
        ids = (await s.execute(select(Batch.id).where(Batch.status == "PROCESSING"))).scalars().all()
        await s.commit()
    for batch_id in ids:
        spawn(run_batch(batch_id))
    return len(ids)


# ---------------------------------------------------------------- endpoints
@router.post("", status_code=202)
async def upload_csv(file: UploadFile = File(...)):
    s = get_settings()
    data = await file.read(s.csv_max_bytes + 1)
    if len(data) > s.csv_max_bytes:
        return error_response(413, f"CSV exceeds {s.csv_max_bytes // 1024} KB")
    try:
        text = data.decode("utf-8-sig").replace("\x00", "")
    except UnicodeDecodeError:
        return error_response(400, "CSV must be UTF-8 encoded")
    try:
        parsed = parse_csv(text, s.csv_max_rows)
    except CsvFormatError as exc:
        return error_response(400, f"Invalid CSV: {exc}")

    async with SessionLocal() as session:
        batch = Batch(filename=(file.filename or "upload.csv")[:255], total_rows=len(parsed))
        session.add(batch)
        await session.flush()
        for p in parsed:
            session.add(BatchRow(batch_id=batch.id, row_number=p.row_number, raw=p.raw,
                                 status="FAILED" if p.error else "PENDING",
                                 error=f"line {p.line}: {p.error}" if p.error else None))
        await session.commit()
        batch_id = batch.id

    spawn(run_batch(batch_id))
    rejected = sum(1 for p in parsed if p.error)
    return JSONResponse(status_code=202, content={
        "batch_id": batch_id, "total_rows": len(parsed),
        "queued": len(parsed) - rejected, "rejected_rows": rejected,
        "status_url": f"/api/batches/{batch_id}",
    })


@router.get("")
async def list_batches(session: AsyncSession = Depends(get_session)):
    batches = (await session.execute(select(Batch).order_by(Batch.created_at.desc()).limit(20))).scalars().all()
    return [{"batch_id": b.id, "filename": b.filename, "total_rows": b.total_rows, "status": b.status,
             "created_at": b.created_at.isoformat()} for b in batches]


@router.get("/{batch_id}")
async def get_batch(batch_id: str, session: AsyncSession = Depends(get_session)):
    batch = await session.get(Batch, batch_id)
    if batch is None:
        raise HTTPException(404, "batch not found")
    result = await session.execute(
        select(BatchRow, Lead.status, Lead.routing_reason)
        .outerjoin(Lead, Lead.id == BatchRow.lead_id)
        .where(BatchRow.batch_id == batch_id).order_by(BatchRow.row_number)
    )
    rows = result.all()
    row_counts = Counter(r[0].status for r in rows)
    lead_counts = Counter(r[1] for r in rows if r[1])
    finished = sum(row_counts[k] for k in FINISHED)
    return {
        "batch_id": batch.id, "filename": batch.filename, "status": batch.status,
        "created_at": batch.created_at.isoformat(),
        "progress": {"total": batch.total_rows, "finished": finished,
                     "percent": round(100 * finished / batch.total_rows) if batch.total_rows else 100,
                     **{k.lower(): row_counts.get(k, 0) for k in ("PENDING", "PROCESSING", *FINISHED)}},
        "lead_status_counts": dict(lead_counts),
        "rows": [{
            "row_number": r.row_number, "status": r.status, "error": r.error, "lead_id": r.lead_id,
            "lead_status": lead_status, "routing_reason": reason,
            "source": (r.raw or {}).get("source"), "external_id": (r.raw or {}).get("external_id"),
            "preview": ((r.raw or {}).get("raw_text") or "")[:120],
        } for r, lead_status, reason in rows],
    }
