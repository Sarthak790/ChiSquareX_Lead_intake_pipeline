# <img src="frontend/public/app-icon.png" alt="" width="32" align="center" /> ShallNotPass: Messy Lead Intake & Triage Pipeline

Takes messy inbound leads (emails, forms, DMs, transcripts) one at a time, as a CSV, or through a public
webhook. An LLM extracts structured fields, live DNS and HTTP lookups verify the sender, deterministic
code routes each lead, a human reviews the unclear ones, and qualified leads are POSTed to a
configurable webhook.

- **Live app:** https://lead-triage-ztm0.onrender.com (opens straight onto the dashboard, no login)
- **API docs:** https://lead-triage-ztm0.onrender.com/docs
- **Webhook:** `POST https://lead-triage-ztm0.onrender.com/api/ingest`

> Free-tier note: if the app has been idle, the first request can take ~30–50 s while Render wakes it.

## Try the webhook

```bash
curl -X POST https://lead-triage-ztm0.onrender.com/api/ingest \
  -H "Content-Type: application/json" \
  -d '{"source": "email", "raw_text": "Hello, I am Priya from Razorpay (priya@razorpay.com). We want a demo of your AI agents for our support team, budget about $20k, ideally this month."}'
```

| Response | When |
|---|---|
| `201` + lead JSON | new lead processed |
| `200` + `"duplicate": true` | the same text was already ingested (via any channel) |
| `400 {"error": "raw_text is required"}` | `raw_text` missing, empty, or not a string; invalid JSON |
| `413` / `429` | body over 64 KB / per-IP rate limit |

```bash
# 400 example
curl -i -X POST https://lead-triage-ztm0.onrender.com/api/ingest -H "Content-Type: application/json" -d '{"source":"email","raw_text":""}'
```

## How it works

```
ingest (form | CSV | webhook)
  └─ store lead (RECEIVED)                  saved before any external call; never dropped
     ├─ pre-filter (code)                   obvious spam/gibberish → REJECTED, no LLM spend
     ├─ LLM extraction (Groq gpt-oss)       JSON mode → Pydantic validation → retry with error → fallback model
     ├─ grounding (code)                    values not traceable to the raw text are nulled
     ├─ live enrichment                     DNS MX lookup, free-email flag, SSRF-guarded GET (5 s) for status + <title>
     ├─ routing (pure function)             AUTO_QUALIFIED | NEEDS_REVIEW | REJECTED + reason
     └─ outbound webhook                    on AUTO_QUALIFIED / APPROVED, 3 attempts with backoff, retry button
every stage → lead_events (the audit trace shown when you click a lead)
```

| Status | Rule (enforced in `app/pipeline/route.py`, not by the LLM) |
|---|---|
| REJECTED | spam, gibberish, or no actionable request and no contact info |
| AUTO_QUALIFIED | SALES/PARTNERSHIP, confidence ≥ 0.75, an email present, a business (non-free) domain verified by MX records **or** a live website |
| NEEDS_REVIEW | everything else: low confidence, free email, SUPPORT, missing contact, failed lookups, LLM failure, suspected prompt injection |

> Enrichment is real. A lead whose domain doesn't exist (e.g. the spec's `acmelogistics.io`) is
> honestly routed to **NEEDS_REVIEW** with the DNS error shown in its trace. Sites behind a bot
> wall (e.g. Cloudflare) answer `403` with a title like *"Just a moment..."*. That response still
> proves the site exists, so `401/403/405/429` count as live.

**Stack:** FastAPI · SQLAlchemy (async) · Supabase Postgres · Groq · dnspython · httpx · React + Vite + Tailwind · Docker on Render (free tier).

## API

| Method | Path | |
|---|---|---|
| POST | `/api/ingest` | public webhook (also used by the UI form) |
| POST | `/api/batches` | CSV upload (`source,raw_text[,external_id]`, ≤ 200 rows, ≤ 1 MB) → `202` + `batch_id` |
| GET | `/api/batches/{id}` | progress and per-row status |
| GET | `/api/leads?status=ALL\|AUTO_QUALIFIED\|NEEDS_REVIEW\|APPROVED\|REJECTED&q=` | dashboard list + counts |
| GET | `/api/leads/export.csv?status=…` | export the filtered view |
| GET | `/api/leads/{id}` | full execution trace |
| PATCH | `/api/leads/{id}` | edit extracted fields (NEEDS_REVIEW only) |
| POST | `/api/leads/{id}/approve` · `/reject` · `/retry-webhook` | review actions |
| GET/PUT | `/api/settings` · POST `/api/settings/test` | outbound webhook URL |
| GET | `/api/settings/deliveries?failed_only=true` | delivery log across all leads |

## Run locally

```bash
cp .env.example .env            # add GROQ_API_KEY; leave DATABASE_URL unset to use local SQLite
pip install -r requirements.txt
cd frontend && npm ci && npm run build && cd ..
uvicorn app.main:app --reload   # http://localhost:8000
```

Frontend hot reload: `cd frontend && npm run dev` (proxies `/api` to :8000).

**Tests** (offline: fake LLM, stubbed enrichment, temp DB): `pytest` (100 tests).

## Deploy (Render + Supabase, free)

1. **Supabase:** create a project → *Connect* → copy the **Transaction pooler** URI (port 6543).
   Tables are created automatically on first start.
2. **Render:** *New → Blueprint* → select this repo (uses `render.yaml` + `Dockerfile`) and set
   `DATABASE_URL` and `GROQ_API_KEY` when prompted.
3. **Keep-alive (optional):** point a free cron (cron-job.org / UptimeRobot) at `GET /healthz` every
   10 minutes. This prevents Render's idle sleep and keeps Supabase's free project active.

Secrets live only in Render env vars / an untracked `.env`. The frontend bundle contains no keys.

See [DECISIONS.md](DECISIONS.md) for the design trade-offs.

## Credits

App icon: "Pipe" by [Smashicons](https://www.flaticon.com/authors/smashicons) from [Flaticon](https://www.flaticon.com/) (free license with attribution).
