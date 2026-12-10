import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { getReviewState, startReview } from "@/lib/claims/review";

/** GET: human review state of one run (tasks, assessments, annotations, metrics). POST: start the review. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review">) {
  const guard = await requireApi("analysis:read", req);
  if (guard.response) return guard.response;
  try {
    const { id, runId } = await params;
    return ok(await getReviewState(guard.user, id, runId));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const { id, runId } = await params;
    const res = await startReview(guard.user, id, runId, await readJson(req));
    return ok(res, res.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
