import { requireApi } from "@/lib/auth/server";
import { errorResponse } from "@/lib/claims/errors";
import { readRecording } from "@/lib/voice/service";

/** GET /api/claims/[id]/voice/recording — the stored original recording, for authorized playback only. */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/voice/recording">) {
  const guard = await requireApi("evidence:read", req);
  if (guard.response) return guard.response;
  try {
    const { bytes, mime, sha256 } = await readRecording(guard.user, (await params).id);
    const headers = new Headers({
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-cache",
      ETag: `"${sha256}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    });
    return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers });
  } catch (e) {
    return errorResponse(e);
  }
}
