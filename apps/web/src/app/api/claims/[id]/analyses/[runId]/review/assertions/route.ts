import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { assessAssertion } from "@/lib/claims/review";

/** Records or revises the semantic assessment of one assertion of this run. */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/assertions">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await assessAssertion(guard.user, p.id, p.runId, await readJson(req)), 201);
  } catch (e) {
    return errorResponse(e);
  }
}
