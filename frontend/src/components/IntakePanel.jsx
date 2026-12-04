import { useState } from "react";
import { api } from "../api";
import StatusBadge from "./StatusBadge";
import CsvUpload from "./CsvUpload";

const PRESETS = [
  {
    label: "Messy but legit",
    source: "email",
    text: "fwd: hi!! got your contact from a friend. we run a 40-person logistics startup called FreightPulse (freightpulse.com) and our ops team is drowning in manual whatsapp orders. can we hop on a call this week? need to fix this before Q1. - Neha, neha@freightpulse.com",
  },
  {
    label: "Free email, vague",
    source: "form",
    text: "hey do u guys build custom ai agents? we might need one for our clinic soon, let me know pricing. reach me at doc.rahul99@gmail.com",
  },
  { label: "Spam", source: "form", text: "BUY CHEAP FOLLOWERS NOW CLICK HERE!!!" },
];
const SOURCES = ["email", "form", "dm", "transcript"];

export default function IntakePanel({ onIngested, onOpenLead }) {
  const [tab, setTab] = useState("single");
  return (
    <div className="card">
      <div className="flex border-b border-slate-200 text-sm">
        {[["single", "Paste a lead"], ["csv", "Bulk CSV upload"]].map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
            className={`flex-1 px-4 py-2.5 font-medium ${tab === key ? "border-b-2 border-slate-900 text-slate-900" : "text-slate-500 hover:text-slate-700"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="p-4">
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
    <form onSubmit={submit} className="space-y-3">
      <div>
        <span className="label">Try a sample</span>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button type="button" key={p.label} className="btn-ghost py-1! text-xs"
              onClick={() => { setText(p.text); setSource(p.source); setResult(null); setError(null); }}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className="label" htmlFor="source">Source</label>
        <select id="source" className="input" value={source} onChange={(e) => setSource(e.target.value)}>
          {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="raw">Raw text</label>
        <textarea id="raw" rows={7} className="input font-mono text-xs" value={text}
          placeholder="Paste an email, form submission, DM or call transcript…"
          onChange={(e) => setText(e.target.value)} />
      </div>
      <button className="btn-primary w-full" disabled={busy || !text.trim()}>
        {busy ? "Extracting · enriching · routing…" : "Run pipeline"}
      </button>

      {error && <p className="rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{error}</p>}
      {result && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <StatusBadge status={result.status} />
            {result.duplicate && <span className="text-xs text-violet-700">Duplicate of an existing lead</span>}
          </div>
          <p className="text-slate-700">{result.routing_reason}</p>
          <button type="button" className="text-xs font-medium text-slate-900 underline" onClick={() => onOpenLead(result.lead_id)}>
            Open full trace →
          </button>
        </div>
      )}
    </form>
  );
}
