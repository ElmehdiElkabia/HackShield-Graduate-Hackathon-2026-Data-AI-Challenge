import { can, type Role } from "./permissions.ts";

/**
 * Claim access policy (resource level). Role permissions decide *what* a user may do; this decides
 * *which claims* they may do it to.
 *
 * - ADMIN: every claim.
 * - CLAIM_HANDLER ("Insurance analyst", the primary workflow): claims they created, claims assigned
 *   to them, and unassigned claims waiting in the human or fraud review queue (the shared pool).
 * - FRAUD_ANALYST: claims assigned to them and claims in the fraud review queue.
 *
 * Writes (new analysis runs, reviews) additionally need the matching role permission.
 * The official synthetic claims are seeded as database claims and follow the same policy.
 */
export type Actor = { id: string; role: Role };
export type ClaimScope = { createdById: string | null; assigneeId: string | null; queue: "HUMAN_REVIEW" | "FRAUD_REVIEW" | null };

export function canAccessClaim(actor: Actor, claim: ClaimScope): boolean {
  if (!can(actor.role, "claims:read")) return false;
  switch (actor.role) {
    case "ADMIN":
      return true;
    case "CLAIM_HANDLER":
      return claim.createdById === actor.id || claim.assigneeId === actor.id || (claim.queue !== null && claim.assigneeId === null);
    case "FRAUD_ANALYST":
      return claim.assigneeId === actor.id || claim.queue === "FRAUD_REVIEW";
    default:
      return false;
  }
}

/** The same policy as a Prisma `where` filter, for list queries. Must stay equivalent to canAccessClaim. */
export function claimWhere(actor: Actor) {
  if (!can(actor.role, "claims:read")) return { id: { in: [] as string[] } };
  switch (actor.role) {
    case "ADMIN":
      return {};
    case "CLAIM_HANDLER":
      return { OR: [{ createdById: actor.id }, { assigneeId: actor.id }, { queue: { in: ["HUMAN_REVIEW" as const, "FRAUD_REVIEW" as const] }, assigneeId: null }] };
    case "FRAUD_ANALYST":
      return { OR: [{ assigneeId: actor.id }, { queue: "FRAUD_REVIEW" as const }] };
    default:
      return { id: { in: [] as string[] } };
  }
}

/** Starting a new analysis on an existing claim. */
export const canAnalyseClaim = (actor: Actor, claim: ClaimScope) => can(actor.role, "claims:create") && canAccessClaim(actor, claim);

/** Queue a claim moves to after the engine routes it, or after a reviewer decision. */
export function queueAfterRoute(route: string | undefined): ClaimScope["queue"] {
  return route === "human_review" ? "HUMAN_REVIEW" : route === "fraud_review" ? "FRAUD_REVIEW" : null;
}
export function queueAfterReview(decision: "APPROVE" | "DECLINE" | "REQUEST_INFORMATION" | "ESCALATE", current: ClaimScope["queue"]): ClaimScope["queue"] {
  if (decision === "ESCALATE") return "FRAUD_REVIEW";
  if (decision === "REQUEST_INFORMATION") return current ?? "HUMAN_REVIEW";
  return null;
}
