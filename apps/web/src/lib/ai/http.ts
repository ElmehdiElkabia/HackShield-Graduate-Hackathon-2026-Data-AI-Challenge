import "server-only";
import { AiError } from "./errors.ts";
import { claimSchema, validateFiles } from "./validation.ts";

/** Multipart body with repeated `files` fields only (the claim itself is read from the database). */
export async function readFiles(req: Request) {
  const invalid = () =>
    new AiError("invalid_input", "Invalid multipart files.", false, 422);
  const limit = 61 * 1024 * 1024;
  if (!req.body || Number(req.headers.get("content-length")) > limit)
    throw invalid();
  let bytes = 0;
  const limited = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > limit) throw invalid();
        controller.enqueue(chunk);
      },
    }),
  );
  let files: FormDataEntryValue[];
  try {
    const form = await new Response(limited, {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
    if ([...form.keys()].some((k) => k !== "files")) throw invalid();
    files = form.getAll("files");
  } catch {
    throw invalid();
  }
  if (!files.every((f): f is File => f instanceof File)) throw invalid();
  validateFiles(files);
  return files;
}

export async function readSubmission(req: Request) {
  const invalid = () =>
    new AiError(
      "invalid_input",
      "Invalid multipart claim or files.",
      false,
      422,
    );
  const limit = 61 * 1024 * 1024;
  if (!req.body || Number(req.headers.get("content-length")) > limit)
    throw invalid();
  let bytes = 0;
  const limited = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > limit) throw invalid();
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    const form = await new Response(limited, {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
    const raw = form.get("claim"),
      files = form.getAll("files");
    if (
      typeof raw !== "string" ||
      form.getAll("claim").length !== 1 ||
      !files.every((f) => f instanceof File)
    )
      throw invalid();
    const claim = claimSchema.parse(JSON.parse(raw));
    validateFiles(files);
    return { claim, files };
  } catch {
    throw invalid();
  }
}

export function routeError(error: unknown, claim_id?: string) {
  const known =
    error instanceof AiError
      ? error
      : new AiError(
          "internal_error",
          "Application request failed.",
          false,
          500,
        );
  const status = known.status ?? 502;
  return Response.json(
    status === 503
      ? // A full engine queue is worth telling apart from an outage; other details stay hidden.
        known.code === "engine_busy"
        ? { status: "unavailable", error: { code: known.code, message: "The AI engine is busy with other claims. Try again in a few minutes." } }
        : known.code === "engine_unreachable"
          ? { status: "unavailable", error: { code: known.code, message: "The AI engine is not running. Nothing was sent; try again once it is started." } }
          : { status: "unavailable" }
      : {
          status: "error",
          claim_id,
          error: { code: known.code, message: known.message, ...known.details },
        },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
