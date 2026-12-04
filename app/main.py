"""FastAPI entrypoint: routers, uniform error handling, rate limiting, request-size guard."""
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from slowapi.errors import RateLimitExceeded
from sqlalchemy import text
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api import batches, error_response, ingest, leads, limiter, settings
from app.config import get_settings
from app.db import SessionLocal, init_db
from app.pipeline.orchestrator import resume_stuck_leads

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    # Finish work interrupted by a restart/sleep (Render free tier): DB rows are the queue.
    n_batches = await batches.resume_unfinished_batches()
    n_leads = await resume_stuck_leads()
    if n_batches or n_leads:
        log.info("resumed %d batch(es) and %d stuck lead(s)", n_batches, n_leads)
    yield


app = FastAPI(title="ShallNotPass · Lead Intake & Triage API", version="0.4.0", lifespan=lifespan)
app.state.limiter = limiter

# The API is intentionally open and uses no cookies, so a wildcard origin exposes nothing extra.
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def limit_request_size(request: Request, call_next):
    """Reject oversized bodies before reading them (CSV uploads get a larger allowance)."""
    s = get_settings()
    limit = s.csv_max_bytes + 64 * 1024 if request.url.path.startswith("/api/batches") else s.max_request_bytes
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > limit:
        return error_response(413, f"Request body exceeds {limit} bytes")
    return await call_next(request)


# ---------------------------------------------------------------- uniform {"error": ...} responses
@app.exception_handler(RateLimitExceeded)
async def _rate_limited(request: Request, exc: RateLimitExceeded):
    return error_response(429, f"Rate limit exceeded ({exc.detail}). Slow down and retry.")


@app.exception_handler(RequestValidationError)
async def _invalid(request: Request, exc: RequestValidationError):
    details = [{"field": ".".join(str(p) for p in e.get("loc", ())), "message": e.get("msg")} for e in exc.errors()]
    return error_response(400, "Invalid request", details)


@app.exception_handler(StarletteHTTPException)
async def _http_error(request: Request, exc: StarletteHTTPException):
    return error_response(exc.status_code, str(exc.detail))


@app.exception_handler(Exception)
async def _unhandled(request: Request, exc: Exception):
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    return error_response(500, "Internal server error")


# ---------------------------------------------------------------- routes
app.include_router(ingest.router)
app.include_router(batches.router)
app.include_router(leads.router)
app.include_router(settings.router)


@app.get("/healthz")
async def healthz():
    """Keep-alive target. Touches the DB so Supabase's free tier also sees activity."""
    async with SessionLocal() as s:
        await s.execute(text("SELECT 1"))
    return {"ok": True}


# ---------------------------------------------------------------- frontend (built by Vite into app/static)
STATIC_DIR = Path(__file__).resolve().parent / "static"
if (STATIC_DIR / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")


@app.get("/", include_in_schema=False)
async def index():
    """The live URL lands directly on the dashboard (no login, per the spec)."""
    if (STATIC_DIR / "index.html").is_file():
        return FileResponse(STATIC_DIR / "index.html")
    return JSONResponse({"message": "API is running. Frontend not built: run `npm run build` in frontend/.",
                         "docs": "/docs", "ingest": "POST /api/ingest"})


@app.get("/{filename}", include_in_schema=False)
async def public_file(filename: str):
    """Top-level files Vite copies from frontend/public (e.g. the app icon).

    Only plain filenames that exist directly in app/static are served: the route can't match a
    '/', and the resolved path must stay inside STATIC_DIR, so there is no path traversal.
    """
    path = (STATIC_DIR / filename).resolve()
    if path.parent == STATIC_DIR.resolve() and path.is_file() and path.name != "index.html":
        return FileResponse(path)
    raise StarletteHTTPException(404, "Not Found")
