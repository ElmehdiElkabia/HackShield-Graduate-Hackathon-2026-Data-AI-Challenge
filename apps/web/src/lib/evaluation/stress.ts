import "server-only";
import { provenanceFor } from "./provenance";
import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { can } from "@/lib/auth/permissions";
import type { Actor } from "@/lib/auth/access";
import { configuredMode } from "@/lib/ai/config";
import { ClaimError, forbidden } from "@/lib/claims/errors";
import { caseSchema } from "./dataset";
import { applyPerturbation, compareSides, PerturbationError, perturbationSchema, unreadablePdf, UNREADABLE_FILE, type Side } from "./perturb";
import { analyseCase, UnavailableClient, type CaseExecution } from "./runner";

const db = () => getPrisma();
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Frequency limits: one stress test at a time, and a bounded number per hour. */
export const STRESS_LIMITS = { perHour: 20, staleMs: 10 * 60_000 };
const running = new Set<string>();

export async function recoverStressTests(startup = false) {
  const recovered = await db().stressTestRun.updateMany({
    where: {
      status: { in: ["QUEUED", "RUNNING"] },
      ...(startup ? {} : { createdAt: { lt: new Date(Date.now() - STRESS_LIMITS.staleMs) } }),
      id: { notIn: [...running] },
    },
    data: { status: "FAILED", finishedAt: new Date(), errorDetails: { code: "interrupted" } },
  });
  if (recovered.count) console.info("[evaluation] marked stress tests interrupted", recovered.count);
}

const startSchema = z.object({ dataset_id: z.string().regex(UUID), case_id: z.string().min(1).max(100), perturbation: perturbationSchema }).strict();

/**
 * Starts a stress test: a baseline copy and a perturbed copy of a dataset case are analysed as two
 * separate evaluation-only claims (purpose STRESS_TEST) through the normal pipeline. The dataset,
 * the original dossier and every workspace claim are left untouched.
 */
export async function startStressTest(actor: Actor, input: unknown) {
  if (!can(actor.role, "evaluation:run")) throw forbidden();
  const body = startSchema.parse(input);
  const mode = configuredMode(process.env);
  if (mode === "unconfigured") throw new ClaimError(503, "engine_unconfigured", "Set AI_ENGINE_MODE to run a stress test.");
  const dataset = await db().evaluationDataset.findUnique({ where: { id: body.dataset_id } });
  if (!dataset) throw new ClaimError(404, "dataset_not_found", "Dataset not found.");
  const base = z.array(caseSchema).parse(dataset.cases).find((c) => c.claim_id === body.case_id);
  if (!base) throw new ClaimError(404, "case_not_found", "Case not found in this dataset.");
  let perturbed;
  try {
    perturbed = applyPerturbation(base, body.perturbation);
  } catch (e) {
    if (e instanceof PerturbationError) throw new ClaimError(422, "invalid_perturbation", e.message);
    throw e;
  }
  await recoverStressTests();
  const provenance = provenanceFor(mode);
  const run = await db().$transaction(async (tx) => {
    // Serialize the active-slot and hourly-limit checks with creation.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(13014)`;
    if (await tx.stressTestRun.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } })) {
      throw new ClaimError(409, "stress_test_running", "A stress test is already running.");
    }
    if ((await tx.stressTestRun.count({ where: { startedById: actor.id, createdAt: { gte: new Date(Date.now() - 3_600_000) } } })) >= STRESS_LIMITS.perHour) {
      throw new ClaimError(429, "rate_limited", `At most ${STRESS_LIMITS.perHour} stress tests per hour.`);
    }
    const r = await tx.stressTestRun.create({
      data: {
        datasetId: dataset.id,
        baseCaseId: base.claim_id,
        perturbation: body.perturbation.kind,
        parameters: json(body.perturbation),
        modifiedFields: perturbed.modifiedFields,
        changedAttachments: json({ removed: perturbed.removed, added: perturbed.added }),
        expectedBehavior: perturbed.expectedBehavior,
        provenance,
        engineMode: mode,
        startedById: actor.id,
      },
    });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "stress_test.started", metadata: { stress_test_id: r.id, base_case: base.claim_id, perturbation: body.perturbation.kind, provenance, outcome: "success" } } });
    return r;
  });
  running.add(run.id);
  void (async () => {
    const key = (side: string) => `stress-${run.id.slice(0, 8)}-${side}`;
    try {
      await db().stressTestRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
      const baseline = await analyseCase(actor, base, { purpose: "STRESS_TEST", key: key("baseline") });
      await db().stressTestRun.update({
        where: { id: run.id },
        data: { baselineClaimId: baseline.claimId, baselineAnalysisRunId: baseline.analysisRunId },
      });
      const modified = await analyseCase(actor, perturbed.input, {
        purpose: "STRESS_TEST",
        key: key("perturbed"),
        extraFiles: perturbed.added.includes(UNREADABLE_FILE) ? [{ name: UNREADABLE_FILE, bytes: unreadablePdf() }] : [],
        client: perturbed.simulateUnavailable ? new UnavailableClient() : undefined,
      });
      const side = (x: CaseExecution, input = base): Side => ({ input, files: x.files, status: x.status, result: x.result, errorCode: x.errorCode, wallMs: x.wallMs });
      const rows = compareSides(side(baseline), side(modified, perturbed.input));
      const sideMeta = (x: CaseExecution) => ({ claim: x.claimReference, analysis_run_id: x.analysisRunId, status: x.status, error_code: x.errorCode, error_message: x.errorMessage, claim_status_after: x.claimStatusAfter, produced_by: x.result?.produced_by ?? null });
      // The test completes when both analyses were attempted; a failed perturbed analysis is an observed outcome.
      const status = baseline.claimId && modified.claimId ? "COMPLETED" : "FAILED";
      await db().$transaction([
        db().stressTestRun.update({
          where: { id: run.id },
          data: {
            status,
            baselineClaimId: baseline.claimId,
            baselineAnalysisRunId: baseline.analysisRunId,
            perturbedClaimId: modified.claimId,
            perturbedAnalysisRunId: modified.analysisRunId,
            comparison: json({ rows, baseline: sideMeta(baseline), perturbed: sideMeta(modified) }),
            finishedAt: new Date(),
          },
        }),
        db().auditLog.create({
          data: { actorId: actor.id, action: "stress_test.completed", metadata: { stress_test_id: run.id, status, perturbed_status: modified.status, changed_fields: rows.filter((r) => r.changed).length, outcome: status === "COMPLETED" ? "success" : "failure" } },
        }),
      ]);
    } catch (e) {
      console.error(`[evaluation] stress test aborted: ${e instanceof Error ? e.name : typeof e}`);
      await db()
        .stressTestRun.update({ where: { id: run.id }, data: { status: "FAILED", finishedAt: new Date(), errorDetails: { code: "aborted" } } })
        .catch(() => undefined);
    } finally {
      running.delete(run.id);
    }
  })();
  return { id: run.id };
}

export async function listStressTests(actor: Actor) {
  if (!can(actor.role, "evaluation:read")) throw forbidden();
  await recoverStressTests();
  const rows = await db().stressTestRun.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { startedBy: { select: { name: true } }, } });
  return rows.map((r) => ({
    id: r.id,
    datasetId: r.datasetId,
    baseCaseId: r.baseCaseId,
    perturbation: r.perturbation,
    parameters: r.parameters,
    modifiedFields: r.modifiedFields,
    changedAttachments: r.changedAttachments as { removed: string[]; added: string[] },
    expectedBehavior: r.expectedBehavior,
    status: r.status,
    provenance: r.provenance,
    engineMode: r.engineMode,
    comparison: r.comparison as {
      rows: { field: string; baseline: string | null; perturbed: string | null; changed: boolean }[];
      baseline: Record<string, string | null>;
      perturbed: Record<string, string | null>;
    } | null,
    errorDetails: r.errorDetails,
    startedBy: r.startedBy.name,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  }));
}
