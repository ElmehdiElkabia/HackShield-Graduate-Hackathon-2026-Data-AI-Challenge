"use client";
import type { ClaimInput, ClaimResult } from "@/lib/ai/types";
import { Fragment, type ReactNode } from "react";
import { compareClaim, type Comparison, type ComparisonStatus, type PolicyPeriod } from "@/lib/analysis/contradictions";
import { StatusBadge } from "../kit/status";
import { Notice } from "../kit/states";

const statusText: Record<ComparisonStatus, { label: string; tone: string }> = {
  match: { label: "Consistent", tone: "is-success" },
  within: { label: "Within period", tone: "is-success" },
  differs: { label: "Differs", tone: "is-warning" },
  outside: { label: "Outside period", tone: "is-risk" },
  not_extracted: { label: "Not extracted", tone: "is-neutral" },
  not_comparable: { label: "Cannot compare", tone: "is-neutral" },
};

/**
 * Declared facts next to what the engine extracted, for the analyst to read. It never recomputes or
 * overrides the engine: the engine's consistency status, fraud score and signals are shown as returned.
 */
export function ContradictionExplorer({
  input,
  r,
  policy,
  onOpen,
  extra,
}: {
  input: ClaimInput;
  r: ClaimResult;
  policy?: PolicyPeriod | null;
  onOpen?: (evidenceId: string) => void;
  /** Optional content under each comparison topic (e.g. reviewer annotations), shown once per topic. */
  extra?: (topic: Comparison["topic"]) => ReactNode;
}) {
  const list = compareClaim(input, r, policy);
  return (
    <div>
      <div className="vc-engineview">
        <span>Engine consistency</span>
        <StatusBadge kind="consistency" value={r.evidence_store.consistency.status} />
        <span>Fraud risk</span>
        <StatusBadge kind="risk" value={r.fraud_risk} />
        <code>{r.fraud_score.toFixed(2)}</code>
        <span>· {r.fraud_signals.length} signals · {r.evidence_store.consistency.issues.length} issues</span>
      </div>
      {/* Scrolls inside its card when the column is narrow; becomes stacked cards on very narrow widths. */}
      <div className="vc-compare-wrap">
      <table className="vc-grid vc-compare">
        <thead>
          <tr>
            <th scope="col" className="is-topic">Comparison</th>
            <th scope="col" className="is-num">Declared</th>
            <th scope="col" className="is-num">Observed</th>
            <th scope="col" className="is-diffcol">Difference</th>
            <th scope="col" className="is-sources">Sources</th>
            <th scope="col" className="is-status">Result</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c, i) => (
            <Fragment key={i}>
            <tr className={c.status === "differs" ? "is-diff" : c.status === "outside" ? "is-out" : ""}>
              <td className="is-topic">
                {c.label}
                {c.note && <small>{c.note}</small>}
              </td>
              <td className="is-num" data-label="Declared">{c.declared ?? "—"}</td>
              <td className="is-num" data-label="Observed">{c.observed ?? "—"}</td>
              <td className="is-diffcol" data-label="Difference">{c.difference ?? "—"}</td>
              <td className="is-sources" data-label="Sources">
                {c.sources.length
                  ? c.sources.map((s) =>
                      onOpen ? (
                        <button key={s.evidence_id} type="button" className="vc-linkbtn" title={s.source_ref ?? undefined} onClick={() => onOpen(s.evidence_id)}>
                          {s.evidence_id}
                        </button>
                      ) : (
                        <code key={s.evidence_id} title={s.source_ref ?? undefined}>
                          {s.evidence_id}{" "}
                        </code>
                      ),
                    )
                  : "—"}
              </td>
              <td className="is-status" data-label="Result">
                <span className={"vc-badge " + statusText[c.status].tone}>{statusText[c.status].label}</span>
              </td>
            </tr>
            {extra && list.findLastIndex((x) => x.topic === c.topic) === i && (
              <tr className="vc-compare-extra">
                <td colSpan={6}>{extra(c.topic)}</td>
              </tr>
            )}
            </Fragment>
          ))}
        </tbody>
      </table>
      </div>
      <Notice>
        These comparisons explain the record; they do not change the engine&apos;s decision or score. A difference is a suspected inconsistency and a
        high fraud risk is a risk signal: both mean further investigation is required, not that fraud occurred.
      </Notice>
    </div>
  );
}
