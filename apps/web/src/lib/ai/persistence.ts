import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPrisma } from "../prisma";
import { AiError } from "./errors.ts";
import { getAiClient } from "./index.ts";
import { ackSchema, parseJob } from "./validation.ts";
import type { ClaimInput, Job } from "./types.ts";
import type { Prisma } from "../../generated/prisma/client";
import { z } from "zod";
import { canAnalyseClaim, queueAfterRoute, type Actor } from "../auth/access.ts";

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
const manifestSchema = z.array(
  z.object({
    file_id: z.string(),
    filename: z.string(),
    size_bytes: z.number(),
    claim_file_id: z.string(),
  }),
);
export async function submit(
  claim: ClaimInput,
  files: File[],
  attempt: string,
  actor: Actor,
) {
  const db = getPrisma(),
    client = getAiClient(),
    mode = process.env.AI_ENGINE_MODE!;
  const hashes = await Promise.all(
    files.map(async (f) =>
      createHash("sha256")
        .update(new Uint8Array(await f.arrayBuffer()))
        .digest("hex"),
    ),
  );
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        mode,
        actor.id,
        attempt,
        claim,
        files.map((f, i) => [f.name, f.type, hashes[i]]),
      ]),
    )
    .digest("hex");
  const runId = randomUUID();
  const run = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${claim.claim_id}, 0))`;
    const existing = await tx.claim.findUnique({ where: { reference: claim.claim_id } });
    // A claim reference the user cannot access is reported as missing, never appended to.
    if (existing && !canAnalyseClaim(actor, existing))
      throw new AiError("claim_not_found", "Claim not found.", false, 404);
    const record = existing ?? await tx.claim.create({
      data: {
        createdById: actor.id,
        reference: claim.claim_id,
        policyReference: claim.policy_id,
        declaredAt: new Date(),
        incidentDate: new Date(claim.incident.date),
        description: claim.incident.description ?? claim.incident.type,
        estimatedAmountEur: claim.estimated_amount_eur,
      },
    });
    const reserved = await tx.analysisRun.upsert({
      where: { submissionKey: key },
      update: {},
      create: {
        id: runId,
        claimId: record.id,
        submissionKey: key,
        engineMode: mode,
        originalClaim: json(claim),
      },
    });
    if (reserved.id !== runId) return reserved;
    const manifest = [];
    for (const [i, file] of files.entries()) {
      const fileId = "f" + (i + 1);
      const stored = await tx.claimFile.create({
        data: {
          claimId: record.id,
          type: /\.(pdf|txt)$/i.test(file.name) ? "PDF" : "IMAGE",
          fileName: file.name,
          storageKey: runId + "/" + fileId,
          contentType: file.type,
        },
      });
      manifest.push({
        file_id: fileId,
        claim_file_id: stored.id,
        filename: file.name,
        size_bytes: file.size,
      });
    }
    await tx.auditLog.create({
      data: {
        claimId: record.id,
        actorId: actor.id,
        action: "analysis.submitting",
        metadata: { run_id: runId },
      },
    });
    return tx.analysisRun.update({
      where: { id: runId },
      data: { fileManifest: manifest },
    });
  });
  if (run.id !== runId) {
    if (run.acknowledgement) return ackSchema.parse(run.acknowledgement);
    throw new AiError(
      "submission_pending",
      "Previous submission requires reconciliation.",
      false,
      409,
    );
  }
  try {
    const ack = await client.submitClaim(claim, files);
    await db.analysisRun.update({
      where: { id: runId },
      data: { externalJobId: ack.job_id, acknowledgement: json(ack) },
    });
    return ack;
  } catch (error) {
    const rejected = error instanceof AiError && error.status === 422;
    await db.$transaction([
      db.analysisRun.update({
        where: { id: runId },
        data: {
          errorCode: rejected ? "invalid_input" : "submission_unknown",
          ...(rejected
            ? { submissionKey: null, status: "FAILED", finishedAt: new Date() }
            : {}),
        },
      }),
      db.auditLog.create({
        data: {
          claimId: run.claimId,
          actorId: actor.id,
          action: rejected
            ? "analysis.rejected"
            : "analysis.submission_unknown",
          metadata: { run_id: runId },
        },
      }),
    ]);
    throw error;
  }
}

export async function retrieve(id: string): Promise<Job> {
  const db = getPrisma();
  const run = await db.analysisRun.findUnique({
    where: { externalJobId: id },
    include: { claim: { select: { reference: true } } },
  });
  if (!run) throw new AiError("job_not_found", "Unknown job.", false, 404);
  if (
    run.jobSnapshot &&
    (run.status === "SUCCEEDED" || run.status === "FAILED")
  )
    return parseJob(run.jobSnapshot, id);
  if (run.engineMode !== process.env.AI_ENGINE_MODE)
    throw new AiError("unavailable", "Job engine mode differs.", false, 503);
  const job = await getAiClient().getJob(id);
  if (job.claim_id !== run.claim.reference)
    throw new AiError("invalid_response", "Claim mismatch.", false, 502);
  if (job.result) {
    const manifest = manifestSchema.parse(run.fileManifest);
    if (
      job.result.inputs.length !== manifest.length ||
      job.result.inputs.some(
        (f, i) =>
          f.filename !== manifest[i].filename ||
          f.size_bytes !== manifest[i].size_bytes,
      )
    )
      throw new AiError(
        "invalid_response",
        "Result file mapping differs from submission.",
        false,
        502,
      );
  }
  return db.$transaction(async (tx) => {
    // Serialize competing polls before comparing progress or recording a terminal event.
    await tx.$queryRaw`SELECT id FROM "AnalysisRun" WHERE id=${run.id}::uuid FOR UPDATE`;
    const current = await tx.analysisRun.findUniqueOrThrow({
      where: { id: run.id },
    });
    if (current.jobSnapshot) {
      const prior = parseJob(current.jobSnapshot, id);
      if (
        prior.status === "done" ||
        prior.status === "failed" ||
        (!job.finished_at &&
          (prior.progress.percent > job.progress.percent ||
            (prior.status === "running" && job.status === "queued")))
      )
        return prior;
    }
    await tx.analysisRun.update({
      where: { id: run.id },
      data: {
        jobSnapshot: json(job),
        status: (
          {
            done: "SUCCEEDED",
            failed: "FAILED",
            running: "RUNNING",
            queued: "QUEUED",
          } as const
        )[job.status],
        startedAt: job.started_at,
        finishedAt: job.finished_at,
        errorCode: job.error?.code,
        evidenceStore: job.result ? json(job.result.evidence_store) : undefined,
      },
    });
    if (job.status === "done" && job.result)
      // Route the claim into the matching review queue; this drives who may access it.
      await tx.claim.update({
        where: { id: run.claimId },
        data: { queue: queueAfterRoute(job.result.route) },
      });
    if (job.status === "done" || job.status === "failed") {
      await tx.auditLog.create({
        data: {
          claimId: run.claimId,
          action: "analysis." + job.status,
          metadata: { run_id: run.id, job_id: id },
        },
      });
    }
    return job;
  });
}
