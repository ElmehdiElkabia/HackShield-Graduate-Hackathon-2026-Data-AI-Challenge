/**
 * Single source of truth for what each role may do. Safe to import from client code: it holds no
 * secrets and only drives UI hints there. Every server entry point re-checks with the same table.
 */
export const roles = ["ADMIN"] as const;
export type Role = (typeof roles)[number];

/**
 * Capabilities checked by every server entry point. VeriClaim has a single application role: an
 * active ADMIN account may do all of them. The names are kept so each operation still states what
 * it needs, and so a future role cannot silently inherit access.
 */
export const permissions = [
  "claims:read",
  "claims:create", // create claims, upload evidence, launch AI analyses
  "claims:update", // edit claim details while the claim's state allows it
  "claims:archive", // archive claims (never deletes evidence, runs or reviews)
  "analysis:read",
  "evidence:read",
  "review:human", // human review decisions, assertion assessments, annotations
  "claims:escalate", // send a claim to fraud review
  "review:fraud", // fraud investigation decisions and notes
  "evaluation:read",
  "evaluation:run", // benchmarks, stress tests, dataset imports and evaluation exports
  "audit:read",
  "users:manage",
  "settings:manage",
  "profile:self",
] as const;
export type Permission = (typeof permissions)[number];

const matrix: Record<Role, readonly Permission[]> = { ADMIN: permissions };

/** Deny by default: unknown roles or permissions are never granted. */
export function can(role: string | null | undefined, permission: Permission): boolean {
  return !!role && Object.hasOwn(matrix, role) && matrix[role as Role].includes(permission);
}

export const isRole = (value: unknown): value is Role => typeof value === "string" && (roles as readonly string[]).includes(value);

export const roleLabel: Record<Role, string> = { ADMIN: "VeriClaim Administrator" };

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
