import { requireApi, sameOrigin } from "@/lib/auth/server";
import { createClaim, listClaims } from "@/lib/claims/service";
import { errorResponse, ok, readJson } from "@/lib/claims/errors";

/** GET /api/claims — authorized, filtered, sorted and paginated claim list. */
export async function GET(req: Request) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  try {
    return ok(await listClaims(guard.user, new URL(req.url).searchParams));
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * POST /api/claims — saves a claim (application record only, JSON body in the API_README claim
 * shape without claim_id). AI analysis is a separate step: POST /api/claims/[id]/analyses.
 * 201 on creation; 200 with `replayed: true` when the same Idempotency-Key is submitted again.
 */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:create", req);
  if (guard.response) return guard.response;
  try {
    const result = await createClaim(guard.user, await readJson(req), req.headers.get("Idempotency-Key"));
    return ok(result, result.replayed ? 200 : 201);
  } catch (e) {
    return errorResponse(e);
  }
}
