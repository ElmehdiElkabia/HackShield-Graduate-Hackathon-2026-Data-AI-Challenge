import { requireApi } from "@/lib/auth/server";
import { dashboardStats } from "@/lib/claims/service";
import { errorResponse, ok } from "@/lib/claims/errors";

/** GET /api/dashboard/stats?days=7|30|90 — figures over authorized, active claims. */
export async function GET(req: Request) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  const days = Number(new URL(req.url).searchParams.get("days"));
  try {
    return ok(await dashboardStats(guard.user, [7, 30, 90].includes(days) ? days : null));
  } catch (e) {
    return errorResponse(e);
  }
}
