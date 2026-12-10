import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { recordOutcome } from "@/lib/claims/review";

/** Records a review outcome (decision, evidence request or escalation) for this run. */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/outcome">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await recordOutcome(guard.user, p.id, p.runId, await readJson(req)), 200);
  } catch (e) {
    return errorResponse(e);
  }
}
