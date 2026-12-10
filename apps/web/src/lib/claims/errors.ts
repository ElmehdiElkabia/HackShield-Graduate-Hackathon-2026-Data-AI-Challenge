import "server-only";
import { ZodError } from "zod";

/** Expected claim failures with a stable code. Anything else becomes a generic 500. */
export class ClaimError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.name = "ClaimError";
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const notFound = () => new ClaimError(404, "claim_not_found", "Claim not found.");
export const forbidden = () => new ClaimError(403, "forbidden", "You are not authorized to perform this action.");

/**
 * Prisma codes for "PostgreSQL cannot be reached or refused the connection" (P1001 unreachable,
 * P1002 timeout, P1008 operation timeout, P1017 connection closed, P2024 pool timeout). Only these
 * are reported as an outage; any other unexpected error stays a generic internal error, so a code
 * defect is never disguised as a database outage.
 */
const unavailableCodes = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);
export function isDatabaseUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "PrismaClientInitializationError") return true;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && unavailableCodes.has(code);
}

const headers = { "Cache-Control": "private, no-store" };

/** Same error shape as the AI routes: { status: "error", error: { code, message, field? } }. */
export function errorResponse(error: unknown): Response {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    return Response.json(
      { status: "error", error: { code: "invalid_input", message: issue?.message ?? "Invalid input.", field: issue?.path.join(".") || undefined } },
      { status: 422, headers },
    );
  }
  if (error instanceof ClaimError)
    return Response.json({ status: "error", error: { code: error.code, message: error.message, field: error.field } }, { status: error.status, headers });
  // Never echo database or stack details (or credentials from a connection string); log only the class.
  if (isDatabaseUnavailable(error)) {
    console.error("[claims] database unavailable");
    return Response.json(
      { status: "error", error: { code: "database_unavailable", message: "The claims database is unavailable. Try again shortly." } },
      { status: 503, headers: { ...headers, "Retry-After": "5" } },
    );
  }
  console.error(`[claims] unexpected ${error instanceof Error ? error.name : typeof error}`);
  return Response.json({ status: "error", error: { code: "internal_error", message: "The request could not be completed." } }, { status: 500, headers });
}

/** JSON body parser that maps malformed JSON to a 422 instead of a 500. */
export async function readJson(req: Request): Promise<unknown> {
  if (!(req.headers.get("content-type") ?? "").includes("application/json"))
    throw new ClaimError(415, "unsupported_media_type", "Send application/json.");
  try {
    return await req.json();
  } catch {
    throw new ClaimError(422, "invalid_input", "The request body is not valid JSON.");
  }
}

export const ok = (body: unknown, status = 200) => Response.json(body, { status, headers });
