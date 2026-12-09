import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { AiError } from "./errors.ts";
import { claimSchema, validateFiles } from "./validation.ts";

export function accessError(req: Request) {
  const secret = process.env.CLAIMS_ACCESS_PASSWORD;
  if (!secret) return Response.json({ status: "unavailable" }, { status: 503 });
  const expected =
    "Basic " + Buffer.from("developer:" + secret).toString("base64");
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (
    !timingSafeEqual(
      digest(expected),
      digest(req.headers.get("authorization") ?? ""),
    )
  )
    return new Response(null, {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="VeriClaim development"' },
    });
  // Next.js can normalize a loopback listener to localhost in req.url.
  // Match the browser origin against the original HTTP authority and scheme.
  const target = new URL(req.url);
  const origin = target.protocol + "//" + (req.headers.get("host") ?? target.host);
  if (
    req.method === "POST" &&
    req.headers.has("origin") &&
    req.headers.get("origin") !== origin
  )
    return new Response(null, { status: 403 });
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
      ? { status: "unavailable" }
      : {
          status: "error",
          claim_id,
          error: { code: known.code, message: known.message, ...known.details },
        },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
