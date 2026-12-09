import { useCan } from "@/features/auth/user-context";
import Link from "next/link";
import { CheckCircle2, ChevronRight, CircleX, Gavel, ScanLine, UsersRound } from "lucide-react";
import { label, link, type Row } from "../model";
import { IconTile, Panel, TextLink, type Tone } from "../kit/primitives";

export type ActivityEvent = {
  date: string;
  kind: "completed" | "failed" | "fraud" | "review" | "decision";
  title: string;
  row: Row;
};

const kinds = {
  completed: { icon: CheckCircle2, tone: "success" },
  failed: { icon: CircleX, tone: "risk" },
  fraud: { icon: ScanLine, tone: "risk" },
  review: { icon: UsersRound, tone: "warning" },
  decision: { icon: Gavel, tone: "primary" },
} as const satisfies Record<ActivityEvent["kind"], { icon: unknown; tone: Tone }>;

/** Derive the timeline the overview shows from workspace rows (analysis results, review requests, reviewer decisions). */
export function activityFrom(rows: Row[]): ActivityEvent[] {
  return rows.flatMap((row) => {
    const events: ActivityEvent[] = [];
    if (row.result || row.status.toLowerCase() === "failed")
      events.push({
        date: row.updated,
        kind: row.result ? "completed" : "failed",
        title: row.result ? "Claim analysis completed" : "Analysis failed",
        row,
      });
    if (row.result?.needs_human_review)
      events.unshift({
        date: row.updated,
        kind: row.result.route === "fraud_review" ? "fraud" : "review",
        title: row.result.route === "fraud_review" ? "Fraud review requested" : "Human review requested",
        row,
      });
    if (row.review)
      events.unshift({
        date: row.review.date,
        kind: "decision",
        title: label(row.review.decision) + " · " + row.review.reviewer,
        row,
      });
    return events;
  });
}

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(new Date(iso));

export function ActivityPanel({
  events,
  fixture,
  suffix,
}: {
  events: ActivityEvent[];
  fixture: boolean;
  suffix: string;
}) {
  const allowed = useCan();
  return (
    <Panel
      title="Recent analysis activity"
      className="vc-activity"
      action={allowed("audit:read") ? <TextLink href={"/audit" + suffix}>Audit trail</TextLink> : undefined}
    >
      <ul>
        {events.map((e, i) => {
          const k = kinds[e.kind];
          return (
            <li key={i}>
              <Link href={link(e.row) + suffix}>
                <IconTile icon={k.icon} tone={k.tone} />
                <span>
                  <b>
                    {e.title}
                    <time dateTime={e.date}>{fixture ? "Fixture" : when(e.date)}</time>
                  </b>
                  <small>
                    {e.row.claim.claim_id} · {label(e.row.claim.incident.type)} ·{" "}
                    {e.row.claim.policy_id}
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
      {!events.length && <p className="vc-empty">No recorded activity in this range.</p>}
    </Panel>
  );
}
