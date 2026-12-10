/**
 * Single source of truth for what each role may do. Safe to import from client code: it holds no
 * secrets and only drives UI hints there. Every server entry point re-checks with the same table.
 */
export const roles = ["ADMIN", "CLAIM_HANDLER", "FRAUD_ANALYST"] as const;
export type Role = (typeof roles)[number];

export const permissions = [
  "claims:read",
  "claims:create", // create claims, upload evidence, launch AI analyses
  "claims:update", // edit claim details while the claim's state allows it
  "claims:archive", // archive claims (never deletes evidence, runs or reviews)
  "analysis:read",
  "evidence:read",
  "review:human", // approve, deny, request evidence
  "claims:escalate", // send a claim to fraud review
  "review:fraud", // fraud decisions and investigation notes
  "evaluation:read",
  "audit:read",
  "users:manage",
  "settings:manage",
  "profile:self",
] as const;
export type Permission = (typeof permissions)[number];

const matrix: Record<Role, readonly Permission[]> = {
  ADMIN: permissions,
  CLAIM_HANDLER: [
    "claims:read",
    "claims:create",
    "claims:update",
    "claims:archive",
    "analysis:read",
    "evidence:read",
    "review:human",
    "claims:escalate",
    "review:fraud",
    "evaluation:read",
    "profile:self",
  ],
  FRAUD_ANALYST: ["claims:read", "analysis:read", "evidence:read", "review:fraud", "evaluation:read", "profile:self"],
};

/** Deny by default: unknown roles or permissions are never granted. */
export function can(role: string | null | undefined, permission: Permission): boolean {
  return !!role && Object.hasOwn(matrix, role) && matrix[role as Role].includes(permission);
}

export const isRole = (value: unknown): value is Role => typeof value === "string" && (roles as readonly string[]).includes(value);

export const roleLabel: Record<Role, string> = {
  ADMIN: "Administrator",
  // The primary hackathon workflow: one analyst creates, analyses, investigates and reviews claims.
  CLAIM_HANDLER: "Insurance analyst",
  FRAUD_ANALYST: "Fraud analyst",
};

/** Page access. A route missing from this table is denied for every role. */
export const pagePermission: Record<string, Permission> = {
  "/dashboard": "claims:read",
  "/claims": "claims:read",
  "/claims/new": "claims:create",
  "/claims/[id]": "claims:read",
  "/claims/[id]/analysis": "analysis:read",
  "/claims/[id]/evidence": "evidence:read",
  "/review": "review:human",
  "/fraud": "review:fraud",
  "/evidence": "evidence:read",
  "/evaluation": "evaluation:read",
  "/audit": "audit:read",
  "/settings": "profile:self",
  "/profile": "profile:self",
};

/** The review decisions a role may record, per queue. */
export function reviewPermission(decision: "APPROVE" | "DECLINE" | "REQUEST_INFORMATION" | "ESCALATE", queue: "human" | "fraud"): Permission {
  if (queue === "fraud") return "review:fraud";
  return decision === "ESCALATE" ? "claims:escalate" : "review:human";
}
