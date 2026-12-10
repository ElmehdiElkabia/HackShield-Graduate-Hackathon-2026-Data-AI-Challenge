import { requireApi } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { getRun } from "@/lib/claims/runs";

/** GET /api/claims/[id]/analyses/[runId] — one analysis run with its own snapshot, files and result. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/analyses/[runId]">) {
  const guard = await requireApi("analysis:read", req);
  if (guard.response) return guard.response;
  try {
    const { id, runId } = await params;
    return ok(await getRun(guard.user, id, runId));
  } catch (e) {
    return errorResponse(e);
  }
}
