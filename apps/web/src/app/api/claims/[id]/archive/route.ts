import { requireApi, sameOrigin } from "@/lib/auth/server";
import { archiveClaim } from "@/lib/claims/service";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";

/** POST /api/claims/[id]/archive — { version, reason }. Nothing is deleted. */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/archive">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:archive", req);
  if (guard.response) return guard.response;
  try {
    return ok(await archiveClaim(guard.user, (await params).id, await readJson(req)));
  } catch (e) {
    return errorResponse(e);
  }
}
