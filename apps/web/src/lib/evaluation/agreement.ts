import { isOverride } from "../analysis/semantic.ts";
import { rate } from "./metrics.ts";

/**
 * Human-vs-AI agreement over persisted reviews. This is human judgement compared with the AI
 * decision of the same analysis run, not objective accuracy: the reviewer can be wrong too.
 * Only completed reviews with a final coverage decision enter the denominator; reviews in progress,
 * evidence requests and escalations are counted separately and reported as excluded.
 * Results are always grouped by the provenance of the reviewed analysis, so reviews of mock outputs
 * are never mixed with reviews of live inference.
 */
export type ReviewRecord = {
  taskId: string;
  claim: string;
  runId: string;
  type: "HUMAN" | "FRAUD";
  status: "IN_PROGRESS" | "EVIDENCE_REQUESTED" | "ESCALATED" | "COMPLETED";
  aiDecision: string;
  humanDecision: "CONFIRM_COVERAGE" | "DECLINE_COVERAGE" | "UNDETERMINED" | null;
  provenance: string;
  revision: number;
};
export type SemanticTotals = { total: number; reviewed: number; supported: number; unsupported: number; insufficient: number; unreviewed: number };

const AI = ["covered", "not_covered", "undetermined"] as const;
const HUMAN = ["CONFIRM_COVERAGE", "DECLINE_COVERAGE", "UNDETERMINED"] as const;

export function agreementReport(records: ReviewRecord[], semantic: Record<string, SemanticTotals> = {}) {
  const groups = [...new Set(records.map((r) => r.provenance)), ...Object.keys(semantic)].filter((v, i, a) => a.indexOf(v) === i).sort();
  return groups.map((provenance) => {
    const rs = records.filter((r) => r.provenance === provenance);
    const eligible = rs.filter((r) => r.status === "COMPLETED" && r.humanDecision);
    const agree = eligible.filter((r) => !isOverride(r.aiDecision, r.humanDecision));
    const s = semantic[provenance] ?? { total: 0, reviewed: 0, supported: 0, unsupported: 0, insufficient: 0, unreviewed: 0 };
    return {
      provenance,
      reviews: rs.length,
      eligible: eligible.length,
      excluded: {
        inProgress: rs.filter((r) => r.status === "IN_PROGRESS").length,
        evidenceRequested: rs.filter((r) => r.status === "EVIDENCE_REQUESTED").length,
        escalated: rs.filter((r) => r.status === "ESCALATED").length,
      },
      agreements: agree.length,
      disagreements: eligible.length - agree.length,
      agreementRate: rate(agree.length, eligible.length, "completed reviews whose final human decision equals the AI decision of the same run"),
      /** Rows = AI decision, columns = human decision, over eligible reviews. */
      overrides: {
        rows: [...AI],
        columns: [...HUMAN],
        matrix: AI.map((a) => HUMAN.map((h) => eligible.filter((r) => r.aiDecision === a && r.humanDecision === h).length)),
      },
      overrideCases: eligible.filter((r) => isOverride(r.aiDecision, r.humanDecision)).map((r) => ({ claim: r.claim, runId: r.runId, ai: r.aiDecision, human: r.humanDecision })),
      /** Recorded route changes: human reviews escalated to the fraud queue. */
      routeChanges: rs.filter((r) => r.type === "HUMAN" && r.status === "ESCALATED").length,
      reopened: rs.filter((r) => r.revision > 0).length,
      semantic: s,
      basis: "Human judgement on persisted reviews; not objective ground-truth accuracy.",
    };
  });
}
