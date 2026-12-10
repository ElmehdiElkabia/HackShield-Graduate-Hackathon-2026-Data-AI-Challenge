import { requireApi } from "@/lib/auth/server";
import { getClaimHistory } from "@/lib/claims/service";
import { errorResponse, ok } from "@/lib/claims/errors";

/** GET /api/claims/[id]/history — audit events of one accessible claim, newest first. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/history">) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  try {
    const limit = Number(new URL(req.url).searchParams.get("limit") ?? 100) || 100;
    return ok({ events: await getClaimHistory(guard.user, (await params).id, limit) });
  } catch (e) {
    return errorResponse(e);
  }
}
