import { useCallback, useEffect, useState } from "react";
import { api, fmtTime } from "../api";
import StatusBadge, { STATUS_BORDER } from "./StatusBadge";

const EDITABLE = ["contact_name", "email", "company_name", "company_domain", "budget"];
const INTENTS = ["SALES", "PARTNERSHIP", "SUPPORT", "SPAM", "UNKNOWN"];
const URGENCIES = ["HIGH", "MEDIUM", "LOW"];
const STAGE_LABEL = {
  ingest: "Received", pregate: "Pre-filter", extract: "LLM extraction", ground: "Grounding check",
  enrich: "Live enrichment", route: "Routing decision", webhook: "Outbound webhook", review: "Human review", error: "Pipeline error",
};

export default function LeadDrawer({ leadId, onClose, onChanged }) {
  const [lead, setLead] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [form, setForm] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const l = await api.lead(leadId);
      setLead(l);
      setError(null);
      return l;
    } catch (err) {
      setError(err.message);
    }
  }, [leadId]);

  useEffect(() => { setLead(null); setForm(null); setNotice(null); load(); }, [load]);
  // Keep the trace live while background work (processing, webhook delivery) may still be landing.
  useEffect(() => { const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    if (lead && form === null) {
      setForm(Object.fromEntries([...EDITABLE, "intent", "urgency", "summary"].map((k) => [k, lead.extracted?.[k] ?? ""])));
    }
  }, [lead, form]);
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function act(name, fn, success) {
    setBusy(name); setError(null); setNotice(null);
    try {
      const r = await fn();
      await load();
      onChanged();
      setNotice(typeof success === "function" ? success(r) : success);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  function saveEdits() {
    const changes = {};
    for (const [k, v] of Object.entries(form)) {
      const orig = lead.extracted?.[k] ?? "";
      if (v !== orig) changes[k] = v === "" ? null : v;
    }
    if (!Object.keys(changes).length) return setNotice("Nothing changed.");
    act("save", () => api.edit(leadId, changes), "Saved. The change is recorded in the trace.");
  }

  const reviewable = lead?.status === "NEEDS_REVIEW";
  const deliverable = ["AUTO_QUALIFIED", "APPROVED"].includes(lead?.status);
  const e = lead?.enrichment || {};

  return (
    <div className="fixed inset-0 z-40 flex animate-fade-in justify-end bg-ink-900/25 backdrop-blur-[2px]" onClick={onClose}>
      <aside className="card-accent m-2 h-[calc(100%-1rem)] w-full max-w-2xl animate-slide-in overflow-y-auto shadow-2xl [--fill:var(--color-canvas)]" onClick={(ev) => ev.stopPropagation()}>
        <header className="sticky top-0 z-10 border-b-2 border-brand-200 bg-surface/90 px-6 pt-5 pb-4 backdrop-blur-md">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold tracking-tight text-ink-900">
                {lead?.company_name || lead?.contact_name || "Lead"}
              </h2>
              <div className="mt-1 flex items-center gap-2">
                <StatusBadge status={lead?.status} />
                <span className="truncate font-mono text-[11px] text-ink-400">{leadId}</span>
              </div>
              {lead && (
                <p className="mt-1 text-[11px] text-ink-500">
                  Received <span className="font-medium text-ink-700">{fmtTime(lead.created_at)}</span>
                  {lead.updated_at !== lead.created_at && <> · Updated <span className="font-medium text-ink-700">{fmtTime(lead.updated_at)}</span></>}
                </p>
              )}
            </div>
            <button className="btn-ghost h-8 w-8 p-0" onClick={onClose} aria-label="Close" title="Close (Esc)">✕</button>
          </div>
          {(reviewable || deliverable) && (
            <div className="mt-3 flex gap-2">
              {reviewable && <>
                <button className="btn-approve" disabled={!!busy} onClick={() => act("approve", () => api.approve(leadId), "Approved. Webhook delivery scheduled.")}>
                  {busy === "approve" ? <span className="spinner" /> : "✓"} Approve
                </button>
                <button className="btn-reject" disabled={!!busy} onClick={() => act("reject", () => api.reject(leadId), "Rejected.")}>
                  {busy === "reject" ? <span className="spinner" /> : "✕"} Reject
                </button>
              </>}
              {deliverable && (
                <button className="btn-ghost" disabled={!!busy}
                  onClick={() => act("retry", () => api.retryWebhook(leadId), (r) => r.success ? "Webhook delivered." : `Delivery failed: ${r.latest?.error || "see log"}`)}>
                  {busy === "retry" ? <><span className="spinner" /> Sending</> : "↻ Retry webhook"}
                </button>
              )}
            </div>
          )}
        </header>

        <div className="space-y-5 p-6 text-sm">
          {error && <p className="animate-pop rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-wine-700">{error}</p>}
          {notice && <p className="animate-pop rounded-lg border-2 border-sage-400 bg-sage-50 px-3 py-2 text-sage-700">{notice}</p>}
          {!lead && !error && <div className="flex items-center gap-2 text-ink-500"><span className="spinner" /> Loading lead</div>}

          {lead && <>
            <Section title="Routing reason" delay={0}>
              <p className={`rounded-xl border-2 bg-surface px-4 py-3 leading-relaxed text-ink-800 shadow-sm ${STATUS_BORDER[lead.status] || "border-brand-500"}`}>{lead.routing_reason}</p>
            </Section>

            <Section title={`Raw input · ${lead.source}${lead.external_id ? ` · ${lead.external_id}` : ""}`} delay={40}>
              <pre className="max-h-48 overflow-auto rounded-xl border border-ink-300 bg-code p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-code-fg shadow-inner">{lead.raw_text}</pre>
            </Section>

            <Section title={reviewable ? "Extracted fields · editable" : "Extracted fields"} delay={80}>
              {form && (
                <div className={`grid grid-cols-2 gap-3 rounded-xl border bg-surface p-4 shadow-sm ${reviewable ? "border-ochre-200 ring-2 ring-ochre-100" : "border-ink-200"}`}>
                  {EDITABLE.map((k) => (
                    <Field key={k} label={k.replace("_", " ")} missing={lead.extracted?.missing_fields?.includes(k)}>
                      <input className="input" value={form[k]} disabled={!reviewable}
                        onChange={(ev) => setForm({ ...form, [k]: ev.target.value })} />
                    </Field>
                  ))}
                  <Field label="confidence">
                    <div className="py-2 font-medium text-ink-800 tabular-nums">{lead.extracted?.confidence_score?.toFixed(2)}</div>
                  </Field>
                  <Field label="intent">
                    <select className="input" value={form.intent} disabled={!reviewable} onChange={(ev) => setForm({ ...form, intent: ev.target.value })}>
                      {INTENTS.map((i) => <option key={i}>{i}</option>)}
                    </select>
                  </Field>
                  <Field label="urgency">
                    <select className="input" value={form.urgency} disabled={!reviewable} onChange={(ev) => setForm({ ...form, urgency: ev.target.value })}>
                      {URGENCIES.map((i) => <option key={i}>{i}</option>)}
                    </select>
                  </Field>
                  <div className="col-span-2">
                    <Field label="summary">
                      <textarea className="input" rows={2} value={form.summary} disabled={!reviewable}
                        onChange={(ev) => setForm({ ...form, summary: ev.target.value })} />
                    </Field>
                  </div>
                  {reviewable && (
                    <div className="col-span-2 flex justify-end">
                      <button className="btn-primary" disabled={!!busy} onClick={saveEdits}>
                        {busy === "save" ? <><span className="spinner" /> Saving</> : "Save edits"}
                      </button>
                    </div>
                  )}
                </div>
              )}
              <JsonBlock title="Extracted JSON" data={lead.extracted} />
            </Section>

            <Section title="Live enrichment" delay={120}>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Flag label="Mail domain" ok={e.domain_valid} yes="Valid" no="Invalid" />
                <Flag label="Email type" ok={lead.extracted?.email ? !e.is_free_email : null} yes="Business" no="Free provider" />
                <Flag label="Website" ok={e.website_live} yes="Live" no="Unreachable" />
                <div className="rounded-xl border border-brand-200 bg-brand-50 p-3">
                  <div className="text-[11px] font-medium text-brand-700">HTTP status</div>
                  <div className="mt-0.5 font-bold text-brand-800 tabular-nums">{e.website_status_code ?? "—"}</div>
                </div>
              </div>
              {e.website_title && <p className="mt-2 text-xs text-ink-600">Page title: <span className="font-medium text-ink-800">{e.website_title}</span></p>}
              {e.enrichment_errors?.length > 0 && (
                <ul className="mt-2 space-y-1 rounded-xl border-2 border-ochre-400 bg-ochre-50 px-4 py-2.5 text-xs text-ochre-700">
                  {e.enrichment_errors.map((m, i) => <li key={i}>• {m}</li>)}
                </ul>
              )}
              <JsonBlock title="Enrichment JSON" data={lead.enrichment} />
            </Section>

            <Section title="Execution trace" delay={160}>
              <div className="rounded-xl border-2 border-brand-200 bg-surface p-4 shadow-sm">
              {/* the vertical line inside is the timeline connector, not a border */}
              <ol className="relative ml-1 space-y-3 border-l-2 border-dashed border-brand-200 pl-5">
                {lead.trace.map((t, i) => (
                  <li key={i} className="relative">
                    <span className={`absolute top-2 -left-[27px] h-3 w-3 rounded-full ring-4 ring-surface ${t.ok ? "bg-sage-500" : "bg-wine-500"}`} />
                    <details className="group rounded-lg border border-transparent transition-colors open:border-brand-200 open:bg-surface open:shadow-sm">
                      <summary className="cursor-pointer list-none rounded-lg border border-transparent px-2 py-1 select-none hover:border-ink-200 hover:bg-surface">
                        <span className="font-medium text-ink-800">{STAGE_LABEL[t.stage] || t.stage}</span>
                        <span className="ml-2 text-xs text-ink-400">{fmtTime(t.at)}{t.duration_ms != null ? ` · ${t.duration_ms} ms` : ""}</span>
                        <TraceHint t={t} />
                      </summary>
                      <pre className="mx-2 mb-2 max-h-64 overflow-auto rounded-lg bg-ink-50 p-2.5 font-mono text-[11px] text-ink-700">{JSON.stringify(t.detail, null, 2)}</pre>
                    </details>
                  </li>
                ))}
              </ol>
              </div>
            </Section>

            <Section title="Webhook deliveries" delay={200}>
              {lead.webhook_deliveries.length === 0 ? (
                <p className="text-xs text-ink-500">{deliverable ? "Delivery pending…" : "Only auto-qualified or approved leads are delivered."}</p>
              ) : (
                <ul className="space-y-2">
                  {lead.webhook_deliveries.map((d, i) => (
                    <li key={i} className={`rounded-xl border-2 bg-surface p-3 text-xs shadow-sm ${d.success ? "border-sage-300" : "border-wine-300"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`font-bold ${d.success ? "text-sage-700" : "text-wine-700"}`}>
                          {d.success ? `✓ Delivered · HTTP ${d.status_code}` : `✕ ${d.error || `HTTP ${d.status_code}`}`}
                        </span>
                        <span className="text-ink-500">{d.trigger} · attempt {d.attempt} · {fmtTime(d.created_at)}</span>
                      </div>
                      {d.url && <div className="mt-1.5 truncate font-mono text-[11px] text-ink-600" title={d.url}>POST {d.url}</div>}
                      {d.response_snippet && (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer font-medium text-brand-700 select-none hover:text-brand-900">Response body</summary>
                          <pre className="mt-1 max-h-40 overflow-auto rounded-lg border border-ink-200 bg-ink-50 p-2 font-mono text-[11px] whitespace-pre-wrap text-ink-700">{d.response_snippet}</pre>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>}
        </div>
      </aside>
    </div>
  );
}

function TraceHint({ t }) {
  const d = t.detail || {};
  let hint = null;
  if (t.stage === "extract") hint = d.model ? `${d.model} · ${d.attempts?.length} attempt(s)` : `failed after ${d.attempts?.length} attempt(s)`;
  if (t.stage === "route") hint = d.status;
  if (t.stage === "pregate" && d.reject_reason) hint = d.reject_reason;
  if (t.stage === "ground" && d.notes?.length) hint = `${d.notes.length} correction(s)`;
  if (t.stage === "webhook") hint = d.error ? d.error : `${d.trigger} · delivered`;
  if (t.stage === "review") hint = d.action;
  if (t.stage === "ingest" && d.duplicate_submission) hint = `duplicate via ${d.channel}`;
  return hint ? <span className="ml-2 text-xs text-ink-600">· {hint}</span> : null;
}

function JsonBlock({ title, data }) {
  const [copied, setCopied] = useState(false);
  const text = JSON.stringify(data ?? {}, null, 2);
  const copy = async (ev) => {
    ev.preventDefault();
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* ignore */ }
  };
  return (
    <details className="group mt-2 rounded-xl border-2 border-brand-200 bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-semibold text-brand-700 select-none hover:bg-brand-50">
        <span><span className="inline-block transition-transform duration-200 group-open:rotate-90">▸</span> {title}</span>
        <button className="rounded-md border border-brand-200 px-2 py-0.5 text-[11px] font-medium text-brand-700 transition-colors hover:bg-brand-100" onClick={copy}>
          {copied ? "Copied ✓" : "Copy"}
        </button>
      </summary>
      <pre className="max-h-72 overflow-auto rounded-b-xl border-t-2 border-brand-100 bg-code p-3 font-mono text-[11px] leading-relaxed text-code-fg">{text}</pre>
    </details>
  );
}

function Section({ title, children, delay = 0 }) {
  return (
    <section className="animate-fade-up" style={{ animationDelay: `${delay}ms` }}>
      <h3 className="mb-2 flex items-center gap-2 text-[11px] font-bold tracking-[0.08em] text-brand-800 uppercase">
        <span className="h-3 w-1 rounded-full bg-gradient-to-b from-brand-500 to-crimson-500" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function Field({ label, missing, children }) {
  return (
    <label className="block">
      <span className="label">{label}{missing && <span className="ml-1 tracking-normal text-ochre-600 normal-case">· missing</span>}</span>
      {children}
    </label>
  );
}

function Flag({ label, ok, yes, no }) {
  const style = ok == null ? "text-ink-400" : ok ? "text-sage-700" : "text-wine-700";
  const dot = ok == null ? "bg-ink-300" : ok ? "bg-sage-500" : "bg-wine-500";
  const box = ok == null ? "border-ink-200 bg-surface" : ok ? "border-sage-200 bg-sage-50" : "border-wine-200 bg-wine-50";
  return (
    <div className={`rounded-xl border p-3 transition-transform duration-200 hover:-translate-y-0.5 ${box}`}>
      <div className="text-[11px] font-medium text-ink-600">{label}</div>
      <div className={`mt-0.5 flex items-center gap-1.5 font-semibold ${style}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        {ok == null ? "n/a" : ok ? yes : no}
      </div>
    </div>
  );
}
