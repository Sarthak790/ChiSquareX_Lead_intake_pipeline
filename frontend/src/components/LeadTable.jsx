import StatusBadge from "./StatusBadge";
import { fmtTime } from "../api";

const URGENCY = {
  HIGH: "text-wine-600",
  MEDIUM: "text-ochre-600",
  LOW: "text-ink-400",
};
const INTENT = {
  SALES: "border-brand-200 bg-brand-50 text-brand-700",
  PARTNERSHIP: "border-plum-200 bg-plum-50 text-plum-700",
  SUPPORT: "border-ochre-200 bg-ochre-50 text-ochre-700",
  SPAM: "border-wine-200 bg-wine-50 text-wine-700",
  UNKNOWN: "border-ink-200 bg-ink-50 text-ink-600",
};
const AVATAR = [
  "from-brand-500 to-brand-600",
  "from-crimson-500 to-crimson-600",
  "from-plum-500 to-brand-600",
  "from-sage-500 to-brand-600",
  "from-ochre-500 to-crimson-600",
];

function WebhookIcon({ webhook, status }) {
  if (!["AUTO_QUALIFIED", "APPROVED"].includes(status)) return <span className="text-ink-300">—</span>;
  if (!webhook) return <span title="Delivery pending" className="inline-block h-2 w-2 animate-pulse-dot rounded-full bg-ink-400" />;
  return webhook.success ? (
    <span title={`Delivered (HTTP ${webhook.status_code})`} className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-sage-50 text-sage-600 ring-1 ring-sage-500/25">
      <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z" clipRule="evenodd" /></svg>
    </span>
  ) : (
    <span title={webhook.error || "Failed"} className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-wine-50 text-wine-600 ring-1 ring-wine-500/25">
      <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" /></svg>
    </span>
  );
}

function Avatar({ name }) {
  const initials = (name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const hue = AVATAR[[...(name || "?")].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AVATAR.length];
  return (
    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${hue} text-[11px] font-bold text-white shadow-sm ring-2 ring-surface`}>
      {initials}
    </span>
  );
}

function Confidence({ value }) {
  if (value == null) return <span className="text-ink-300">—</span>;
  const pct = Math.round(value * 100);
  const bar = value >= 0.75 ? "bg-sage-500" : value >= 0.5 ? "bg-ochre-500" : "bg-wine-500";
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-12 overflow-hidden rounded-full border border-ink-200 bg-ink-100">
        <div className={`h-full rounded-full ${bar} transition-[width] duration-500`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-ink-600 tabular-nums">{value.toFixed(2)}</span>
    </div>
  );
}

export default function LeadTable({ items, loading, onOpen, selectedId }) {
  if (!items.length) {
    return (
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-brand-200 bg-gradient-to-br from-brand-50 to-crimson-50 text-brand-500">
          {loading ? <span className="spinner" /> : (
            <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859M2.25 13.5V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.5M2.25 13.5l2.7-7.2A2.25 2.25 0 0 1 7.06 4.5h9.88a2.25 2.25 0 0 1 2.11 1.8l2.7 7.2" /></svg>
          )}
        </div>
        <p className="text-sm font-medium text-ink-700">{loading ? "Loading leads" : "No leads in this view yet"}</p>
        {!loading && <p className="mt-1 text-xs text-ink-500">Paste one on the left, upload a CSV, or POST to the webhook.</p>}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b-2 border-brand-200 bg-gradient-to-r from-brand-50 to-crimson-50/60 text-left text-[10px] font-bold tracking-wider text-brand-800 uppercase">
          <tr>
            <th className="px-4 py-2.5">Lead</th>
            <th className="px-3 py-2.5">Intent</th>
            <th className="px-3 py-2.5">Confidence</th>
            <th className="px-3 py-2.5">Status</th>
            <th className="px-3 py-2.5 text-center" title="Outbound webhook">Hook</th>
          </tr>
        </thead>
        <tbody>
          {items.map((l, i) => {
            const selected = selectedId === l.lead_id;
            return (
              <tr key={l.lead_id} onClick={() => onOpen(l.lead_id)}
                style={{ animationDelay: `${Math.min(i * 30, 450)}ms` }}
                className={`animate-fade-up cursor-pointer border-b border-ink-200 align-top transition-colors duration-150 ${
                  selected ? "bg-brand-50 outline-2 -outline-offset-2 outline-brand-500" : "hover:bg-brand-50/60 hover:outline-2 hover:-outline-offset-2 hover:outline-crimson-400"}`}>
                <td className="px-4 py-3">
                  {/* Slack-message layout: avatar, bold sender + timestamp, then the routing reason as the message */}
                  <div className="flex items-start gap-3">
                    <Avatar name={l.company_name || l.contact_name || l.email} />
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate font-bold text-ink-900">
                          {l.company_name || l.contact_name || <span className="font-normal text-ink-500 italic">Unknown sender</span>}
                        </span>
                        <span className="shrink-0 text-[11px] text-ink-500">{fmtTime(l.created_at)}</span>
                      </div>
                      <div className="truncate text-xs text-ink-500">{l.email || "no email"} · {l.source}</div>
                      <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-ink-700">{l.routing_reason}</p>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 text-xs">
                  {l.intent ? (
                    <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${INTENT[l.intent] || INTENT.UNKNOWN}`}>{l.intent}</span>
                  ) : "—"}
                  <div className={`mt-1 font-medium ${URGENCY[l.urgency] || ""}`}>{l.urgency && `${l.urgency.toLowerCase()} urgency`}</div>
                </td>
                <td className="px-3 py-3"><Confidence value={l.confidence_score} /></td>
                <td className="px-3 py-3"><StatusBadge status={l.status} /></td>
                <td className="px-3 py-3 text-center"><WebhookIcon webhook={l.webhook} status={l.status} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
