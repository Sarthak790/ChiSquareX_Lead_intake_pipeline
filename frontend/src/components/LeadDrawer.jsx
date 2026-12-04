import { useCallback, useEffect, useState } from "react";
import { api, fmtTime } from "../api";
import StatusBadge from "./StatusBadge";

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
    act("save", () => api.edit(leadId, changes), "Saved. Change recorded in the trace.");
  }

  const reviewable = lead?.status === "NEEDS_REVIEW";
  const deliverable = ["AUTO_QUALIFIED", "APPROVED"].includes(lead?.status);
  const e = lead?.enrichment || {};

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onClick={onClose}>
      <aside className="h-full w-full max-w-2xl overflow-y-auto bg-white shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <StatusBadge status={lead?.status} />
              <h2 className="truncate font-semibold">{lead?.company_name || lead?.contact_name || "Lead"}</h2>
            </div>
            <p className="truncate text-xs text-slate-500">{leadId}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            {reviewable && <>
              <button className="btn-green" disabled={!!busy} onClick={() => act("approve", () => api.approve(leadId), "Approved. Webhook delivery scheduled.")}>Approve</button>
              <button className="btn-red" disabled={!!busy} onClick={() => act("reject", () => api.reject(leadId), "Rejected.")}>Reject</button>
            </>}
            {deliverable && (
              <button className="btn-ghost" disabled={!!busy}
                onClick={() => act("retry", () => api.retryWebhook(leadId), (r) => r.success ? "Webhook delivered." : `Delivery failed: ${r.latest?.error || "see log"}`)}>
                {busy === "retry" ? "Sending…" : "Retry webhook"}
              </button>
            )}
            <button className="btn-ghost" onClick={onClose} aria-label="Close">✕</button>
          </div>
        </header>

        <div className="space-y-6 p-5 text-sm">
          {error && <p className="rounded-lg bg-rose-50 p-2 text-rose-700">{error}</p>}
          {notice && <p className="rounded-lg bg-emerald-50 p-2 text-emerald-800">{notice}</p>}
          {!lead && !error && <p className="text-slate-500">Loading…</p>}

          {lead && <>
            <Section title="Routing reason">
              <p className="rounded-lg bg-slate-50 p-3">{lead.routing_reason}</p>
            </Section>

            <Section title={`Raw input · ${lead.source}${lead.external_id ? ` · ${lead.external_id}` : ""}`}>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100">{lead.raw_text}</pre>
            </Section>

            <Section title={reviewable ? "Extracted fields (editable)" : "Extracted fields"}>
              {form && (
                <div className="grid grid-cols-2 gap-3">
                  {EDITABLE.map((k) => (
                    <Field key={k} label={k.replace("_", " ")} missing={lead.extracted?.missing_fields?.includes(k)}>
                      <input className="input" value={form[k]} disabled={!reviewable}
                        onChange={(ev) => setForm({ ...form, [k]: ev.target.value })} />
                    </Field>
                  ))}
                  <Field label="confidence">
                    <div className="py-1.5 tabular-nums">{lead.extracted?.confidence_score?.toFixed(2)}</div>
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
                      <button className="btn-primary" disabled={!!busy} onClick={saveEdits}>{busy === "save" ? "Saving…" : "Save edits"}</button>
                    </div>
                  )}
                </div>
              )}
            </Section>

            <Section title="Live enrichment">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Flag label="Mail domain valid" ok={e.domain_valid} />
                <Flag label="Business email" ok={lead.extracted?.email ? !e.is_free_email : null} />
                <Flag label="Website live" ok={e.website_live} />
                <div className="rounded-lg border border-slate-200 p-2">
                  <div className="text-xs text-slate-500">HTTP status</div>
                  <div className="font-medium tabular-nums">{e.website_status_code ?? "—"}</div>
                </div>
              </div>
              {e.website_title && <p className="mt-2 text-xs text-slate-600">Page title: <span className="font-medium">{e.website_title}</span></p>}
              {e.enrichment_errors?.length > 0 && (
                <ul className="mt-2 list-inside list-disc space-y-0.5 text-xs text-amber-800">
                  {e.enrichment_errors.map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              )}
            </Section>

            <Section title="Execution trace">
              <ol className="relative space-y-3 border-l border-slate-200 pl-4">
                {lead.trace.map((t, i) => (
                  <li key={i}>
                    <span className={`absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ${t.ok ? "bg-emerald-500" : "bg-rose-500"}`} />
                    <details>
                      <summary className="cursor-pointer select-none">
                        <span className="font-medium">{STAGE_LABEL[t.stage] || t.stage}</span>
                        <span className="ml-2 text-xs text-slate-500">{fmtTime(t.at)}{t.duration_ms != null ? ` · ${t.duration_ms} ms` : ""}</span>
                        <TraceHint t={t} />
                      </summary>
                      <pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-slate-50 p-2 font-mono text-[11px] text-slate-700">{JSON.stringify(t.detail, null, 2)}</pre>
                    </details>
                  </li>
                ))}
              </ol>
            </Section>

            <Section title="Webhook deliveries">
              {lead.webhook_deliveries.length === 0 ? (
                <p className="text-xs text-slate-500">{deliverable ? "Delivery pending…" : "Only auto-qualified or approved leads are delivered."}</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="text-left text-slate-500"><tr><th className="py-1">When</th><th>Trigger</th><th>Try</th><th>Result</th></tr></thead>
                  <tbody>
                    {lead.webhook_deliveries.map((d, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="py-1.5">{fmtTime(d.created_at)}</td>
                        <td>{d.trigger}</td>
                        <td>{d.attempt}</td>
                        <td className={d.success ? "text-emerald-700" : "text-rose-700"}>
                          {d.success ? `✓ HTTP ${d.status_code}` : `✕ ${d.error || `HTTP ${d.status_code}`}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
  return hint ? <span className="ml-2 text-xs text-slate-600">· {hint}</span> : null;
}

function Section({ title, children }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, missing, children }) {
  return (
    <label className="block">
      <span className="label">{label}{missing && <span className="ml-1 normal-case text-amber-600">(missing)</span>}</span>
      {children}
    </label>
  );
}

function Flag({ label, ok }) {
  const style = ok == null ? "text-slate-400" : ok ? "text-emerald-700" : "text-rose-700";
  return (
    <div className="rounded-lg border border-slate-200 p-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`font-medium ${style}`}>{ok == null ? "n/a" : ok ? "Yes" : "No"}</div>
    </div>
  );
}
