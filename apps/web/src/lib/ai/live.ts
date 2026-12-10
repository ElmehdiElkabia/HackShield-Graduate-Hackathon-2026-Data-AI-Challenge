import "server-only";
import type { AiClient, ClaimInput } from "./types.ts";
import { liveConfig } from "./config.ts";
import {
  ackSchema,
  apiError,
  claimSchema,
  healthSchema,
  parseJob,
  validateFiles,
} from "./validation.ts";
import { AiError } from "./errors.ts";
const NOT_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);
function neverConnected(e: unknown) {
  const cause = (e as { cause?: { code?: unknown; errors?: { code?: unknown }[] } })?.cause;
  const codes = [cause?.code, ...(cause?.errors ?? []).map((x) => x?.code)].filter((c) => typeof c === "string");
  return e instanceof TypeError && codes.length > 0 && codes.every((c) => NOT_CONNECTED.has(c));
}

export class FastApiClient implements AiClient {
  constructor(readonlyConfig = liveConfig(), fetcher = fetch) {
    this.config = readonlyConfig;
    this.fetcher = fetcher;
  }
  private readonly config: ReturnType<typeof liveConfig>;
  private readonly fetcher: typeof fetch;
  private async request(path: string, body?: FormData) {
    const signal = AbortSignal.timeout(
      body ? this.config.submit : this.config.status,
    );
    let res: Response;
    let data: unknown;
    try {
      res = await this.fetcher(new URL(path, this.config.url), {
        method: body ? "POST" : "GET",
        body,
        signal,
        redirect: "error",
        cache: "no-store",
        headers: this.config.token
          ? { Authorization: "Bearer " + this.config.token }
          : {},
      });
      data = await res.json();
    } catch (e) {
      if (e instanceof SyntaxError)
        throw new AiError(
          "invalid_response",
          "Malformed engine JSON.",
          false,
          502,
        );
      // No connection was ever made (unknown host, refused, unreachable network): the request
      // provably never reached the engine. Anything later (timeouts, resets) stays uncertain.
      if (neverConnected(e))
        throw new AiError("engine_unreachable", "Agents service unreachable.", true, 503);
      throw new AiError(
        "unavailable",
        "Agents service unavailable.",
        false,
        503,
      );
    }
    if (!res.ok) {
      const detail = apiError.safeParse((data as { error?: unknown })?.error);
      // The engine's own 503 means its queue is full and no job was created: a definite answer,
      // unlike a timeout or a proxy error, after which the outcome stays unknown.
      if (res.status === 503 && detail.success) throw new AiError("engine_busy", detail.data.message, true, 503);
      throw new AiError(
        detail.success ? detail.data.code : "unavailable",
        detail.success ? detail.data.message : "Agents service unavailable.",
        false,
        res.status,
        detail.success ? { field: detail.data.field, file_id: detail.data.file_id } : undefined,
      );
    }
    if (res.status !== (body ? 202 : 200))
      throw new AiError(
        "invalid_response",
        "Unexpected agents HTTP status.",
        false,
        502,
      );
    return data;
  }
  async healthCheck() {
    return healthSchema.parse(await this.request("/health"));
  }
  async submitClaim(claim: ClaimInput, files: readonly File[]) {
    const body = new FormData();
    body.append("claim", JSON.stringify(claimSchema.parse(claim)));
    validateFiles(files);
    for (const file of files) body.append("files", file, file.name);
    const ack = ackSchema.safeParse(await this.request("/claims", body));
    if (!ack.success || ack.data.claim_id !== claim.claim_id)
      throw new AiError(
        "invalid_response",
        "Invalid acknowledgement.",
        false,
        502,
      );
    return ack.data;
  }
  async getJob(id: string) {
    if (!id || id === "." || id === "..")
      throw new AiError("job_not_found", "Unknown job.", false, 404);
    return parseJob(
      await this.request("/claims/jobs/" + encodeURIComponent(id)),
      id,
    );
  }
}
