"""Async database engine + session factory.

Prod: Supabase Postgres through the transaction pooler (PgBouncer, port 6543).
Local/tests: SQLite via aiosqlite, so the app runs with zero external setup.
"""
from __future__ import annotations

from typing import AsyncIterator
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    pass


def _normalize_url(url: str) -> str:
    # Supabase hands out postgresql:// (or postgres://); SQLAlchemy needs the async driver named.
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix):]
    return url


def _build_engine():
    url = _normalize_url(get_settings().database_url)
    if url.startswith("postgresql+asyncpg"):
        # PgBouncer in transaction mode does not support asyncpg's prepared-statement cache:
        # disable it and give each prepared statement a unique name to avoid
        # "prepared statement already exists" errors.
        return create_async_engine(
            url,
            pool_size=5,
            max_overflow=5,
            pool_pre_ping=True,
            connect_args={
                "statement_cache_size": 0,
                "prepared_statement_cache_size": 0,
                "prepared_statement_name_func": lambda: f"__asyncpg_{uuid4()}__",
            },
        )
    return create_async_engine(url, connect_args={"check_same_thread": False})


engine = _build_engine()
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def init_db() -> None:
    """Create tables if missing. (Trade-off: no Alembic migrations for a 4-day build.)"""
    from app import models  # noqa: F401  register models on Base.metadata

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        if conn.dialect.name == "postgresql":
            # Supabase auto-exposes the public schema over its REST API (anon key). We never use
            # that API, so enable RLS with no policies: REST access is denied, while this app
            # (connecting as the table owner) is unaffected. Idempotent, safe on every boot.
            for table in Base.metadata.sorted_tables:
                await conn.execute(text(f'ALTER TABLE "{table.name}" ENABLE ROW LEVEL SECURITY'))


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency."""
    async with SessionLocal() as session:
        yield session
