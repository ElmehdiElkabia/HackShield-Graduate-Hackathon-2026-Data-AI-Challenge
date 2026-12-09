import type { ClaimResult } from "@/lib/ai/types";
import { money } from "../model";
import { percentage } from "../intelligence";
import { Panel, TextLink } from "../kit/primitives";

const groups = [
  {
    name: "Covered",
    color: "var(--success)",
    pick: (r: ClaimResult) => r.decision === "covered",
    signal: (rs: ClaimResult[]) =>
      money(rs.reduce((n, r) => n + (r.eligible_amount_eur ?? 0), 0)) + " eligible",
  },
  {
    name: "Human review",
    color: "var(--warning)",
    pick: (r: ClaimResult) => r.route === "human_review",
    signal: (rs: ClaimResult[]) => "Avg confidence " + avg(rs, (r) => r.confidence),
  },
  {
    name: "Fraud review",
    color: "var(--risk)",
    pick: (r: ClaimResult) => r.route === "fraud_review",
    signal: (rs: ClaimResult[]) =>
      "Peak fraud score " + Math.max(...rs.map((r) => r.fraud_score)).toFixed(2),
  },
  {
    name: "Not covered",
    color: "#94a3b8",
    pick: (r: ClaimResult) => r.decision === "not_covered",
    signal: (rs: ClaimResult[]) => "Avg confidence " + avg(rs, (r) => r.confidence),
  },
] as const;

function avg(rs: ClaimResult[], f: (r: ClaimResult) => number) {
  return Math.round((100 * rs.reduce((n, r) => n + f(r), 0)) / rs.length) + "%";
}

/** Decision distribution, laid out like the reference's coverage panel: stacked bar + per-decision rows. */
export function DecisionCoverage({
  results,
  automatic,
  suffix,
}: {
  results: ClaimResult[];
  automatic: string;
  suffix: string;
}) {
  const total = results.length;
  const data = groups.map((g) => {
    const rs = results.filter(g.pick);
    return { ...g, rs, share: percentage(rs.length, total) };
  });
  return (
    <Panel
      title="Decision distribution"
      hint="Share of analyzed claims by decision and routing. Review routes can overlap with covered decisions."
      className="vc-coverage"
      action={<TextLink href={"/claims" + suffix}>View claims</TextLink>}
    >
      <div className="vc-stackrow">
        <div className="vc-stack" role="img" aria-label={data.map((d) => `${d.name} ${d.share}`).join(", ")}>
          {data.map((d) =>
            d.rs.length ? <i key={d.name} style={{ background: d.color, flexGrow: d.rs.length }} /> : null,
          )}
        </div>
        <span>
          Automated <b>{automatic}</b>
        </span>
      </div>
      <table className="vc-table vc-covtable">
        <thead>
          <tr>
            <th scope="col">Decision</th>
            <th scope="col" colSpan={2}>
              Share
            </th>
            <th scope="col">Key signals</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.name}>
              <th scope="row">
                <i style={{ background: d.color }} aria-hidden />
                {d.name}
              </th>
              <td className="vc-share">{d.share}</td>
              <td className="vc-barcell">
                <span className="vc-bar" aria-hidden>
                  <em style={{ background: d.color, width: total ? (100 * d.rs.length) / total + "%" : 0 }} />
                </span>
              </td>
              <td className="vc-signal">
                <b>
                  {d.rs.length} {d.rs.length === 1 ? "claim" : "claims"}
                </b>
                <small>{d.rs.length ? d.signal(d.rs) : "None in range"}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
