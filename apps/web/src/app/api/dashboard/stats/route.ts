import { requireApi } from "@/lib/auth/server";
import { dashboardStats } from "@/lib/claims/service";
import { ClaimError, errorResponse, ok } from "@/lib/claims/errors";

/** GET /api/dashboard/stats?days=7|30|90 — figures over authorized, active claims. */
export async function GET(req: Request) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  const raw = new URL(req.url).searchParams.get("days");
  try {
    if (raw !== null && !["7", "30", "90"].includes(raw)) throw new ClaimError(422, "invalid_input", "Use a range of 7, 30 or 90 days.", "days");
    return ok(await dashboardStats(guard.user, raw === null ? null : Number(raw)));
  } catch (e) {
    return errorResponse(e);
  }
}
