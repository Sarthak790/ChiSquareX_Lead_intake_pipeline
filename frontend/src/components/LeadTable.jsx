import StatusBadge from "./StatusBadge";
import { fmtTime } from "../api";

const URGENCY = { HIGH: "text-rose-600", MEDIUM: "text-amber-600", LOW: "text-slate-500" };

function WebhookIcon({ webhook, status }) {
  if (!["AUTO_QUALIFIED", "APPROVED"].includes(status)) return <span className="text-slate-300">—</span>;
  if (!webhook) return <span title="Delivery pending" className="text-slate-400">…</span>;
  return webhook.success
    ? <span title={`Delivered (HTTP ${webhook.status_code})`} className="text-emerald-600">✓</span>
    : <span title={webhook.error || "Failed"} className="text-rose-600">✕</span>;
}

export default function LeadTable({ items, loading, onOpen, selectedId }) {
  if (!items.length) {
    return (
      <div className="p-10 text-center text-sm text-slate-500">
        {loading ? "Loading…" : "No leads in this view yet. Paste one on the left, or upload a CSV."}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">Lead</th>
            <th className="px-3 py-2">Intent</th>
            <th className="px-3 py-2">Conf.</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2" title="Outbound webhook">Hook</th>
            <th className="px-3 py-2">Why</th>
          </tr>
        </thead>
        <tbody>
          {items.map((l) => (
            <tr key={l.lead_id} onClick={() => onOpen(l.lead_id)}
              className={`cursor-pointer border-b border-slate-100 align-top hover:bg-slate-50 ${selectedId === l.lead_id ? "bg-slate-100" : ""}`}>
              <td className="px-3 py-2.5">
                <div className="font-medium text-slate-900">
                  {l.company_name || l.contact_name || <span className="italic text-slate-400">Unknown sender</span>}
                </div>
                <div className="text-xs text-slate-500">{l.email || "no email"} · {l.source} · {fmtTime(l.created_at)}</div>
              </td>
              <td className="px-3 py-2.5 text-xs">
                <div className="font-medium">{l.intent || "—"}</div>
                <div className={URGENCY[l.urgency] || ""}>{l.urgency}</div>
              </td>
              <td className="px-3 py-2.5 tabular-nums text-xs">{l.confidence_score != null ? l.confidence_score.toFixed(2) : "—"}</td>
              <td className="px-3 py-2.5"><StatusBadge status={l.status} /></td>
              <td className="px-3 py-2.5 text-center"><WebhookIcon webhook={l.webhook} status={l.status} /></td>
              <td className="max-w-xs px-3 py-2.5 text-xs text-slate-600"><span className="line-clamp-2">{l.routing_reason}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
