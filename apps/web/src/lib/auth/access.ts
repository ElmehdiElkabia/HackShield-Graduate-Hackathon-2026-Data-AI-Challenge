import { can, type Role } from "./permissions.ts";

/**
 * Claim access policy (resource level). Permissions decide *what* a user may do; this decides
 * *which claims*. With the single ADMIN role an authenticated, active administrator reaches every
 * claim; anyone else reaches none. Relationship checks (file, run, review and annotation belong to
 * the claim in the URL) are enforced separately by each service and stay in force.
 */
export type Actor = { id: string; role: Role };
export type ClaimScope = { createdById: string | null; assigneeId: string | null; queue: "HUMAN_REVIEW" | "FRAUD_REVIEW" | null };

export function canAccessClaim(actor: Actor, claim: ClaimScope): boolean {
  void claim; // ownership no longer restricts access; kept in the signature for call sites and audits
  return can(actor.role, "claims:read");
}

/** The same policy as a Prisma `where` filter, for list queries. Must stay equivalent to canAccessClaim. */
export function claimWhere(actor: Actor) {
  return can(actor.role, "claims:read") ? {} : { id: { in: [] as string[] } };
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
