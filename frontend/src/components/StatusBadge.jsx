const STYLES = {
  AUTO_QUALIFIED: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  NEEDS_REVIEW: "bg-amber-50 text-amber-800 ring-amber-600/20",
  APPROVED: "bg-sky-50 text-sky-700 ring-sky-600/20",
  REJECTED: "bg-rose-50 text-rose-700 ring-rose-600/20",
  RECEIVED: "bg-slate-100 text-slate-600 ring-slate-500/20",
  // batch row statuses
  DONE: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  DUPLICATE: "bg-violet-50 text-violet-700 ring-violet-600/20",
  FAILED: "bg-rose-50 text-rose-700 ring-rose-600/20",
  PENDING: "bg-slate-100 text-slate-600 ring-slate-500/20",
  PROCESSING: "bg-blue-50 text-blue-700 ring-blue-600/20",
};

export const LABELS = {
  AUTO_QUALIFIED: "Auto-qualified",
  NEEDS_REVIEW: "Needs review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  RECEIVED: "Processing…",
};

export default function StatusBadge({ status }) {
  if (!status) return null;
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STYLES[status] || STYLES.PENDING}`}>
      {LABELS[status] || status}
    </span>
  );
}
