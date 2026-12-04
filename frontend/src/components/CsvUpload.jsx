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
  return (
    <div className="space-y-3 text-sm">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); setFile(e.dataTransfer.files[0] || null); }}
        onClick={() => inputRef.current?.click()}
        className={`cursor-pointer rounded-lg border-2 border-dashed p-5 text-center transition ${dragging ? "border-slate-500 bg-slate-100" : "border-slate-300 hover:bg-slate-50"}`}>
        <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden"
          onChange={(e) => setFile(e.target.files[0] || null)} />
        <p className="font-medium text-slate-700">{file ? file.name : "Drop a .csv here or click to choose"}</p>
        <p className="mt-1 text-xs text-slate-500">Columns: <code>source</code>, <code>raw_text</code>, optional <code>external_id</code> · max 200 rows</p>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary flex-1" disabled={!file || busy} onClick={upload}>{busy ? "Uploading…" : "Upload & process"}</button>
        <button className="btn-ghost" onClick={downloadSample}>Sample CSV</button>
      </div>
      {error && <p className="rounded-lg bg-rose-50 p-2 text-rose-700">{error}</p>}

      {batch && (
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-slate-600">
            <span>{batch.status === "DONE" ? "Finished" : "Processing"} · {p.finished}/{p.total} rows</span>
            <span>{p.done} ok · {p.duplicate} dup · {p.failed} failed</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full bg-slate-900 transition-all" style={{ width: `${p.percent}%` }} />
          </div>
          <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
                <tr><th className="px-2 py-1.5">#</th><th className="px-2">Row</th><th className="px-2">Lead</th><th className="px-2">Detail</th></tr>
              </thead>
              <tbody>
                {batch.rows.map((r) => (
                  <tr key={r.row_number} className={`border-t border-slate-100 ${r.lead_id ? "cursor-pointer hover:bg-slate-50" : ""}`}
                    onClick={() => r.lead_id && onOpenLead(r.lead_id)}>
                    <td className="px-2 py-1.5 text-slate-400">{r.row_number}</td>
                    <td className="px-2"><StatusBadge status={r.status} /></td>
                    <td className="px-2"><StatusBadge status={r.lead_status} /></td>
                    <td className="px-2 text-slate-600">
                      {r.error ? <span className="text-rose-700">{r.error}</span> : <span className="line-clamp-1">{r.preview}</span>}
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
