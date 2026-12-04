import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import IntakePanel from "./components/IntakePanel";
import LeadTable from "./components/LeadTable";
import LeadDrawer from "./components/LeadDrawer";
import SettingsModal from "./components/SettingsModal";

// Status filters, shown Slack-style as #channels: [key, channel name, topic, dot colour]
const CHANNELS = [
  ["ALL", "all-leads", "Every lead, newest first", "bg-brand-500"],
  ["AUTO_QUALIFIED", "auto-qualified", "Verified business leads, delivered to the webhook automatically", "bg-sage-500"],
  ["NEEDS_REVIEW", "needs-review", "Leads waiting for a human decision: inspect, edit, approve or reject", "bg-ochre-500"],
  ["APPROVED", "approved", "Approved by a reviewer and delivered to the webhook", "bg-steel-500"],
  ["REJECTED", "rejected", "Spam, gibberish, or no actionable request", "bg-wine-500"],
];

// Feature one-liners (sidebar "Features" section)
const FEATURES = [
  ["⚡", "Groq-powered LLM extraction"],
  ["🧾", "Schema-validated, no hallucinations"],
  ["🌐", "Live DNS/MX & website checks"],
  ["⚖️", "Deterministic routing"],
  ["👤", "Human review queue"],
  ["🔗", "Webhooks with retry"],
  ["🛡️", "SSRF-safe"],
];

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("theme", theme); } catch { /* private mode */ }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

export default function App() {
  const [filter, setFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [data, setData] = useState({ items: [], counts: {}, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // ?lead=<id> deep-links straight to a lead's trace (shareable link to one lead)
  const [openId, setOpenId] = useState(() => new URLSearchParams(window.location.search).get("lead"));
  const [showSettings, setShowSettings] = useState(false);
  const [theme, toggleTheme] = useTheme();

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

  const counts = data.counts || {};
  const channel = CHANNELS.find(([key]) => key === filter) || CHANNELS[0];

  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar
        counts={counts} filter={filter} onFilter={setFilter} online={!error}
        theme={theme} onToggleTheme={toggleTheme}
        onWebhook={() => setShowSettings(true)} exportHref={api.exportUrl(filter, debounced)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* channel header */}
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-ink-200 bg-surface px-5 py-3">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 text-lg font-black text-ink-900">
              <span className="text-ink-500">#</span>{channel[1]}
              <span className="ml-1 rounded-md border border-ink-300 px-1.5 text-xs font-bold text-ink-600 tabular-nums">{counts[filter] ?? 0}</span>
            </h1>
            <p className="truncate text-xs text-ink-600">{channel[2]}</p>
          </div>
          {/* mobile: channels as a dropdown (sidebar is hidden below md) */}
          <select className="input w-auto md:hidden" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {CHANNELS.map(([key, name]) => <option key={key} value={key}>#{name} ({counts[key] ?? 0})</option>)}
          </select>
          <div className="relative">
            <svg className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-ink-500" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z" clipRule="evenodd" />
            </svg>
            <input className="input w-56 pl-8" placeholder={`Search #${channel[1]}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button className="btn-ghost md:hidden" onClick={toggleTheme} aria-label="Toggle theme">{theme === "dark" ? "☀" : "☾"}</button>
          <button className="btn-ghost md:hidden" onClick={() => setShowSettings(true)}>Webhook</button>
        </header>

        <main className="flex-1 overflow-y-auto">
          <div className="grid gap-5 p-5 xl:grid-cols-[380px_1fr]">
            <div className="xl:sticky xl:top-0 xl:self-start">
              <IntakePanel onIngested={refresh} onOpenLead={setOpenId} />
            </div>
            <section className="card-accent min-w-0 animate-fade-up overflow-hidden" style={{ animationDelay: "60ms" }}>
              <div className="flex items-center justify-between border-b border-ink-200 px-4 py-2.5">
                <span className="text-sm font-bold text-ink-900">
                  {data.total} lead{data.total === 1 ? "" : "s"}{debounced && <span className="font-normal text-ink-600"> matching “{debounced}”</span>}
                </span>
                <a className="btn-ghost py-1 text-xs" href={api.exportUrl(filter, debounced)}>⇩ Export CSV</a>
              </div>
              {error && <p className="m-3 rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-sm text-wine-700">Could not load leads: {error}</p>}
              <LeadTable items={data.items} loading={loading} onOpen={setOpenId} selectedId={openId} />
            </section>
          </div>
        </main>
      </div>

      {openId && <LeadDrawer leadId={openId} onClose={() => setOpenId(null)} onChanged={refresh} />}
      {showSettings && (
        <SettingsModal onClose={() => setShowSettings(false)}
          onOpenLead={(id) => { setShowSettings(false); setOpenId(id); }} />
      )}
    </div>
  );
}

function Sidebar({ counts, filter, onFilter, online, theme, onToggleTheme, onWebhook, exportHref }) {
  const [copied, setCopied] = useState(false);
  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/api/ingest`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <aside className="hidden w-64 shrink-0 flex-col bg-side text-side-fg md:flex">
      {/* workspace header */}
      <div className="border-b border-side-border bg-side-top px-4 pt-4 pb-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white shadow-sm transition-transform duration-300 hover:-rotate-6 hover:scale-105">
            <img src="/app-icon.png" alt="" className="h-7 w-7" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[17px] font-black tracking-tight">ShallNotPass</div>
            <div className="flex items-center gap-1.5 text-[11px] text-side-muted">
              <span className={`h-2 w-2 rounded-full ${online ? "bg-sage-500" : "bg-wine-500 animate-pulse-dot"}`} />
              {online ? "API online" : "API unreachable"}
            </div>
          </div>
        </div>
        <p className="mt-2 text-[11.5px] leading-snug text-side-muted italic">You shall not pass… unless you're a qualified lead.</p>
        <button onClick={copyEndpoint} title="Copy webhook endpoint"
          className="mt-3 flex w-full items-center justify-between rounded-md border border-side-border px-2.5 py-1.5 font-mono text-[11px] text-side-muted transition-colors hover:bg-side-hover hover:text-side-fg">
          <span><span className="mr-1.5 rounded bg-crimson-500 px-1 py-px font-sans text-[10px] font-bold text-white">POST</span>/api/ingest</span>
          <span>{copied ? "copied ✓" : "copy"}</span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3 text-[15px]">
        <SectionTitle>Channels</SectionTitle>
        {CHANNELS.map(([key, name, , dot]) => {
          const active = filter === key;
          const n = counts[key] ?? 0;
          const attention = key === "NEEDS_REVIEW" && n > 0;
          return (
            <button key={key} onClick={() => onFilter(key)}
              className={`group mb-px flex w-full items-center gap-2 rounded-md px-2.5 py-1 text-left transition-colors ${
                active ? "bg-side-active font-bold text-white" : attention ? "font-bold text-side-fg hover:bg-side-hover" : "text-side-muted hover:bg-side-hover hover:text-side-fg"}`}>
              <span className="w-3 text-center opacity-70">#</span>
              <span className="flex-1 truncate">{name}</span>
              {attention && !active ? (
                <span className="rounded-full bg-crimson-500 px-1.5 text-[11px] font-black text-white">{n}</span>
              ) : (
                <span className="flex items-center gap-1.5 text-[11px] tabular-nums opacity-80">
                  <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />{n}
                </span>
              )}
            </button>
          );
        })}

        <SectionTitle>Tools</SectionTitle>
        <SideItem icon="⚙" onClick={onWebhook}>Webhook settings</SideItem>
        <SideItem icon="⇩" href={exportHref}>Export this channel</SideItem>
        <SideItem icon="📄" href="/docs" external>API docs</SideItem>
        <SideItem icon={theme === "dark" ? "☀" : "☾"} onClick={onToggleTheme}>
          {theme === "dark" ? "Light mode" : "Dark mode"}
        </SideItem>

        <SectionTitle>Features</SectionTitle>
        <ul className="space-y-0.5 px-2.5 pb-2 text-[12.5px] text-side-muted">
          {FEATURES.map(([icon, label]) => (
            <li key={label} className="flex items-center gap-2"><span className="w-4 text-center">{icon}</span>{label}</li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}

function SectionTitle({ children }) {
  return <div className="mt-3 mb-1 px-2.5 text-[12px] font-bold tracking-wide text-side-muted uppercase first:mt-0">{children}</div>;
}

function SideItem({ icon, children, onClick, href, external }) {
  const cls = "mb-px flex w-full items-center gap-2 rounded-md px-2.5 py-1 text-left text-side-muted transition-colors hover:bg-side-hover hover:text-side-fg";
  const body = <><span className="w-3 text-center">{icon}</span><span className="truncate">{children}</span></>;
  return href
    ? <a className={cls} href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>{body}</a>
    : <button className={cls} onClick={onClick}>{body}</button>;
}
