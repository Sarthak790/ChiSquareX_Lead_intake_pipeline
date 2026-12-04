"""Database tables.

leads              one row per unique lead; written BEFORE any external call so nothing is dropped
lead_events        append-only audit trace (one row per pipeline stage)
batches/batch_rows CSV uploads; batch_rows doubles as a durable work queue
webhook_deliveries every outbound POST attempt, for the trace and the Retry button
app_settings       key/value config editable from the UI (outbound webhook URL)
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional
from uuid import uuid4

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

# JSONB on Postgres, plain JSON on SQLite.
JSONType = JSON().with_variant(JSONB(), "postgresql")


def _uuid() -> str:
    return str(uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Lead(Base):
    __tablename__ = "leads"
    __table_args__ = (UniqueConstraint("source", "external_id", name="uq_lead_source_external_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    source: Mapped[str] = mapped_column(String(20), index=True)
    raw_text: Mapped[str] = mapped_column(Text)
    external_id: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    # sha256 of normalized raw_text; unique => same text via UI/CSV/webhook is one lead
    content_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)

    status: Mapped[str] = mapped_column(String(20), index=True, default="RECEIVED")
    extracted: Mapped[Optional[dict]] = mapped_column(JSONType, nullable=True)
    enrichment: Mapped[Optional[dict]] = mapped_column(JSONType, nullable=True)
    routing_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reviewed_by_human: Mapped[bool] = mapped_column(Boolean, default=False)

    batch_id: Mapped[Optional[str]] = mapped_column(ForeignKey("batches.id"), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    events: Mapped[list["LeadEvent"]] = relationship(
        back_populates="lead", order_by="LeadEvent.id", cascade="all, delete-orphan"
    )
    deliveries: Mapped[list["WebhookDelivery"]] = relationship(
        back_populates="lead", order_by="WebhookDelivery.id", cascade="all, delete-orphan"
    )


class LeadEvent(Base):
    __tablename__ = "lead_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    lead_id: Mapped[str] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    stage: Mapped[str] = mapped_column(String(20))  # ingest|pregate|extract|ground|enrich|route|webhook|review
    ok: Mapped[bool] = mapped_column(Boolean, default=True)
    detail: Mapped[Optional[dict]] = mapped_column(JSONType, nullable=True)
    duration_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    lead: Mapped[Lead] = relationship(back_populates="events")


class Batch(Base):
    __tablename__ = "batches"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    filename: Mapped[str] = mapped_column(String(255))
    total_rows: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(20), default="PROCESSING")  # PROCESSING|DONE
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    rows: Mapped[list["BatchRow"]] = relationship(
        back_populates="batch", order_by="BatchRow.row_number", cascade="all, delete-orphan"
    )


class BatchRow(Base):
    __tablename__ = "batch_rows"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    batch_id: Mapped[str] = mapped_column(ForeignKey("batches.id", ondelete="CASCADE"), index=True)
    row_number: Mapped[int] = mapped_column(Integer)  # 1-based data row (header excluded)
    raw: Mapped[dict] = mapped_column(JSONType)       # the row exactly as parsed
    status: Mapped[str] = mapped_column(String(20), index=True, default="PENDING")
    # PENDING | PROCESSING | DONE | FAILED | DUPLICATE
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    lead_id: Mapped[Optional[str]] = mapped_column(ForeignKey("leads.id"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    batch: Mapped[Batch] = relationship(back_populates="rows")


class WebhookDelivery(Base):
    __tablename__ = "webhook_deliveries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    lead_id: Mapped[str] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    url: Mapped[str] = mapped_column(Text)
    attempt: Mapped[int] = mapped_column(Integer, default=1)
    success: Mapped[bool] = mapped_column(Boolean, default=False)
    status_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    response_snippet: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    trigger: Mapped[str] = mapped_column(String(20), default="auto")  # auto|approve|retry
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    lead: Mapped[Lead] = relationship(back_populates="deliveries")


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)
