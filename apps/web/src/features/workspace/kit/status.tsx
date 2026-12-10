import type { Tone } from "./primitives";

type Kind = "decision" | "route" | "risk" | "processing" | "step" | "file" | "consistency" | "review";
const maps: Record<Kind, Record<string, [string, Tone]>> = {
  decision: {
    covered: ["Covered", "success"],
    not_covered: ["Not covered", "neutral"],
    undetermined: ["Undetermined", "warning"],
  },
  route: {
    automatic: ["Automatic", "accent"],
    human_review: ["Needs human review", "warning"],
    fraud_review: ["Needs fraud review", "risk"],
  },
  risk: {
    low: ["Low risk", "success"],
    medium: ["Medium risk", "warning"],
    high: ["High risk", "risk"],
    unknown: ["Risk unknown", "neutral"],
  },
  processing: {
    received: ["Saved · not analysed", "neutral"],
    queued: ["Queued", "neutral"],
    running: ["Processing", "accent"],
    analyzing: ["Analysing", "accent"],
    awaiting_review: ["Awaiting review", "warning"],
    done: ["Completed", "success"],
    succeeded: ["Completed", "success"],
    completed: ["Completed", "success"],
    failed: ["Failed", "risk"],
  },
  step: {
    pending: ["Pending", "neutral"],
    running: ["Running", "accent"],
    done: ["Done", "success"],
    skipped: ["Skipped", "neutral"],
    failed: ["Failed", "risk"],
  },
  file: {
    used: ["Evidence extracted", "success"],
    low_quality: ["Low quality", "warning"],
    unreadable: ["Unreadable", "risk"],
    ignored: ["Not used", "neutral"],
  },
  consistency: {
    consistent: ["Consistent", "success"],
    ambiguous: ["Ambiguous", "warning"],
    inconsistent: ["Contradiction identified", "risk"],
  },
  review: {
    APPROVE: ["Approved", "success"],
    DECLINE: ["Declined", "neutral"],
    REQUEST_INFORMATION: ["Information requested", "warning"],
    ESCALATE: ["Escalated", "risk"],
  },
};

const fallback = (v: string) =>
  v.replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export function statusLabel(kind: Kind, value?: string | null) {
  if (!value) return "Pending";
  return maps[kind][value]?.[0] ?? maps[kind][value.toLowerCase()]?.[0] ?? fallback(value);
}

/** Contextual status pill. Colour is reserved for meaning: green settled, amber attention, red risk. */
export function StatusBadge({
  kind,
  value,
  plain = false,
  short = false,
}: {
  kind: Kind;
  value?: string | null;
  /** Dot + text only, for dense tables. */
  plain?: boolean;
  /** Drop the "Needs" / "risk" wording for narrow table columns. */
  short?: boolean;
}) {
  const v = value ?? "";
  const [full, tone] = maps[kind][v] ?? maps[kind][v.toLowerCase()] ?? [v ? fallback(v) : "Pending", "neutral" as Tone];
  const text = short ? full.replace(/^Needs /, "").replace(/ risk$/, "").replace(/^Risk /, "").replace(/^./, (c) => c.toUpperCase()) : full;
  return (
    <span className={(plain ? "vc-dot " : "vc-badge ") + "is-" + tone}>
      <i aria-hidden />
      {text}
    </span>
  );
}

export function Confidence({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  return (
    <span className="vc-conf" title={pct + "% confidence"}>
      <span aria-hidden>
        <em style={{ width: pct + "%" }} className={pct >= 90 ? "is-high" : pct >= 70 ? "is-mid" : "is-low"} />
      </span>
      {pct}%
    </span>
  );
}
