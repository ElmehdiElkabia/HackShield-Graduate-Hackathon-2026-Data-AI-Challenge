import "server-only";
import { ClaimError } from "@/lib/claims/errors";
import { MAX_FILES } from "@/lib/claim-files";
import type { Incoming } from "./service";

/** 6 files of 10 MB plus multipart overhead. Larger bodies are cut off while streaming, before buffering. */
export const MAX_REQUEST_BYTES = 61 * 1024 * 1024;

/** Reads a multipart body containing only repeated `files` parts. */
export async function readUploads(req: Request): Promise<Incoming[]> {
  const invalid = (message = "Send the files as multipart form data in repeated `files` fields.") => new ClaimError(422, "invalid_input", message, "files");
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) throw new ClaimError(415, "unsupported_media_type", "Send multipart form data.");
  const declared = Number(req.headers.get("content-length"));
  if (!req.body || declared > MAX_REQUEST_BYTES) throw new ClaimError(413, "payload_too_large", "The upload exceeds the 60 MB dossier limit.", "files");
  let seen = 0;
  const limited = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > MAX_REQUEST_BYTES) throw new ClaimError(413, "payload_too_large", "The upload exceeds the 60 MB dossier limit.", "files");
        controller.enqueue(chunk);
      },
    }),
  );
  let form: FormData;
  try {
    form = await new Response(limited, { headers: { "content-type": req.headers.get("content-type")! } }).formData();
  } catch (e) {
    if (e instanceof ClaimError) throw e;
    if (seen > MAX_REQUEST_BYTES) throw new ClaimError(413, "payload_too_large", "The upload exceeds the 60 MB dossier limit.", "files");
    throw invalid();
  }
  if ([...form.keys()].some((k) => k !== "files")) throw invalid();
  const parts = form.getAll("files");
  if (!parts.every((p): p is File => p instanceof File)) throw invalid();
  if (parts.length > MAX_FILES) throw new ClaimError(422, "too_many_files", `A dossier holds at most ${MAX_FILES} files.`, "files");
  return Promise.all(parts.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
}

/** Content-Disposition with an ASCII fallback and an RFC 5987 UTF-8 name; no header injection. */
export function disposition(type: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
