import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { updateAnnotation } from "@/lib/claims/review";

/** Edits an annotation; the previous content is kept as a revision. */
export async function PATCH(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/annotations/[annotationId]">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await updateAnnotation(guard.user, p.id, p.runId, p.annotationId, await readJson(req)), 200);
  } catch (e) {
    return errorResponse(e);
  }
}
