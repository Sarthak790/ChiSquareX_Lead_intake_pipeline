import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import IntakePanel from "./components/IntakePanel";
import LeadTable from "./components/LeadTable";
import LeadDrawer from "./components/LeadDrawer";
import SettingsModal from "./components/SettingsModal";

const FILTERS = [
  ["ALL", "All"],
  ["AUTO_QUALIFIED", "Auto-qualified"],
  ["NEEDS_REVIEW", "Needs review"],
  ["APPROVED", "Approved"],
  ["REJECTED", "Rejected"],
];

export default function App() {
  const [filter, setFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [data, setData] = useState({ items: [], counts: {}, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => { const t = setTimeout(() => setDebounced(query), 300); return () => clearTimeout(t); }, [query]);

  const refresh = useCallback(async () => {
    try {
      setData(await api.leads(filter, debounced));
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [filter, debounced]);

  useEffect(() => { refresh(); }, [refresh]);
  // Light polling so background work (CSV rows, webhook deliveries) shows up without manual refresh.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Lead Intake &amp; Triage</h1>
            <p className="text-xs text-slate-500">
              LLM extraction · live DNS/HTTP enrichment · deterministic routing · human review
            </p>
          </div>
          <div className="flex items-center gap-2">
            <code className="hidden rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600 md:block">POST {origin}/api/ingest</code>
            <a className="btn-ghost" href="/docs" target="_blank" rel="noreferrer">API docs</a>
            <button className="btn-ghost" onClick={() => setShowSettings(true)}>⚙ Webhook</button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-5 px-4 py-5 lg:grid-cols-[380px_1fr]">
        <div className="lg:sticky lg:top-5 lg:self-start">
          <IntakePanel onIngested={refresh} onOpenLead={setOpenId} />
        </div>

        <section className="card min-w-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">
            <nav className="flex flex-wrap gap-1">
              {FILTERS.map(([key, label]) => (
                <button key={key} onClick={() => setFilter(key)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${filter === key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                  {label}
                  <span className={`ml-1.5 rounded px-1.5 text-xs ${filter === key ? "bg-white/20" : "bg-slate-100 text-slate-500"}`}>
                    {data.counts?.[key] ?? 0}
                  </span>
                </button>
              ))}
            </nav>
            <div className="ml-auto flex gap-2">
              <input className="input w-48" placeholder="Search text…" value={query} onChange={(e) => setQuery(e.target.value)} />
              <a className="btn-ghost" href={api.exportUrl(filter, debounced)}>Export CSV</a>
            </div>
          </div>
          {error && <p className="m-3 rounded-lg bg-rose-50 p-2 text-sm text-rose-700">Could not load leads: {error}</p>}
          <LeadTable items={data.items} loading={loading} onOpen={setOpenId} selectedId={openId} />
        </section>
      </main>

      {openId && <LeadDrawer leadId={openId} onClose={() => setOpenId(null)} onChanged={refresh} />}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}
