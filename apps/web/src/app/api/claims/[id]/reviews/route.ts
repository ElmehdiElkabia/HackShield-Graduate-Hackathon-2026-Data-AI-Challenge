import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { recordLegacyDecision } from "@/lib/claims/review";

/**
 * Original decision endpoint, kept for compatibility. It applies the review workspace rules to the
 * latest analysis run (see POST /api/claims/[id]/analyses/[runId]/review/outcome).
 */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/reviews">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    return ok(await recordLegacyDecision(guard.user, (await params).id, await readJson(req)), 201);
  } catch (e) {
    return errorResponse(e);
  }
}
