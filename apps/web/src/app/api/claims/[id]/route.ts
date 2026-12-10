import { requireApi, sameOrigin } from "@/lib/auth/server";
import { getClaim, updateClaim } from "@/lib/claims/service";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";

/** GET /api/claims/[id] — claim facts, latest analysis, runs, reviews and allowed actions. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]">) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  try {
    return ok(await getClaim(guard.user, (await params).id));
  } catch (e) {
    return errorResponse(e);
  }
}

/** PATCH /api/claims/[id] — edit claim facts while the claim is editable. Requires `version`. */
export async function PATCH(req: Request, { params }: RouteContext<"/api/claims/[id]">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:update", req);
  if (guard.response) return guard.response;
  try {
    return ok(await updateClaim(guard.user, (await params).id, await readJson(req)));
  } catch (e) {
    return errorResponse(e);
  }
}
