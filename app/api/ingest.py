"""POST /api/ingest: the public webhook, also used by the UI's single-lead form.

Open by design (no auth, per the spec), so it is hardened instead:
  * body size cap, strict JSON object, strict raw_text (missing / empty / non-string -> 400)
  * per-IP rate limit
  * 201 for a new lead, 200 + "duplicate": true when the same text was already ingested
"""
from __future__ import annotations

import json

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.api import error_response, format_validation_error, limiter
from app.config import get_settings
from app.pipeline.orchestrator import ingest, lead_to_out
from app.schemas import ErrorResponse, IngestRequest, LeadOut

router = APIRouter(prefix="/api", tags=["ingest"])


@router.post(
    "/ingest",
    status_code=201,
    response_model=LeadOut,
    responses={200: {"model": LeadOut, "description": "Duplicate of an existing lead"},
               400: {"model": ErrorResponse}, 413: {"model": ErrorResponse}, 429: {"model": ErrorResponse}},
)
@limiter.limit(get_settings().ingest_rate_limit)
async def ingest_lead(request: Request):
    """Body: {"source": "email|form|dm|transcript", "raw_text": "...", "external_id": "optional"}"""
    s = get_settings()
    body = await request.body()
    if len(body) > s.max_request_bytes:
        return error_response(413, f"Request body exceeds {s.max_request_bytes} bytes")
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return error_response(400, "Request body must be valid JSON")
    if not isinstance(payload, dict):
        return error_response(400, "Request body must be a JSON object containing a raw_text string")
    try:
        req = IngestRequest.model_validate(payload)
    except ValidationError as exc:
        message, details = format_validation_error(exc)
        return error_response(400, message, details)

    channel = "ui" if request.query_params.get("channel") == "ui" else "webhook"
    lead, duplicate = await ingest(req, channel=channel)
    out = lead_to_out(lead, duplicate)
    return JSONResponse(out.model_dump(mode="json"), status_code=200 if duplicate else 201)
