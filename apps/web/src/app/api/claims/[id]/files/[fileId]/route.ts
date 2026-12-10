import { requireApi, sameOrigin } from "@/lib/auth/server";
import { errorResponse, ok } from "@/lib/claims/errors";
import { disposition } from "@/lib/files/http";
import { readFileContent, removeFile } from "@/lib/files/service";

/**
 * GET /api/claims/[id]/files/[fileId] — authorized file content. Images and text may display inline;
 * PDFs and `?download=1` are always attachments. A sandboxing CSP and nosniff stop active content even
 * if a file is opened directly. Storage keys and paths are never exposed.
 */
export async function GET(req: Request, { params }: RouteContext<"/api/claims/[id]/files/[fileId]">) {
  const guard = await requireApi("evidence:read", req);
  if (guard.response) return guard.response;
  try {
    const { id, fileId } = await params;
    const { file, bytes } = await readFileContent(guard.user, id, fileId);
    const etag = `"${file.sha256?.trim()}"`;
    const headers = new Headers({
      "Cache-Control": "private, no-cache",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    });
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    const download = new URL(req.url).searchParams.get("download") === "1" || file.type === "PDF";
    headers.set("Content-Type", file.contentType === "text/plain" ? "text/plain; charset=utf-8" : file.contentType);
    headers.set("Content-Length", String(bytes.byteLength));
    headers.set("Content-Disposition", disposition(download ? "attachment" : "inline", file.fileName));
    return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers });
  } catch (e) {
    return errorResponse(e);
  }
}

/** DELETE — withdraws a file from the dossier while the claim's lifecycle allows changes. */
export async function DELETE(req: Request, { params }: RouteContext<"/api/claims/[id]/files/[fileId]">) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("claims:update", req);
  if (guard.response) return guard.response;
  try {
    const { id, fileId } = await params;
    return ok(await removeFile(guard.user, id, fileId));
  } catch (e) {
    return errorResponse(e);
  }
}
