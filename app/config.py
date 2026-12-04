"""Central configuration, loaded from environment variables (or a local .env file).

Secrets (GROQ_API_KEY, DATABASE_URL) only ever live server-side: Render env vars in prod,
an untracked .env locally. Nothing here is shipped to the frontend bundle.
"""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # --- Database ---
    # Default to a local SQLite file so the app boots with zero setup; prod uses Supabase.
    database_url: str = "sqlite+aiosqlite:///./local.db"

    # --- LLM (Groq, OpenAI-compatible API) ---
    groq_api_key: str = ""
    groq_base_url: str = "https://api.groq.com/openai/v1"
    # Groq retires models; check https://console.groq.com/docs/models (or GET /models) if these 404.
    groq_model_primary: str = "openai/gpt-oss-120b"
    groq_model_fallback: str = "openai/gpt-oss-20b"
    groq_reasoning_effort: str = "low"  # gpt-oss models reason before answering; keep it cheap
    groq_max_tokens: int = 1500         # covers reasoning tokens + the JSON answer
    groq_rpm: int = 25            # stay under the free-tier requests/minute ceiling
    llm_timeout_s: float = 15.0

    # --- Enrichment / outbound HTTP ---
    http_timeout_s: float = 5.0   # spec: strict timeout on website checks
    http_max_redirects: int = 3
    http_max_body_bytes: int = 64 * 1024  # only need <title>; never download whole pages
    dns_timeout_s: float = 3.0

    # --- Outbound webhook delivery ---
    webhook_timeout_s: float = 5.0
    webhook_max_attempts: int = 3

    # --- Batch (CSV) processing ---
    batch_concurrency: int = 3
    csv_max_bytes: int = 1 * 1024 * 1024
    csv_max_rows: int = 200

    # --- Input hardening ---
    max_request_bytes: int = 64 * 1024
    raw_text_max_chars: int = 10_000
    ingest_rate_limit: str = "30/minute"


@lru_cache
def get_settings() -> Settings:
    return Settings()
