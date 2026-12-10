import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { readAudio } from "@/lib/voice/http";
import { getDeclaration, storeRecording } from "@/lib/voice/service";

/** GET /api/claims/[id]/voice — the claim's voice declaration (transcript and extraction), or null. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/voice">) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  try {
    return ok({ declaration: await getDeclaration(guard.user, (await params).id) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST — keeps the transcribed recording privately with the claim (multipart `audio`, same bytes only). */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/voice">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:update", req);
  if (guard.response) return guard.response;
  try {
    const { audio } = await readAudio(req, false);
    const result = await storeRecording(guard.user, (await params).id, audio.bytes);
    return ok(result, result.replayed ? 200 : 201);
  } catch (e) {
    return errorResponse(e);
  }
}
