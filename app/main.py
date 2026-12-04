"""FastAPI entrypoint. Routers, static frontend and batch resume are wired in later steps."""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from sqlalchemy import text

from app.db import SessionLocal, init_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    yield


app = FastAPI(title="Messy Lead Intake & Triage Pipeline", version="0.1.0", lifespan=lifespan)


@app.get("/healthz")
async def healthz():
    """Keep-alive target. Touches the DB so Supabase's free tier also sees activity."""
    async with SessionLocal() as s:
        await s.execute(text("SELECT 1"))
    return {"ok": True}
