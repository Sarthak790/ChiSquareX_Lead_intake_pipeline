### Design Decisions

**Architecture.** A single FastAPI service hosted by Render (Docker, free) runs the API and the React
dashboard; Supabase Postgres houses leads, an append-only `lead_events` log, and webhook attempts. Every
lead undergoes *store → pre-filter → LLM extract → ground → enrich → route → deliver*, and is recorded
before any outbound API call, failing into `NEEDS_REVIEW` if any step fails. The LLM generates
proof; the software makes the decisions.

**1. Batch CSV concurrency & rate limits.** In the absence of any worker dynos, `batch_rows` is the
queue: the whole file is validated first (UTF-8, `source`/`raw_text` headers, ≤ 1 MB, ≤ 200 rows), every
row is saved as `PENDING`, and the API responds `202` straight away instead of holding the request open
while 25–50 rows are processed.

*Not hitting the LLM limit.* Groq's free tier caps requests per minute per model (around 30), so a 50-row
file fired at once would get 429s. Every Groq call goes through one process-wide token bucket capped at 25/min, shared by
CSV, UI and webhook traffic, so a batch can't starve live webhooks and they can't push the batch over the
limit. Calls are also avoided where possible: spam/gibberish is rejected by code before the LLM, and
duplicates (within the file or from earlier) are answered from the database. If a 429 still arrives, the
call waits for `Retry-After` (2–15 s) and then goes to the fallback model, which has its own quota.
Worst case, 50 rows take about 2 minutes, paced by the bucket instead of failing.

*Not hitting DNS/HTTP limits.* A semaphore lets only 3 rows run at once, so only 3 rows' worth of DNS
lookups (MX, plus the SSRF check's resolve) and website requests are ever in flight. Every row checks a different domain, so no single site or resolver
is hammered. Each lookup is bounded (DNS 3 s, HTTP 5 s, ≤ 3 redirects, 64 KB read), so a slow domain
holds one of the 3 slots for seconds at most and is logged in `enrichment_errors`, not retried in a loop.
More than 3 at once would not speed anything up, because the LLM bucket is the bottleneck.

*Surfacing partial failures.* A partial failure never aborts the file. File-level problems (bad headers,
encoding, size) are a `400` with a clear message before anything runs. Row-level problems (empty
`raw_text`, extra columns) mark only that row `FAILED` with its line number, and the rest are processed.
The upload response already reports `queued` vs `rejected_rows`. The UI then polls `/api/batches/{id}`
every 1.2 s and shows a progress bar, counts of done/duplicate/failed, and a per-row table with each
row's error or resulting lead status (clicking opens the lead's full trace). A row whose LLM or
enrichment step failed is not lost: it becomes a `NEEDS_REVIEW` lead with the reason. If the server
restarts mid-batch, unfinished rows go back to `PENDING` and resume automatically.

**2. Duplicates.** `sha256` of the lowercase, whitespace-collapse of the `raw_text` under a UNIQUE index,
and `source + external_id`. No source included, so any input of the same text through the UI, CSV, or
webhook becomes one lead. In case of a duplicate, the original is returned (`200`, `duplicate: true`)
without LLM invocation and logged on trace.

**3. LLM reliability.** JSON mode, tolerant parser, key validation, and then Pydantic. Invalid outputs are
retried one time with the error reported; timeouts, 429s, and 5xxs go to a fallback
model; when none work, the lead is saved and put in `NEEDS_REVIEW`. Grounding pass nulls all
values not mentioned in the raw text, `missing_fields` are calculated in code.

**4. Security and hardening of input.** Keys only in environment variables. Strict 400s, 64 KB body
limit, IP-based rate limiting, CSV limitations and safe formula output. SSRF protection for enrichment
and custom webhook: only http and https on 80 and 443 ports, private/loopback/metadata IPs are blocked,
and each redirect is checked. Prompt injection text requires review; row-level security
closes Supabase public REST API.

**A real bug I hit.** Groq had retired both models (`llama-3.3-70b`, `llama-3.1-8b`), and each request
ended in `404 model_not_found`. The fallback path remained intact (no loss in the lead, all to review),
yet nothing was extracted either. I enumerated `/models`, switched to `gpt-oss-120b`/`20b`, and,
since they think before they reply, used `reasoning_effort=low` and increased `max_tokens`.

**A second bug: double-Approve crashed with a 500.** Clicking *Approve* twice on the same lead should
return `409 Conflict`, but it returned `500`. The approve is a race-safe conditional
`UPDATE … WHERE status='NEEDS_REVIEW'`; when it matched 0 rows I called `rollback()`, which expires every
ORM object in the session. Building the 409 message then read `lead.status`, so SQLAlchemy tried to
lazy-load the row synchronously inside an async request and raised `MissingGreenlet`.
*Fix:* I read the lead's status into a plain variable before the `UPDATE` and used that in the error
message, so nothing touches the expired ORM object after `rollback()`; a second Approve now returns a
clean `409`.

**In another two weeks.** Move to a real queue to go above a single instance; pin connections to the
approved IP (DNS rebinding); fuzzy dedup; a labeled evaluation dataset to tweak the 0.75 threshold;
signed outbound webhooks.
