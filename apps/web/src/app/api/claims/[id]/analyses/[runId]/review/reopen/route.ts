import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { reopenReview } from "@/lib/claims/review";

/** POST { type, justification, version }: reopens a completed review; the closed state is kept as a revision. */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/reopen">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await reopenReview(guard.user, p.id, p.runId, await readJson(req)), 200);
  } catch (e) {
    return errorResponse(e);
  }
}
