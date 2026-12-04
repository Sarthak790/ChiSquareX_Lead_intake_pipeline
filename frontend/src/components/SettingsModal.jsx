import { useCallback, useEffect, useRef, useState } from "react";
import { api, fmtTime } from "../api";

export default function SettingsModal({ onClose, onOpenLead }) {
  const [url, setUrl] = useState("");
  const [saved, setSaved] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(null);

  // Load once. (onClose is a new function on every parent render; the parent re-renders on its
  // 5 s poll, so depending on it here would re-fetch and wipe a URL the user is typing.)
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    api.settings().then((s) => { setUrl(s.outbound_webhook_url || ""); setSaved(s.outbound_webhook_url); })
      .catch((e) => setMsg({ ok: false, text: e.message }));
    const onKey = (e) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function run(name, fn) {
    setBusy(name); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(null); }
  }

  const save = () => run("save", async () => {
    const s = await api.saveSettings(url.trim());
    setSaved(s.outbound_webhook_url);
    setMsg({ ok: true, text: s.outbound_webhook_url ? "Saved. Qualified and approved leads will be POSTed here." : "Webhook cleared." });
  });
  const test = () => run("test", async () => {
    const r = await api.testWebhook();
    setMsg({ ok: r.success, text: r.success ? `Test delivered (HTTP ${r.status_code}).` : `Test failed: ${r.error || `HTTP ${r.status_code}`}` });
  });

  return (
    <div className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-ink-900/30 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div className="card-accent max-h-[90vh] w-full max-w-2xl animate-pop overflow-y-auto p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-ink-900">Outbound webhook</h2>
            <p className="mt-0.5 text-xs text-ink-500">Where qualified leads are delivered</p>
          </div>
          <button className="btn-ghost h-8 w-8 p-0" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="my-4 text-sm leading-relaxed text-ink-600">
          Every lead that becomes <span className="font-medium text-ink-800">auto-qualified</span> or is{" "}
          <span className="font-medium text-ink-800">approved</span> is POSTed as structured JSON to this URL. Discord and Slack
          webhook URLs are detected and receive a summary plus the JSON in a code block. Need a test endpoint? Try{" "}
          <a className="font-medium text-brand-700 underline decoration-brand-200 underline-offset-2 transition-colors hover:decoration-brand-600" href="https://webhook.site" target="_blank" rel="noreferrer">webhook.site</a>.
        </p>
        <label className="label" htmlFor="hook">Destination URL</label>
        <input id="hook" className="input font-mono text-xs" placeholder="https://webhook.site/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        <div className="mt-4 flex gap-2">
          <button className="btn-primary" disabled={!!busy || url.trim() === (saved || "")} onClick={save}>
            {busy === "save" ? <><span className="spinner" /> Saving</> : "Save"}
          </button>
          <button className="btn-ghost" disabled={!!busy || !saved} onClick={test}>
            {busy === "test" ? <><span className="spinner" /> Sending</> : "Send test"}
          </button>
        </div>
        {msg && (
          <p className={`mt-4 animate-pop rounded-lg border-2 px-3 py-2 text-sm ${msg.ok ? "border-sage-400 bg-sage-50 text-sage-700" : "border-wine-400 bg-wine-50 text-wine-700"}`}>
            {msg.text}
          </p>
        )}
        <p className="mt-3 text-xs text-ink-500">Private, loopback and cloud-metadata addresses are refused (SSRF protection).</p>

        <DeliveryLog onOpenLead={onOpenLead} refreshKey={saved} />
      </div>
    </div>
  );
}

function DeliveryLog({ onOpenLead, refreshKey }) {
  const [needsRetry, setNeedsRetry] = useState(false);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [retrying, setRetrying] = useState(null);

  const load = useCallback(async () => {
    try {
      const all = await api.deliveries(needsRetry);
      // "Needs retry": only failures not fixed by a later successful delivery, one row per lead
      // (the newest failed attempt), so each lead gets exactly one Retry button.
      const seen = new Set();
      setRows(needsRetry ? all.filter((d) => !d.resolved && !seen.has(d.lead_id) && seen.add(d.lead_id)) : all);
      setError(null);
    } catch (e) { setError(e.message); }
  }, [needsRetry]);

  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => { const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  async function retry(leadId) {
    setRetrying(leadId);
    try { await api.retryWebhook(leadId); } catch (e) { setError(e.message); }
    await load();
    setRetrying(null);
  }

  const unresolved = new Set((rows || []).filter((r) => !r.resolved).map((r) => r.lead_id)).size;
  return (
    <section className="mt-6 border-t-2 border-brand-100 pt-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink-900">Delivery log</h3>
          <p className="text-xs text-ink-500">
            Every outbound attempt across all leads
            {unresolved > 0 && <> · <span className="font-semibold text-wine-700">{unresolved} lead{unresolved > 1 ? "s" : ""} not delivered</span></>}
          </p>
        </div>
        <div className="flex gap-1 rounded-lg border-2 border-ink-200 p-0.5 text-xs font-semibold">
          {[[false, "All"], [true, "Needs retry"]].map(([val, label]) => (
            <button key={label} onClick={() => setNeedsRetry(val)}
              className={`rounded-md px-2.5 py-1 transition-colors ${needsRetry === val ? (val ? "bg-wine-600 text-white" : "bg-brand-600 text-white") : "text-ink-600 hover:bg-ink-100"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="mb-2 rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-xs text-wine-700">{error}</p>}
      {rows === null ? (
        <div className="flex items-center gap-2 text-xs text-ink-500"><span className="spinner" /> Loading</div>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border-2 border-dashed border-ink-200 px-4 py-6 text-center text-xs text-ink-500">
          {needsRetry ? "✓ Nothing needs a retry. Every qualified or approved lead has been delivered." : "No deliveries yet. They appear when a lead is auto-qualified or approved."}
        </p>
      ) : (
        <div className="max-h-72 overflow-auto rounded-xl border-2 border-brand-200">
          <table className="w-full text-xs">
            <thead className="sticky top-0 border-b-2 border-brand-200 bg-brand-50 text-left text-[10px] font-bold tracking-wider text-brand-800 uppercase">
              <tr>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Lead</th>
                <th className="px-3 py-2">Trigger</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t border-ink-200 align-top">
                  <td className="px-3 py-2 whitespace-nowrap text-ink-600">{fmtTime(d.created_at)}</td>
                  <td className="px-3 py-2">
                    <button className="text-left font-semibold text-brand-700 underline decoration-brand-200 underline-offset-2 hover:decoration-brand-600" onClick={() => onOpenLead(d.lead_id)}>
                      {d.lead_label}
                    </button>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-ink-600">{d.trigger} #{d.attempt}</td>
                  <td className="px-3 py-2">
                    {d.success ? <span className="font-semibold text-sage-700">✓ HTTP {d.status_code}</span> : (
                      <span className="font-semibold text-wine-700" title={d.response_snippet || ""}>
                        ✕ {d.error || `HTTP ${d.status_code}`}
                        {d.resolved && <span className="ml-1 font-normal text-sage-700">(later delivered)</span>}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {!d.resolved && ["AUTO_QUALIFIED", "APPROVED"].includes(d.lead_status) && (
                      <button className="btn-ghost px-2 py-1 text-xs" disabled={retrying === d.lead_id} onClick={() => retry(d.lead_id)}>
                        {retrying === d.lead_id ? <span className="spinner" /> : "↻"} Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
