# Design Decisions

**Architecture.** One FastAPI service on Render (Docker, free tier) serves the API and the React
dashboard; Supabase Postgres stores leads, an append-only `lead_events` trace and webhook attempts. Each
lead runs *store → pre-filter → LLM extract → ground → enrich → route → deliver*, is saved before any
external call, and degrades to `NEEDS_REVIEW` on any error. The LLM supplies evidence; code decides.

**1. CSV concurrency & rate limits.** With no worker dynos, `batch_rows` is the queue: the file is
validated up front, rows are saved as `PENDING`, and the API returns `202`. A semaphore runs 3 rows at a
time and one process-wide limiter keeps Groq under its requests/minute; 429s back off. A bad row becomes
`FAILED` with its line number while the rest continue; the UI polls per-row status.

**2. Deduplication.** `sha256` of the lowercased, whitespace-collapsed `raw_text` under a UNIQUE index,
plus `source + external_id`. Source is left out, so the same text via UI, CSV or webhook is one lead. A
duplicate returns the original (`200`, `duplicate: true`) without an LLM call and is logged on its trace.

**3. LLM reliability.** JSON mode, a tolerant parser, a required-key check, then Pydantic. Invalid output
is retried once with the error fed back; timeouts, 429s and 5xx go to a fallback model; if all fail, the
lead is kept and sent to `NEEDS_REVIEW`. A grounding pass nulls values not found in the raw text, and
`missing_fields` is computed in code.

**4. Security & input hardening.** Keys only in env vars. Strict 400s, a 64 KB body cap, per-IP rate
limits, CSV caps and formula-safe export. An SSRF guard covers enrichment and the user-set webhook:
http/https on 80/443 only, private/loopback/metadata IPs rejected, redirects re-checked each hop.
Prompt-injection text forces review; row-level security closes Supabase's public REST API.

**A real bug I hit.** Groq retired both configured models (`llama-3.3-70b`, `llama-3.1-8b`), so every
call returned `404 model_not_found`. The fallback chain held (no lead lost, all sent to review), but
nothing was extracted. I listed `/models`, moved to `gpt-oss-120b`/`20b`, and, since these reason before
answering, set `reasoning_effort=low` and raised `max_tokens`.

**With two more weeks.** A real queue to scale past one instance; pin connections to the vetted IP (DNS
rebinding); fuzzy dedup; a labelled eval set to tune the 0.75 threshold; signed outbound webhooks.
