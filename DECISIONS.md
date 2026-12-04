### Design Decisions

**Architecture.** A single FastAPI service hosted by Render (Docker, free) runs the API and the React
dashboard; Supabase Postgres houses leads, an append-only `lead_events` log, and webhook attempts. Every
lead undergoes *store → pre-filter → LLM extract → ground → enrich → route → deliver*, and is recorded
before any outbound API call, failing into `NEEDS_REVIEW` if any step fails. The LLM generates
proof; the software makes the decisions.

**1. CSV concurrent handling, rate limiting.** In the absence of any worker dynos, `batch_rows` is the
queue; the file is first validated, each row is marked `PENDING`, and the API responds `202`. A semaphore
handles 3 rows at once, as does a global limiter for Groq, keeping it within its requests-per-minute
limit; 429 responses cause it to back off. A bad row fails with its line number, but processing continues
for others.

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

**In another two weeks.** Move to a real queue to go above a single instance; pin connections to the
approved IP (DNS rebinding); fuzzy dedup; a labeled evaluation dataset to tweak the 0.75 threshold;
signed outbound webhooks.
