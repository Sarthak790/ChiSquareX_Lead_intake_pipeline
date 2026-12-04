// [badge classes, dot colour, pulsing?]
const STYLES = {
  AUTO_QUALIFIED: ["bg-sage-50 text-sage-700 ring-sage-500/50", "bg-sage-500"],
  NEEDS_REVIEW: ["bg-ochre-50 text-ochre-700 ring-ochre-500/50", "bg-ochre-500"],
  APPROVED: ["bg-steel-50 text-steel-700 ring-steel-500/50", "bg-steel-500"],
  REJECTED: ["bg-wine-50 text-wine-700 ring-wine-500/50", "bg-wine-500"],
  RECEIVED: ["bg-brand-50 text-brand-700 ring-brand-500/40", "bg-brand-500", true],
  // batch row statuses
  DONE: ["bg-sage-50 text-sage-700 ring-sage-500/50", "bg-sage-500"],
  DUPLICATE: ["bg-plum-50 text-plum-700 ring-plum-500/50", "bg-plum-500"],
  FAILED: ["bg-wine-50 text-wine-700 ring-wine-500/50", "bg-wine-500"],
  PENDING: ["bg-ink-100 text-ink-600 ring-ink-400/50", "bg-ink-400", true],
  PROCESSING: ["bg-brand-50 text-brand-700 ring-brand-500/40", "bg-brand-500", true],
};

export const LABELS = {
  AUTO_QUALIFIED: "Auto-qualified",
  NEEDS_REVIEW: "Needs review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  RECEIVED: "Processing",
  DONE: "Done",
  DUPLICATE: "Duplicate",
  FAILED: "Failed",
  PENDING: "Queued",
  PROCESSING: "Processing",
};

// Full-perimeter border colour for boxes that summarise a lead's status (use with border-2).
export const STATUS_BORDER = {
  AUTO_QUALIFIED: "border-sage-500",
  NEEDS_REVIEW: "border-ochre-500",
  APPROVED: "border-steel-500",
  REJECTED: "border-wine-500",
  RECEIVED: "border-brand-500",
};

export default function StatusBadge({ status }) {
  if (!status) return null;
  const [cls, dot, pulse] = STYLES[status] || STYLES.PENDING;
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset transition-colors ${cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot} ${pulse ? "animate-pulse-dot" : ""}`} />
      {LABELS[status] || status}
    </span>
  );
}
