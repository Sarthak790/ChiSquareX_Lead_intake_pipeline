import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import StatusBadge from "./StatusBadge";

const SAMPLE_CSV = `source,raw_text,external_id
email,"Hi, I'm Aarav from Northstar Robotics (northstar.ai). Need a custom workflow integration by next month, budget $12k. Reach me at aarav@northstar.ai",ns-1
form,"BUY CHEAP FOLLOWERS NOW CLICK HERE!!!",sp-1
dm,"looking for help with a billing bug on our account, no email attached",dm-1
email,,empty-row
email,"Hello, I'm Priya from Razorpay (priya@razorpay.com). We'd like a demo of your AI agent platform for our support team, budget about $20k.",rz-1
`;

function downloadSample() {
  const url = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "sample_leads.csv" });
  a.click();
  URL.revokeObjectURL(url);
}

export default function CsvUpload({ onIngested, onOpenLead }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [batch, setBatch] = useState(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  // Poll the batch until every row is finished.
  useEffect(() => {
    if (!batch || batch.status === "DONE") return;
    const t = setTimeout(async () => {
      try {
        const b = await api.batch(batch.batch_id);
        setBatch(b);
        onIngested();
      } catch (err) {
        setError(err.message);
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [batch, onIngested]);

  async function upload() {
    setBusy(true); setError(null); setBatch(null);
    try {
      const r = await api.uploadCsv(file);
      setBatch(await api.batch(r.batch_id));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const p = batch?.progress;
  const running = batch && batch.status !== "DONE";
  return (
    <div className="space-y-4 text-sm">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); setFile(e.dataTransfer.files[0] || null); }}
        onClick={() => inputRef.current?.click()}
        className={`group cursor-pointer rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all duration-200 ${
          dragging ? "scale-[1.01] border-crimson-400 bg-crimson-50" : "border-brand-300 bg-brand-50/40 hover:border-brand-500 hover:bg-brand-50"}`}>
        <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden"
          onChange={(e) => setFile(e.target.files[0] || null)} />
        <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-crimson-500 text-white shadow-md ring-2 ring-surface transition-transform duration-300 group-hover:-translate-y-1">
          <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path d="M9.25 13.25a.75.75 0 0 0 1.5 0V4.636l2.955 3.129a.75.75 0 0 0 1.09-1.03l-4.25-4.5a.75.75 0 0 0-1.09 0l-4.25 4.5a.75.75 0 1 0 1.09 1.03L9.25 4.636v8.614Z" />
            <path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" />
          </svg>
        </div>
        <p className="font-medium text-ink-800">{file ? file.name : "Drop a .csv here, or click to browse"}</p>
        <p className="mt-1 text-xs text-ink-500">
          Columns <code className="rounded bg-ink-100 px-1">source</code>, <code className="rounded bg-ink-100 px-1">raw_text</code>, optional <code className="rounded bg-ink-100 px-1">external_id</code> · up to 200 rows
        </p>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary flex-1" disabled={!file || busy} onClick={upload}>
          {busy ? <><span className="spinner" /> Uploading</> : "Upload & process"}
        </button>
        <button className="btn-ghost" onClick={downloadSample}>Sample CSV</button>
      </div>
      {error && <p className="animate-pop rounded-lg border-2 border-wine-400 bg-wine-50 px-3 py-2 text-wine-700">{error}</p>}

      {batch && (
        <div className="animate-pop space-y-2.5">
          <div className="flex justify-between text-xs text-ink-600">
            <span className="font-medium">{running ? "Processing" : "Finished"} · {p.finished}/{p.total} rows</span>
            <span>
              <span className="font-semibold text-sage-700">{p.done} ok</span> ·{" "}
              <span className="font-semibold text-plum-700">{p.duplicate} dup</span> ·{" "}
              <span className="font-semibold text-wine-700">{p.failed} failed</span>
            </span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full border border-ink-200 bg-ink-100">
            <div className={`h-full rounded-full bg-gradient-to-r from-brand-600 via-plum-500 to-crimson-500 transition-[width] duration-500 ease-out ${running ? "progress-active" : ""}`}
              style={{ width: `${Math.max(p.percent, 3)}%` }} />
          </div>
          <div className="max-h-72 overflow-auto rounded-xl border border-brand-200">
            <table className="w-full text-xs">
              <thead className="sticky top-0 border-b border-brand-200 bg-brand-50 text-left text-[10px] font-semibold tracking-wider text-brand-800 uppercase">
                <tr><th className="px-2.5 py-2">#</th><th className="px-2">Row</th><th className="px-2">Lead</th><th className="px-2">Detail</th></tr>
              </thead>
              <tbody>
                {batch.rows.map((r) => (
                  <tr key={r.row_number} onClick={() => r.lead_id && onOpenLead(r.lead_id)}
                    className={`border-t border-ink-200 transition-colors ${r.lead_id ? "cursor-pointer hover:bg-brand-50/50" : ""}`}>
                    <td className="px-2.5 py-2 text-ink-400 tabular-nums">{r.row_number}</td>
                    <td className="px-2"><StatusBadge status={r.status} /></td>
                    <td className="px-2"><StatusBadge status={r.lead_status} /></td>
                    <td className="px-2 text-ink-600">
                      {r.error ? <span className="text-wine-700">{r.error}</span> : <span className="line-clamp-1">{r.preview}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
