"""Shared API helpers: one error shape everywhere, readable validation messages, rate limiter."""
from __future__ import annotations

from typing import List, Optional, Tuple

from fastapi.responses import JSONResponse
from pydantic import ValidationError
from slowapi import Limiter
from slowapi.util import get_remote_address

# Keyed by client IP. On Render, uvicorn runs with --proxy-headers so this is the real client.
limiter = Limiter(key_func=get_remote_address)


def error_response(status_code: int, message: str, details: Optional[list] = None) -> JSONResponse:
    body = {"error": message}
    if details:
        body["details"] = details
    return JSONResponse(body, status_code=status_code)


def format_validation_error(exc: ValidationError) -> Tuple[str, List[dict]]:
    """Pydantic errors -> ("raw_text is required", [{"field": ..., "message": ...}])."""
    details = []
    for e in exc.errors():
        field = ".".join(str(p) for p in e.get("loc", ())) or "body"
        msg = str(e.get("msg", "invalid value"))
        if msg.startswith("Value error, "):
            msg = msg[len("Value error, "):]
        if e.get("type") == "missing":
            msg = f"{field} is required"
        elif not msg.startswith(field):
            msg = f"{field}: {msg}"
        details.append({"field": field, "message": msg})
    return (details[0]["message"] if details else "invalid request"), details
