import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { getPrisma } from "@/lib/prisma";
import { sessionValid } from "./credentials";
import { can, isRole, type Permission, type Role } from "./permissions";
import { canAccessClaim, canAnalyseClaim, type Actor } from "./access";
import { safeReturnTo } from "./redirect";
import { recordAudit } from "./server-audit";

export type SessionUser = { id: string; name: string; email: string; role: Role };

/**
 * The signed-in user, re-read from the database on every request so role changes and
 * deactivation take effect immediately. Returns null for anonymous, expired or revoked sessions.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  // Sessions are per request: never part of a prerendered shell (Auth.js also reads crypto).
  await connection();
  let session;
  try {
    session = await auth();
  } catch {
    return null;
  }
  const id = session?.user?.id;
  if (!id) return null;
  let user;
  try {
    user = await getPrisma().user.findUnique({
      where: { id },
      select: { id: true, name: true, email: true, role: true, active: true, sessionVersion: true },
    });
  } catch {
    return null;
  }
  if (!user || !isRole(user.role) || !sessionValid({ sub: id, sv: session?.sv, at: session?.at }, user, Math.floor(Date.now() / 1000))) return null;
  return { id: user.id, name: user.name, email: user.email, role: user.role };
});

type Guard = { user: SessionUser; response?: never } | { user?: never; response: Response };
const json = (status: number, code: string) => Response.json({ status: "error", error: { code } }, { status, headers: { "Cache-Control": "no-store" } });

/** API guard: 401 when not signed in, 403 when the role lacks the permission. */
export async function requireApi(permission?: Permission, req?: Request): Promise<Guard> {
  const user = await getCurrentUser();
  if (!user) return { response: json(401, "unauthenticated") };
  if (permission && !can(user.role, permission)) {
    await recordAudit("access.denied", { actorId: user.id, metadata: { permission, path: req ? new URL(req.url).pathname : null, outcome: "denied" } });
    return { response: json(403, "forbidden") };
  }
  return { user };
}

/**
 * CSRF defence for state-changing API routes. Session cookies are SameSite=Lax, and the request
 * must also prove it came from this origin (Origin header, or Sec-Fetch-Site from a modern browser).
 */
export function sameOrigin(req: Request): Response | null {
  const target = new URL(req.url);
  const expected = target.protocol + "//" + (req.headers.get("host") ?? target.host);
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  if (origin ? origin === expected : site === "same-origin") return null;
  return json(403, "cross_origin_request");
}

/** Database claim visible to the user, or null (callers answer 404 so existence is not revealed). */
export async function findAccessibleClaim(user: Actor, reference: string) {
  const claim = await getPrisma().claim.findUnique({ where: { reference } });
  return claim && canAccessClaim(user, claim) ? claim : null;
}

/** The persisted analysis run behind an external job id, if the user may read its claim. */
export async function findAccessibleRun(user: Actor, jobId: string) {
  if (!can(user.role, "analysis:read")) return null;
  const run = await getPrisma().analysisRun.findUnique({ where: { externalJobId: jobId }, include: { claim: true } });
  return run && canAccessClaim(user, run.claim) ? run : null;
}

export { canAnalyseClaim };

/** Page guard used inside a Suspense boundary. Redirects anonymous users to /login. */
export async function requirePage(permission: Permission): Promise<{ user: SessionUser; allowed: boolean }> {
  const user = await getCurrentUser();
  if (!user) {
    const path = safeReturnTo((await headers()).get("x-vericlaim-path"), "");
    redirect(path ? "/login?returnTo=" + encodeURIComponent(path) : "/login");
  }
  const allowed = can(user.role, permission);
  if (!allowed) await recordAudit("access.denied", { actorId: user.id, metadata: { permission, outcome: "denied" } });
  return { user, allowed };
}
