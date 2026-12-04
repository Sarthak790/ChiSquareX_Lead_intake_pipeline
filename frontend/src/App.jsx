import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import IntakePanel from "./components/IntakePanel";
import LeadTable from "./components/LeadTable";
import LeadDrawer from "./components/LeadDrawer";
import SettingsModal from "./components/SettingsModal";

// [key, label, active-tab classes, inactive dot colour]
const FILTERS = [
  ["ALL", "All", "border-brand-600 bg-brand-600 text-white shadow-brand-600/30", "bg-brand-500"],
  ["AUTO_QUALIFIED", "Auto-qualified", "border-sage-600 bg-sage-600 text-white shadow-sage-600/30", "bg-sage-500"],
  ["NEEDS_REVIEW", "Needs review", "border-ochre-500 bg-ochre-500 text-white shadow-ochre-500/30", "bg-ochre-500"],
  ["APPROVED", "Approved", "border-steel-600 bg-steel-600 text-white shadow-steel-600/30", "bg-steel-500"],
  ["REJECTED", "Rejected", "border-crimson-600 bg-crimson-600 text-white shadow-crimson-600/30", "bg-crimson-500"],
];

// One-line feature chips under the header subtitle: [label, colours]
const FEATURES = [
  ["⚡ Groq-powered LLM extraction", "border-brand-200 bg-brand-50 text-brand-700"],
  ["🧾 Schema-validated, no hallucinations", "border-plum-200 bg-plum-50 text-plum-700"],
  ["🌐 Live DNS/MX & website checks", "border-sage-200 bg-sage-50 text-sage-700"],
  ["⚖️ Deterministic routing", "border-steel-200 bg-steel-50 text-steel-700"],
  ["👤 Human review queue", "border-ochre-200 bg-ochre-50 text-ochre-700"],
  ["🔗 Webhooks with retry", "border-crimson-200 bg-crimson-50 text-crimson-700"],
  ["🛡️ SSRF-safe", "border-ink-300 bg-ink-50 text-ink-700"],
];

// [label, count key, card classes, value colour]
const STATS = [
  ["Total leads", "ALL", "border-brand-400 from-brand-50", "text-brand-700"],
  ["Auto-qualified", "AUTO_QUALIFIED", "border-sage-400 from-sage-50", "text-sage-700"],
  ["Awaiting review", "NEEDS_REVIEW", "border-ochre-400 from-ochre-50", "text-ochre-700"],
  ["Approved", "APPROVED", "border-steel-400 from-steel-50", "text-steel-700"],
  ["Rejected", "REJECTED", "border-crimson-400 from-crimson-50", "text-crimson-700"],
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
  const [copied, setCopied] = useState(false);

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

  const endpoint = `${window.location.origin}/api/ingest`;
  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(endpoint);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  };
  const c = data.counts || {};

  return (
    <div className="min-h-screen">
      <header className="sticky top-3 z-30 mx-auto mt-3 max-w-7xl px-5">
        <div className="card-accent border-flow flex items-center justify-between gap-4 px-5 py-3 backdrop-blur-md [--fill:rgb(255_255_255/0.88)]">
          <div className="flex items-center gap-3">
            <div className="group flex h-11 w-11 items-center justify-center rounded-xl border-2 border-brand-200 bg-white shadow-md shadow-brand-600/15 transition-transform duration-300 hover:-rotate-6 hover:scale-105">
              <img src="/app-icon.png" alt="" className="h-8 w-8 drop-shadow-sm" />
            </div>
            <div>
              <h1 className="bg-gradient-to-r from-brand-700 via-plum-600 to-crimson-600 bg-clip-text text-xl leading-tight font-extrabold tracking-tight text-transparent">
                ShallNotPass
              </h1>
              <p className="text-xs text-ink-500 italic">You shall not pass… unless you're a qualified lead.</p>
              <ul className="mt-1.5 hidden flex-wrap gap-1.5 md:flex">
                {FEATURES.map(([label, cls]) => (
                  <li key={label}
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap transition-transform duration-200 hover:-translate-y-px ${cls}`}>
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={copyEndpoint} title="Copy webhook endpoint"
              className="group hidden items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1.5 font-mono text-[11px] text-brand-800 transition-all duration-200 hover:-translate-y-px hover:border-brand-400 hover:shadow-md md:flex">
              <span className="rounded bg-crimson-600 px-1.5 py-0.5 font-sans text-[10px] font-bold text-white">POST</span>
              /api/ingest
              <span className="text-brand-400 transition-colors group-hover:text-brand-700">{copied ? "copied ✓" : "copy"}</span>
            </button>
            <a className="btn-ghost" href="/docs" target="_blank" rel="noreferrer">API docs</a>
            <button className="btn-primary group" onClick={() => setShowSettings(true)}>
              <svg className="h-4 w-4 transition-transform duration-500 group-hover:rotate-90" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M7.84 1.804A1 1 0 0 1 8.82 1h2.36a1 1 0 0 1 .98.804l.331 1.652a6.993 6.993 0 0 1 1.929 1.115l1.598-.54a1 1 0 0 1 1.186.447l1.18 2.044a1 1 0 0 1-.205 1.251l-1.267 1.113a7.047 7.047 0 0 1 0 2.228l1.267 1.113a1 1 0 0 1 .206 1.25l-1.18 2.045a1 1 0 0 1-1.187.447l-1.598-.54a6.993 6.993 0 0 1-1.929 1.115l-.33 1.652a1 1 0 0 1-.98.804H8.82a1 1 0 0 1-.98-.804l-.331-1.652a6.993 6.993 0 0 1-1.929-1.115l-1.598.54a1 1 0 0 1-1.186-.447l-1.18-2.044a1 1 0 0 1 .205-1.251l1.267-1.114a7.05 7.05 0 0 1 0-2.227L1.821 7.773a1 1 0 0 1-.206-1.25l1.18-2.045a1 1 0 0 1 1.187-.447l1.598.54A6.992 6.992 0 0 1 7.51 3.456l.33-1.652ZM10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" clipRule="evenodd" />
              </svg>
              Webhook
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-6">
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {STATS.map(([label, key, cls, valueCls], i) => (
            <button key={key} onClick={() => setFilter(key)} style={{ animationDelay: `${i * 50}ms` }}
              className={`animate-fade-up rounded-2xl border-2 bg-gradient-to-br to-white px-4 py-3 text-left shadow-sm transition-all duration-200 hover:-translate-y-1 hover:shadow-lg ${cls} ${
                filter === key ? "ring-2 ring-offset-2 ring-offset-[#f5f7fc] ring-brand-300" : ""}`}>
              <div className="text-[11px] font-semibold tracking-wide text-ink-600 uppercase">{label}</div>
              <div className={`mt-1 text-2xl font-bold tracking-tight tabular-nums ${valueCls}`}>{c[key] ?? 0}</div>
            </button>
          ))}
        </div>

        <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
          <div className="lg:sticky lg:top-36 lg:self-start">
            <IntakePanel onIngested={refresh} onOpenLead={setOpenId} />
          </div>

          <section className="card-accent min-w-0 animate-fade-up overflow-hidden" style={{ animationDelay: "80ms" }}>
            <div className="flex flex-wrap items-center gap-3 border-b-2 border-brand-100 bg-ink-50/60 p-3">
              <nav className="flex flex-wrap gap-1.5">
                {FILTERS.map(([key, label, active, dot]) => (
                  <button key={key} onClick={() => setFilter(key)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-semibold transition-all duration-200 hover:-translate-y-px ${
                      filter === key ? `${active} shadow-md` : "border-ink-300 bg-white text-ink-600 hover:border-ink-400 hover:text-ink-900 hover:shadow-sm"}`}>
                    {filter !== key && <span className={`h-2 w-2 rounded-full ${dot}`} />}
                    {label}
                    <span className={`rounded-md px-1.5 py-px text-[11px] tabular-nums ${filter === key ? "bg-white/25" : "bg-ink-100 text-ink-500"}`}>
                      {c[key] ?? 0}
                    </span>
                  </button>
                ))}
              </nav>
              <div className="ml-auto flex gap-2">
                <div className="relative">
                  <svg className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-brand-500" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z" clipRule="evenodd" />
                  </svg>
                  <input className="input w-52 pl-8" placeholder="Search leads…" value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <a className="btn-ghost group" href={api.exportUrl(filter, debounced)}>
                  <svg className="h-4 w-4 text-crimson-600 transition-transform duration-200 group-hover:translate-y-0.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path d="M10.75 2.75a.75.75 0 0 0-1.5 0v8.614L6.295 8.235a.75.75 0 1 0-1.09 1.03l4.25 4.5a.75.75 0 0 0 1.09 0l4.25-4.5a.75.75 0 0 0-1.09-1.03l-2.955 3.129V2.75Z" />
                    <path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" />
                  </svg>
                  Export CSV
                </a>
              </div>
            </div>
            {error && <p className="m-3 rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-sm text-wine-700">Could not load leads: {error}</p>}
            <LeadTable items={data.items} loading={loading} onOpen={setOpenId} selectedId={openId} />
          </section>
        </div>
      </main>

      {openId && <LeadDrawer leadId={openId} onClose={() => setOpenId(null)} onChanged={refresh} />}
      {showSettings && (
        <SettingsModal onClose={() => setShowSettings(false)}
          onOpenLead={(id) => { setShowSettings(false); setOpenId(id); }} />
      )}
    </div>
  );
}
