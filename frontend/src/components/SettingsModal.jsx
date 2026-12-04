import { useEffect, useState } from "react";
import { api } from "../api";

export default function SettingsModal({ onClose }) {
  const [url, setUrl] = useState("");
  const [saved, setSaved] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.settings().then((s) => { setUrl(s.outbound_webhook_url || ""); setSaved(s.outbound_webhook_url); })
      .catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);

  async function run(fn) {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }

  const save = () => run(async () => {
    const s = await api.saveSettings(url.trim());
    setSaved(s.outbound_webhook_url);
    setMsg({ ok: true, text: s.outbound_webhook_url ? "Saved. Qualified and approved leads will be POSTed here." : "Webhook cleared." });
  });
  const test = () => run(async () => {
    const r = await api.testWebhook();
    setMsg({ ok: r.success, text: r.success ? `Test delivered (HTTP ${r.status_code}).` : `Test failed: ${r.error || `HTTP ${r.status_code}`}` });
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="card w-full max-w-lg p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Outbound webhook</h2>
          <button className="btn-ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="mb-3 text-sm text-slate-600">
          Every lead that becomes <b>Auto-qualified</b> or is <b>Approved</b> is POSTed as JSON to this URL.
          Discord and Slack webhook URLs are detected and sent in their message format.
          Need a test endpoint? Grab one at <a className="underline" href="https://webhook.site" target="_blank" rel="noreferrer">webhook.site</a>.
        </p>
        <label className="label" htmlFor="hook">Destination URL</label>
        <input id="hook" className="input" placeholder="https://webhook.site/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        <div className="mt-3 flex gap-2">
          <button className="btn-primary" disabled={busy || url.trim() === (saved || "")} onClick={save}>Save</button>
          <button className="btn-ghost" disabled={busy || !saved} onClick={test}>Send test</button>
        </div>
        {msg && <p className={`mt-3 rounded-lg p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</p>}
        <p className="mt-4 text-xs text-slate-500">Private, loopback and metadata addresses are refused (SSRF protection).</p>
      </div>
    </div>
  );
}
