# Design Decisions

**Architecture.** One FastAPI service on Render (Docker, free tier) serves both the API and the built
React dashboard, so it's one URL and the keys stay server-side. Supabase Postgres stores leads, an
append-only `lead_events` audit trace, batch rows and webhook attempts. Each lead goes through
*store → pre-filter → LLM extract → ground → enrich → route → deliver*. The row is committed before
any external call, and any unexpected exception degrades the lead to `NEEDS_REVIEW` with a reason,
so a lead is never lost or stuck. Routing is a pure function: the LLM provides evidence, code decides.

**1. CSV concurrency & rate limits.** Render's free tier has no worker dynos or Redis, so
`batch_rows` *is* the queue. The upload is validated as a whole (encoding, headers, ≤ 200 rows),
every row is stored as `PENDING`, and the API returns `202` immediately. An in-process worker runs
rows behind a semaphore (3 at a time), and a single process-wide limiter keeps Groq calls under the
free-tier requests per minute. That limiter is shared with webhook traffic, so a 50-row CSV can't
starve the webhook or trigger 429s. 429s back off using `Retry-After`. A bad row becomes `FAILED`
with its line number while the rest continue. The UI polls `/api/batches/{id}` for progress and a
status per row. On startup, interrupted rows and leads stuck in `RECEIVED` are resumed.

**2. Deduplication.** `content_hash = sha256(lowercased, whitespace-collapsed raw_text)` with a
UNIQUE index, plus `(source, external_id)`. Source is excluded from the hash so the same text via
UI, CSV and webhook is one lead. A duplicate returns the existing lead (`200`, `duplicate: true`),
spends no LLM quota, and is logged on the original's trace. The unique index makes concurrent
duplicates safe: `IntegrityError` → return the winner.

**3. LLM reliability.** Groq JSON mode, then my own parser (strips fences and stray text), then
required keys, then Pydantic validation. Invalid output is retried once with the validation error
fed back to the model. Timeouts, 429s and 5xx skip straight to the fallback model. If all attempts
fail, the lead is stored with nulls, a regex recovers the email, and it goes to `NEEDS_REVIEW`.
Then a grounding pass nulls any value that can't be traced to the raw text, and `missing_fields` is
computed in code, never trusted from the model.

**4. Security & input hardening.** Keys only in env vars (`.env` gitignored, nothing in the
bundle). Strict 400s, a 64 KB body cap, per-IP rate limits, and CSV size/row caps. **SSRF guard**
on both the website check and the user-configurable webhook: http/https only, ports 80/443, no
credentials in URLs; I resolve the host myself and reject private, loopback, link-local, CGNAT or
metadata IPs; redirects are followed manually and re-checked each hop; bodies are capped.
Prompt-injection phrasing forces review, the lead text is fenced as data, and the LLM never sets
status. The CSV export escapes formula cells (`=`, `+`, `-`, `@`).

**A real bug I hit.** Both configured Groq models (`llama-3.3-70b`, `llama-3.1-8b`) started returning
`404 model_not_found` because Groq retired them. The fallback chain worked as designed: no lead
was lost, and they would all have landed in `NEEDS_REVIEW` with the error in the trace. But every
extraction failed. I queried `/models`, switched to `gpt-oss-120b`/`20b`, and, since these are
reasoning models, set `reasoning_effort=low` and raised `max_tokens` so the reasoning doesn't
truncate the JSON. I also fixed an async SQLAlchemy bug: a second *Approve* read an object that
had expired after rollback, which triggered a sync lazy-load (`MissingGreenlet` → 500 instead of 409).

**With two more weeks.** Move batch work to a real queue so it scales past one instance; pin the
connection to the IP I vetted (closes the DNS-rebinding gap in the SSRF guard); fuzzy dedup
(embeddings or same email plus similar text); an eval set of labelled leads to tune the 0.75
threshold and the spam rules; HMAC-signed outbound webhooks and an API key option for ingest;
Alembic migrations; structured logs and metrics (LLM latency, fallback rate, enrichment failures).
