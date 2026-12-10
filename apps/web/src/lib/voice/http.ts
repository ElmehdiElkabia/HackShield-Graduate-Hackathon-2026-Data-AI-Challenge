import "server-only";
import { ClaimError } from "@/lib/claims/errors";
import { AUDIO_FORMATS_LABEL, MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, detectAudio, languageHint } from "./contract";
import type { Audio } from "./engine";

const MAX_REQUEST_BYTES = MAX_AUDIO_BYTES + 64 * 1024;
const tooLarge = () => new ClaimError(413, "payload_too_large", "The recording exceeds the 10 MiB limit.", "audio");

/**
 * Reads a multipart body with one `audio` file and, where allowed, an optional `language` hint.
 * The body is cut off while streaming once it exceeds the limit; the format is checked from the bytes.
 */
export async function readAudio(req: Request, allowLanguage: boolean): Promise<{ audio: Audio; language?: "fr" | "en" | "ar" }> {
  const invalid = (message = "Send the recording as multipart form data in an `audio` field.") => new ClaimError(422, "invalid_input", message, "audio");
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) throw new ClaimError(415, "unsupported_media_type", "Send multipart form data.");
  if (!req.body || Number(req.headers.get("content-length")) > MAX_REQUEST_BYTES) throw tooLarge();
  let seen = 0;
  const limited = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > MAX_REQUEST_BYTES) throw tooLarge();
        controller.enqueue(chunk);
      },
    }),
  );
  let form: FormData;
  try {
    form = await new Response(limited, { headers: { "content-type": req.headers.get("content-type")! } }).formData();
  } catch (e) {
    if (e instanceof ClaimError) throw e;
    if (seen > MAX_REQUEST_BYTES) throw tooLarge();
    throw invalid();
  }
  const allowed = allowLanguage ? ["audio", "language"] : ["audio"];
  if ([...form.keys()].some((k) => !allowed.includes(k))) throw invalid();
  const parts = form.getAll("audio");
  if (parts.length !== 1 || !(parts[0] instanceof File)) throw invalid();
  const file = parts[0];
  if (file.size > MAX_AUDIO_BYTES) throw tooLarge();
  if (file.size < MIN_AUDIO_BYTES) throw new ClaimError(422, "audio_too_short", "The recording is empty or too short.", "audio");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectAudio(bytes);
  if (!mime) throw new ClaimError(415, "unsupported_audio", `Use a ${AUDIO_FORMATS_LABEL} recording.`, "audio");
  const hint = form.get("language");
  if (hint !== null && typeof hint !== "string") throw invalid();
  if (!hint || hint === "auto") return { audio: { bytes, mime } };
  const language = languageHint.safeParse(hint);
  if (!language.success) throw new ClaimError(422, "invalid_input", "Unsupported language hint.", "language");
  return { audio: { bytes, mime }, language: language.data };
}
