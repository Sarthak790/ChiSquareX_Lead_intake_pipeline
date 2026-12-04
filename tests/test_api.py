"""End-to-end through the HTTP API with a fake LLM and offline enrichment."""
import pytest

from tests.conftest import wait_for

SPEC_KEYS = {"lead_id", "status", "extracted", "enrichment", "routing_reason"}
EXTRACTED_KEYS = {"contact_name", "email", "company_name", "company_domain", "intent", "urgency", "budget",
                  "summary", "confidence_score", "missing_fields"}
ENRICHMENT_KEYS = {"domain_valid", "is_free_email", "website_live", "website_status_code", "website_title",
                   "enrichment_errors"}


@pytest.mark.parametrize("body", [{}, {"raw_text": ""}, {"raw_text": "  \n "}, {"raw_text": 5},
                                  {"raw_text": None}, {"raw_text": ["x"]}, {"source": "email"}])
def test_ingest_400_on_bad_raw_text(client, body):
    r = client.post("/api/ingest", json=body)
    assert r.status_code == 400
    assert "raw_text" in r.json()["error"]


@pytest.mark.parametrize("raw", [b"not json", b"[1,2]", b""])
def test_ingest_400_on_bad_json(client, raw):
    r = client.post("/api/ingest", content=raw, headers={"content-type": "application/json"})
    assert r.status_code == 400 and "error" in r.json()


def test_ingest_get_returns_usage_note(client):
    r = client.get("/api/ingest")
    assert r.status_code == 200
    body = r.json()
    assert body["method"] == "POST" and "curl -X POST" in body["example"]


def test_ingest_response_matches_spec_contract(client, uniq):
    r = client.post("/api/ingest", json={"source": "email", "raw_text": f"Need a CRM build, ann@acme-{uniq()}.com"})
    assert r.status_code == 201
    j = r.json()
    assert SPEC_KEYS <= set(j)
    assert set(j["extracted"]) == EXTRACTED_KEYS and set(j["enrichment"]) == ENRICHMENT_KEYS
    assert j["status"] == "AUTO_QUALIFIED"


def test_duplicate_returns_200_and_same_lead(client, fake_llm, uniq):
    text = f"Want pricing for automation, bo@corp-{uniq()}.com"
    first = client.post("/api/ingest", json={"source": "email", "raw_text": text}).json()
    calls = fake_llm.calls
    r = client.post("/api/ingest", json={"source": "dm", "raw_text": "  " + text.upper() + "  "})
    assert r.status_code == 200 and r.json()["duplicate"] is True
    assert r.json()["lead_id"] == first["lead_id"]
    assert fake_llm.calls == calls  # no LLM quota spent on the duplicate


def test_spam_rejected_without_calling_llm(client, fake_llm, uniq):
    calls = fake_llm.calls
    r = client.post("/api/ingest", json={"raw_text": f"BUY CHEAP FOLLOWERS NOW CLICK HERE!!! {uniq()}"}).json()
    assert r["status"] == "REJECTED" and fake_llm.calls == calls


def test_llm_outage_never_drops_the_lead(client, uniq):
    r = client.post("/api/ingest", json={"raw_text": f"llm-down: need a quote, cy@firm-{uniq()}.com"}).json()
    assert r["status"] == "NEEDS_REVIEW" and "extraction failed" in r["routing_reason"]
    assert r["extracted"]["email"].startswith("cy@")  # regex grounding still recovered the email


@pytest.mark.parametrize("raw,fragment", [
    ("we want to buy, contact doc{u}@gmail.com", "free email"),
    ("found a bug in billing, ops@co-{u}.com", "SUPPORT"),
    ("we want to buy, x@dead-{u}.com", "unverified"),
])
def test_needs_review_routes(client, uniq, raw, fragment):
    r = client.post("/api/ingest", json={"raw_text": raw.format(u=uniq())}).json()
    assert r["status"] == "NEEDS_REVIEW" and fragment in r["routing_reason"]


def test_review_workflow_and_trace(client, uniq):
    lead = client.post("/api/ingest", json={"raw_text": f"we want to buy, contact pat{uniq()}@gmail.com"}).json()
    lid = lead["lead_id"]
    assert client.patch(f"/api/leads/{lid}", json={"email": "nope"}).status_code == 400
    r = client.patch(f"/api/leads/{lid}", json={"company_name": "Pat Clinic"})
    assert r.status_code == 200 and r.json()["company_name"] == "Pat Clinic"
    assert client.post(f"/api/leads/{lid}/approve").json()["status"] == "APPROVED"
    assert client.post(f"/api/leads/{lid}/approve").status_code == 409
    assert client.post(f"/api/leads/{lid}/reject").status_code == 409

    stages = wait_for(lambda: [t["stage"] for t in client.get(f"/api/leads/{lid}").json()["trace"]
                               if "webhook" in [x["stage"] for x in client.get(f"/api/leads/{lid}").json()["trace"]]])
    assert stages[:6] == ["ingest", "pregate", "extract", "ground", "enrich", "route"]
    assert stages.count("review") == 2  # edit + approve
    d = client.get(f"/api/leads/{lid}").json()
    assert d["webhook_deliveries"][-1]["error"] == "no outbound webhook URL configured"


def test_list_filter_and_export(client, uniq):
    client.post("/api/ingest", json={"raw_text": f"=cmd|calc buy now please, eve@shop-{uniq()}.com"})
    j = client.get("/api/leads?status=AUTO_QUALIFIED").json()
    assert j["items"] and all(i["status"] == "AUTO_QUALIFIED" for i in j["items"])
    assert j["counts"]["ALL"] >= j["total"]
    assert client.get("/api/leads?status=bogus").status_code == 400
    r = client.get("/api/leads/export.csv?status=AUTO_QUALIFIED")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "'=cmd|calc" in r.text and "\n=cmd" not in r.text


def test_settings_reject_unsafe_webhook(client):
    for url in ("http://localhost/x", "http://169.254.169.254/", "ftp://example.com"):
        assert client.put("/api/settings", json={"outbound_webhook_url": url}).status_code == 400
    assert client.put("/api/settings", json={"outbound_webhook_url": ""}).json()["outbound_webhook_url"] is None


def test_delivery_log_lists_failures_across_leads(client, uniq):
    client.put("/api/settings", json={"outbound_webhook_url": ""})
    lead = client.post("/api/ingest", json={"raw_text": f"Need a build, fay@corp-{uniq()}.com"}).json()
    assert lead["status"] == "AUTO_QUALIFIED"
    log = wait_for(lambda: [d for d in client.get("/api/settings/deliveries?failed_only=true").json()
                            if d["lead_id"] == lead["lead_id"]])
    entry = log[0]
    assert entry["success"] is False and entry["resolved"] is False
    assert entry["error"] == "no outbound webhook URL configured"
    assert entry["lead_status"] == "AUTO_QUALIFIED" and entry["trigger"] == "auto"
    assert all(not d["success"] for d in client.get("/api/settings/deliveries?failed_only=true").json())


def test_discord_and_slack_payloads_carry_structured_json():
    import json as _json
    from app.pipeline.deliver import adapt_for_destination
    payload = {"lead_id": "L1", "status": "AUTO_QUALIFIED", "source": "email", "routing_reason": "ok",
               "extracted": {"company_name": "Acme", "email": "a@acme.io", "intent": "SALES", "summary": "x" * 3000},
               "enrichment": {"domain_valid": True}}
    discord = adapt_for_destination("https://discord.com/api/webhooks/1/abc", payload)["content"]
    slack = adapt_for_destination("https://hooks.slack.com/services/T/B/X", payload)["text"]
    for text in (discord, slack):
        assert len(text) <= 2000 and "```json" in text and '"lead_id"' in text
    assert adapt_for_destination("https://webhook.site/x", payload) is payload  # generic: raw JSON
    short = {**payload, "extracted": {**payload["extracted"], "summary": "short"}}
    blob = adapt_for_destination("https://discord.com/api/webhooks/1/abc", short)["content"].split("```json\n")[1].rstrip("`\n")
    assert _json.loads(blob)["extracted"]["company_name"] == "Acme"  # parseable when it fits


def test_csv_batch_end_to_end(client, uniq):
    u = uniq()
    csv_text = (f"source,raw_text,external_id\n"
                f'email,"Need a build, dee@biz-{u}.com",a\n'
                f"email,,b\n"
                f'form,"BUY CHEAP FOLLOWERS NOW CLICK HERE!!! {u}",c\n'
                f'dm,"Need a build, dee@biz-{u}.com",d\n')
    r = client.post("/api/batches", files={"file": ("x.csv", csv_text.encode(), "text/csv")})
    assert r.status_code == 202 and r.json()["rejected_rows"] == 1
    bid = r.json()["batch_id"]
    b = wait_for(lambda: (lambda b: b if b["status"] == "DONE" else None)(client.get(f"/api/batches/{bid}").json()))
    statuses = [row["status"] for row in b["rows"]]
    assert statuses.count("FAILED") == 1 and b["progress"]["finished"] == 4
    assert "DUPLICATE" in statuses  # same text twice in one file
    assert client.post("/api/batches", files={"file": ("x.csv", b"a,b\n1,2", "text/csv")}).status_code == 400
