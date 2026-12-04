import { useState } from "react";
import { api } from "../api";
import StatusBadge, { STATUS_BORDER } from "./StatusBadge";
import CsvUpload from "./CsvUpload";

const PRESETS = [
  {
    label: "Messy but legit",
    tone: "chip-green",
    source: "email",
    text: "fwd: hi!! got your contact from a friend. we run a 40-person logistics startup called FreightPulse (freightpulse.com) and our ops team is drowning in manual whatsapp orders. can we hop on a call this week? need to fix this before Q1. - Neha, neha@freightpulse.com",
  },
  {
    label: "Free email, vague",
    tone: "chip-amber",
    source: "form",
    text: "hey do u guys build custom ai agents? we might need one for our clinic soon, let me know pricing. reach me at doc.rahul99@gmail.com",
  },
  { label: "Spam", tone: "chip-red", source: "form", text: "BUY CHEAP FOLLOWERS NOW CLICK HERE!!!" },
];
const SOURCES = ["email", "form", "dm", "transcript"];
const TABS = [["single", "Paste a lead"], ["csv", "Bulk CSV"]];

export default function IntakePanel({ onIngested, onOpenLead }) {
  const [tab, setTab] = useState("single");
  return (
    <div className="card-accent animate-fade-up overflow-hidden">
      <div className="border-b border-brand-100 bg-gradient-to-r from-brand-50 via-surface to-crimson-50">
        <div className="flex items-center gap-2.5 px-5 pt-5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-brand-200 bg-surface text-brand-600 shadow-sm">
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M10.75 4.75a.75.75 0 0 0-1.5 0v4.5h-4.5a.75.75 0 0 0 0 1.5h4.5v4.5a.75.75 0 0 0 1.5 0v-4.5h4.5a.75.75 0 0 0 0-1.5h-4.5v-4.5Z" /></svg>
          </span>
          <div>
            <h2 className="text-sm font-semibold text-ink-900">New intake</h2>
            <p className="text-xs text-ink-500">Extraction, live verification and routing in one pass.</p>
          </div>
        </div>
        <div className="mt-3 flex gap-5 px-5 text-sm">
          {TABS.map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              className={`group relative pb-2.5 font-semibold transition-colors ${tab === key ? "text-brand-700" : "text-ink-500 hover:text-ink-800"}`}>
              {label}
              <span className={`absolute inset-x-0 -bottom-px h-[3px] origin-left rounded-full bg-gradient-to-r from-brand-600 to-crimson-500 transition-transform duration-300 ease-out ${tab === key ? "scale-x-100" : "scale-x-0 group-hover:scale-x-50"}`} />
            </button>
          ))}
        </div>
      </div>
      <div key={tab} className="animate-fade-in p-5">
        {tab === "single" ? <SingleLead onIngested={onIngested} onOpenLead={onOpenLead} />
                          : <CsvUpload onIngested={onIngested} onOpenLead={onOpenLead} />}
      </div>
    </div>
  );
}

function SingleLead({ onIngested, onOpenLead }) {
  const [source, setSource] = useState("email");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api.ingest(source, text);
      setResult(r);
      onIngested();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <span className="label">Try a sample</span>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button type="button" key={p.label} className={p.tone}
              onClick={() => { setText(p.text); setSource(p.source); setResult(null); setError(null); }}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className="label" htmlFor="source">Source</label>
        <select id="source" className="input cursor-pointer" value={source} onChange={(e) => setSource(e.target.value)}>
          {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="raw">Raw text</label>
        <textarea id="raw" rows={7} className="input resize-y font-mono text-xs leading-relaxed" value={text}
          placeholder="Paste an email, form submission, DM or call transcript…"
          onChange={(e) => setText(e.target.value)} />
      </div>
      <button className="btn-primary group w-full py-2.5" disabled={busy || !text.trim()}>
        {busy ? <><span className="spinner" /> Extracting · verifying · routing</> : <>Run pipeline <Arrow /></>}
      </button>

      {error && <p className="animate-pop rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-sm text-wine-700">{error}</p>}
      {result && (
        <div className={`animate-pop space-y-2 rounded-xl border-2 bg-surface p-3.5 text-sm shadow-sm ${STATUS_BORDER[result.status] || "border-ink-300"}`}>
          <div className="flex items-center justify-between gap-2">
            <StatusBadge status={result.status} />
            {result.duplicate && <span className="text-xs font-medium text-plum-700">Duplicate of an existing lead</span>}
          </div>
          <p className="leading-relaxed text-ink-700">{result.routing_reason}</p>
          <button type="button" onClick={() => onOpenLead(result.lead_id)}
            className="group inline-flex items-center gap-1 text-xs font-semibold text-brand-700 transition-colors hover:text-brand-900">
            Open full trace
            <span className="transition-transform duration-200 group-hover:translate-x-1">→</span>
          </button>
        </div>
      )}
    </form>
  );
}

function Arrow() {
  return (
    <svg className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M3 10a.75.75 0 0 1 .75-.75h10.64l-3.22-3.22a.75.75 0 1 1 1.06-1.06l4.5 4.5a.75.75 0 0 1 0 1.06l-4.5 4.5a.75.75 0 1 1-1.06-1.06l3.22-3.22H3.75A.75.75 0 0 1 3 10Z" clipRule="evenodd" />
    </svg>
  );
}
