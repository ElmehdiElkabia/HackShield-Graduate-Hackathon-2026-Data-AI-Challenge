/**
 * Claim processing lifecycle. Pure rules, shared by the service, the analysis pipeline and the UI.
 *
 *   RECEIVED ──submit──► QUEUED ──engine starts──► ANALYZING ──┬─► COMPLETED        (automatic route)
 *      ▲                   │                                    ├─► AWAITING_REVIEW  (human / fraud route)
 *      │                   └──────── rejected / failed ─────────┴─► FAILED
 *   (edits allowed in RECEIVED and FAILED; FAILED, COMPLETED and AWAITING_REVIEW may be re-analysed)
 *   AWAITING_REVIEW ──final review (approve / decline)──► COMPLETED
 *
 * The AI coverage decision, review route and fraud risk are written only by the analysis pipeline.
 * Archiving is a flag, not a state: archived claims keep every run, review and audit record.
 */
export type ProcessingStatus = "RECEIVED" | "QUEUED" | "ANALYZING" | "AWAITING_REVIEW" | "COMPLETED" | "FAILED";
export type ClaimState = { status: ProcessingStatus; archivedAt: Date | string | null };

const transitions: Record<ProcessingStatus, readonly ProcessingStatus[]> = {
  RECEIVED: ["QUEUED"],
  QUEUED: ["ANALYZING", "COMPLETED", "AWAITING_REVIEW", "FAILED"],
  ANALYZING: ["COMPLETED", "AWAITING_REVIEW", "FAILED"],
  AWAITING_REVIEW: ["COMPLETED", "QUEUED"],
  COMPLETED: ["QUEUED"],
  FAILED: ["QUEUED"],
};

export function canTransition(from: ProcessingStatus, to: ProcessingStatus) {
  return from === to || transitions[from].includes(to);
}

const inFlight = (s: ProcessingStatus) => s === "QUEUED" || s === "ANALYZING";

/** Claim facts may change only before an analysis has used them, or after a failed one. */
export const isEditable = (c: ClaimState) => !c.archivedAt && (c.status === "RECEIVED" || c.status === "FAILED");
/** Archiving waits for a running analysis to finish so its result is never orphaned. */
export const isArchivable = (c: ClaimState) => !c.archivedAt && !inFlight(c.status);
/** A new analysis run never replaces earlier runs; it is refused while one is in flight. */
export const canStartAnalysis = (c: ClaimState) => !c.archivedAt && !inFlight(c.status);

/** Processing status after the engine reports a terminal job. */
export function statusAfterRun(job: "done" | "failed", route?: string): ProcessingStatus {
  if (job === "failed") return "FAILED";
  return route === "automatic" ? "COMPLETED" : "AWAITING_REVIEW";
}

/** Processing status after a reviewer decision on a claim awaiting review. */
export function statusAfterReview(decision: "APPROVE" | "DECLINE" | "REQUEST_INFORMATION" | "ESCALATE", current: ProcessingStatus): ProcessingStatus {
  return decision === "APPROVE" || decision === "DECLINE" ? "COMPLETED" : current;
}
