import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";
import { saveLetter } from "@/lib/claims/review";

/** Saves the human-reviewed letter beside the unchanged AI draft. */
export async function PUT(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]/review/letter">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi(undefined, req);
  if (guard.response) return guard.response;
  try {
    const p = await params;
    return ok(await saveLetter(guard.user, p.id, p.runId, await readJson(req)), 200);
  } catch (e) {
    return errorResponse(e);
  }
}
