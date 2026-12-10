import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { createAnnotation } from "@/lib/claims/review";

/** Adds an annotation to an evidence item, issue, signal or comparison of this run. */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/annotations">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await createAnnotation(guard.user, p.id, p.runId, await readJson(req)), 201);
  } catch (e) {
    return errorResponse(e);
  }
}
