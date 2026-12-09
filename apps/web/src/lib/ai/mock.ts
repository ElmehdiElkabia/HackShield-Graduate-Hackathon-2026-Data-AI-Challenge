import "server-only";
import { AiError } from "./errors.ts";
import { mockFixture } from "./fixtures.ts";
import type { AiClient, ClaimInput, Job } from "./types.ts";
import {
  ackSchema,
  claimSchema,
  names,
  parseJob,
  validateFiles,
} from "./validation.ts";
export class MockAiClient implements AiClient {
  private jobs = new Map<string, { created: number; result: Job["result"] }>();
  private clock: () => number;
  private fail: boolean;
  constructor(clock = Date.now, fail = false) {
    this.clock = clock;
    this.fail = fail;
  }
  async healthCheck() {
    return { status: "healthy" as const, service: "web-mock" };
  }
  async submitClaim(claim: ClaimInput, files: readonly File[]) {
    claimSchema.parse(claim);
    validateFiles(files);
    const id = crypto.randomUUID(),
      created = this.clock();
    this.jobs.set(id, { created, result: mockFixture(claim, files) });
    return ackSchema.parse({
      job_id: id,
      claim_id: claim.claim_id,
      status: "queued",
      status_url: "/claims/jobs/" + id,
      created_at: new Date(created).toISOString(),
    });
  }
  async getJob(id: string) {
    const item = this.jobs.get(id);
    if (!item?.result)
      throw new AiError("job_not_found", "Unknown mock job.", false, 404);
    const elapsed = this.clock() - item.created;
    const status =
      elapsed < 100
        ? "queued"
        : elapsed < 1000
          ? "running"
          : this.fail
            ? "failed"
            : "done";
    const active = status === "running",
      terminal = status === "done" || status === "failed";
    const date = new Date(item.created).toISOString();
    return parseJob(
      {
        job_id: id,
        claim_id: item.result.claim_id,
        status,
        created_at: date,
        started_at: status === "queued" ? null : date,
        finished_at: terminal
          ? new Date(item.created + 1000).toISOString()
          : null,
        progress: {
          percent: status === "done" ? 100 : status === "queued" ? 0 : 45,
          current_step: active ? "image_agent" : null,
          steps: names.map((name, i) => ({
            name,
            status:
              status === "done"
                ? "done"
                : status === "queued"
                  ? "pending"
                  : i < 3
                    ? "done"
                    : i > 3
                      ? "pending"
                      : active
                        ? "running"
                        : "failed",
          })),
        },
        result: status === "done" ? item.result : null,
        error:
          status === "failed"
            ? { code: "internal_error", message: "Synthetic engine failure." }
            : null,
      },
      id,
    );
  }
}
