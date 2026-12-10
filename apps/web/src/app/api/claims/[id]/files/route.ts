import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { readUploads } from "@/lib/files/http";
import { listFiles, uploadFiles } from "@/lib/files/service";

/** GET /api/claims/[id]/files — stored evidence and declared attachments of an accessible claim. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/files">) {
  const guard = await requireApi("evidence:read", req);
  if (guard.response) return guard.response;
  try {
    return ok(await listFiles(guard.user, (await params).id));
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * POST /api/claims/[id]/files — multipart, repeated `files` parts. Verifies content and stores the
 * files privately. 201 when new files were stored; 200 when every file was already stored (retry).
 */
export async function POST(req: Request, { params }: RouteContext<"/api/claims/[id]/files">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:update", req);
  if (guard.response) return guard.response;
  try {
    const result = await uploadFiles(guard.user, (await params).id, await readUploads(req));
    return ok(result, result.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
