import Link from "next/link";
import { AlertCircle, ChevronRight, Info, TriangleAlert, UserRound } from "lucide-react";
import { label, link, money, type Row } from "../model";
import type { attention } from "../intelligence";
import { Panel, RowMenu, TextLink, initials } from "../kit/primitives";

export type QueueItem = { row: Row } & NonNullable<ReturnType<typeof attention>>;

const priorities = [
  { name: "Critical", tone: "risk", icon: AlertCircle },
  { name: "High", tone: "warning", icon: TriangleAlert },
  { name: "Review", tone: "accent", icon: Info },
] as const;

function owner(row: Row) {
  if (row.review) return { name: row.review.reviewer, team: label(row.review.decision) };
  const route = row.result?.route;
  return {
    name: "Unassigned",
    team: route === "fraud_review" ? "Fraud queue" : route === "human_review" ? "Review queue" : "Analysis",
  };
}

export function AttentionTable({
  queue,
  now,
  fixture,
  suffix,
}: {
  queue: QueueItem[];
  now: number;
  fixture: boolean;
  suffix: string;
}) {
  return (
    <Panel
      title="Needs attention"
      count={queue.length}
      className="vc-attention"
      action={<TextLink href={"/claims" + suffix}>View all</TextLink>}
    >
      <div className="vc-tablewrap">
        <table className="vc-table">
          <thead>
            <tr>
              <th scope="col">Priority</th>
              <th scope="col">Claim / Issue</th>
              <th scope="col">Owner</th>
              <th scope="col">Elapsed</th>
              <th scope="col">Action</th>
              <th scope="col">
                <span className="sr-only">More</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {queue.map(({ row, reason, rank, action }, i) => {
              const p = priorities[Math.min(rank, 2)];
              const who = owner(row);
              const minutes = Math.max(0, Math.floor((now - Date.parse(row.updated)) / 60000));
              const elapsed = fixture
                ? "—"
                : minutes >= 1440
                  ? Math.floor(minutes / 1440) + "d " + Math.floor((minutes % 1440) / 60) + "h"
                  : minutes >= 60
                    ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m"
                    : minutes + "m";
              const href = link(row) + suffix;
              return (
                <tr key={row.claim.claim_id}>
                  <td>
                    <span className={"vc-priority tone-" + p.tone}>
                      <p.icon size={15} strokeWidth={2.2} aria-hidden />
                      {p.name}
                    </span>
                  </td>
                  <td className="vc-issue">
                    <b>{row.claim.claim_id}</b>
                    <span>
                      {label(row.claim.incident.type)} · {money(row.claim.estimated_amount_eur)}
                    </span>
                    <small title={reason}>{reason}</small>
                  </td>
                  <td>
                    <span className="vc-owner">
                      <i className={who.name === "Unassigned" ? "is-empty" : ""} aria-hidden>
                        {who.name === "Unassigned" ? <UserRound size={17} /> : initials(who.name)}
                      </i>
                      <span>
                        <b>{who.name}</b>
                        <small>{who.team}</small>
                      </span>
                    </span>
                  </td>
                  <td className={"vc-elapsed" + (rank === 0 && !fixture ? " text-risk" : "")}>
                    {elapsed}
                  </td>
                  <td>
                    <Link className={i === 0 ? "vc-btn vc-btn-primary" : "vc-btn vc-btn-outline"} href={href}>
                      {action}
                      {i === 0 && <ChevronRight size={16} aria-hidden />}
                    </Link>
                  </td>
                  <td>
                    <RowMenu
                      label={"More actions for " + row.claim.claim_id}
                      items={[
                        { href, name: "Open claim" },
                        { href: link(row) + "/evidence" + suffix, name: "Evidence graph" },
                        ...(row.jobId
                          ? [
                              {
                                href: link(row) + "/analysis?job=" + encodeURIComponent(row.jobId),
                                name: "Analysis run",
                              },
                            ]
                          : []),
                      ]}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!queue.length && <p className="vc-empty">No investigations in this range.</p>}
      </div>
    </Panel>
  );
}
