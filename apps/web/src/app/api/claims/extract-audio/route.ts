import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { readAudio } from "@/lib/voice/http";
import { extractDeclaration } from "@/lib/voice/engine";
import { recordDeclaration } from "@/lib/voice/service";

/**
 * POST /api/claims/extract-audio — multipart `audio` (+ optional `language`). Forwards the recording
 * to the private AI engine (POST {AI_ENGINE_URL}/claims/extract-audio), validates its answer and
 * records it as a pending voice declaration. Nothing is saved as a claim: the analyst reviews the
 * extracted fields in the claim form and confirms them through POST /api/claims.
 */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:create", req);
  if (guard.response) return guard.response;
  try {
    const { audio, language } = await readAudio(req, true);
    const result = await extractDeclaration(audio, language);
    return ok(await recordDeclaration(guard.user, audio, result));
  } catch (e) {
    return errorResponse(e);
  }
}
