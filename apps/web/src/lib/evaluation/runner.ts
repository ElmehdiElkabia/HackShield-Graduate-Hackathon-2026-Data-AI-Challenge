import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import claims from "../../../../../data/synthetic-dataset/claims.json";
import expected from "../../../../../data/synthetic-dataset/expected-results.json";
import { getPrisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import type { BenchmarkStatus, EngineProvenance } from "@/generated/prisma/client";
import { can } from "@/lib/auth/permissions";
import type { Actor } from "@/lib/auth/access";
import { configuredMode, pollingConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { retrieve, submit } from "@/lib/ai/persistence";
import { jobSchema } from "@/lib/ai/validation";
import type { AiClient, ClaimResult, Job } from "@/lib/ai/types";
import { createClaim } from "@/lib/claims/service";
import { ClaimError, forbidden } from "@/lib/claims/errors";
import { bundledSampleFile, uploadFiles, type Incoming } from "@/lib/files/service";
import { semanticMetrics } from "@/lib/analysis/semantic";
import { contractClauses, datasetProblems, datasetSha, importSchema, labelSchema, caseSchema, officialDataset, DATASET_LIMITS, type DatasetCase, type Label } from "./dataset";
import { scoreCase, decisionSummary, type CaseScore } from "./compare";
import { formatBenchmark } from "./report";
import { provenanceFor } from "./provenance";
import { computeMetrics, type BenchmarkMetrics, type CaseInput } from "./metrics";

const db = () => getPrisma();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** Runner limits. Concurrency is bounded so a local engine is never flooded. */
export const RUNNER = {
  concurrency: Math.min(4, Math.max(1, Number(process.env.EVAL_CONCURRENCY) || 2)),
  caseTimeoutMs: Math.min(300_000, Math.max(5_000, Number(process.env.EVAL_CASE_TIMEOUT_MS) || 60_000)),
  /** A queued or running benchmark without progress for this long is marked interrupted. */
  staleMs: 10 * 60_000,
};

export const CONTRACT_CLAUSES = contractClauses(
  readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), "..", "..", "data", "synthetic-dataset", "contracts", "auto-policy-synthetic.md"), "utf8"),
);

function appVersion() {
  if (process.env.VERICLAIM_APP_VERSION) return process.env.VERICLAIM_APP_VERSION;
  try {
    const git = path.join(/* turbopackIgnore: true */ process.cwd(), "..", "..", ".git");
    const head = readFileSync(path.join(git, "HEAD"), "utf8").trim();
    const sha = head.startsWith("ref: ") ? readFileSync(path.join(git, head.slice(5)), "utf8").trim() : head;
    return /^[0-9a-f]{40}$/.test(sha) ? "git-" + sha.slice(0, 12) : null;
  } catch {
    return null;
  }
}

export function limitationsFor(provenance: EngineProvenance, split: string, cases: number) {
  const out: string[] = [];
  if (provenance === "MOCK")
    out.push(
      "Mock engine: each result is a fixed fixture chosen from the claim's policy. The run validates the application workflow, schema validation, persistence and scoring; it does not measure AI accuracy or inference latency.",
    );
  if (provenance === "UNKNOWN")
    out.push(
      "Engine provenance is unconfirmed: AI_ENGINE_MODE=live does not prove that real inference produced these results. Confirmed live provenance awaits the mechanism agreed with the AI team.",
    );
  if (split === "OFFICIAL_DEVELOPMENT")
    out.push("Official development labels are public and were used while building the system, so these cases do not show generalization. Final metrics need a held-out split.");
  if (cases < 30) out.push(`Only ${cases} case${cases === 1 ? "" : "s"}: every rate has a wide uncertainty and one case moves it by ${Math.round(100 / Math.max(cases, 1))} points.`);
  out.push("Fraud metrics compare routing with synthetic expected routes; no verified fraud labels are available.");
  out.push("Semantic support comes only from human assertion assessments; unreviewed assertions are not counted as correct.");
  return out;
}

/* ------------------------------------------------------------------ datasets */

type DatasetRecord = Prisma.EvaluationDatasetGetPayload<object>;

/** Registers the bundled official dataset (idempotent; a changed file becomes a new version). */
export async function ensureOfficialDataset() {
  const d = officialDataset(claims, expected);
  const sha = datasetSha(d);
  return db().evaluationDataset.upsert({
    where: { key_version: { key: d.key, version: d.version } },
    update: {},
    create: { key: d.key, version: d.version, name: d.name, split: d.split, origin: "bundled", description: d.description, contentSha256: sha, caseCount: d.cases.length, cases: json(d.cases), labels: json(d.labels) },
  });
}

const casesOf = (d: DatasetRecord) => z.array(caseSchema).parse(d.cases);
const labelsOf = (d: DatasetRecord) => z.array(labelSchema).parse(d.labels);

export async function listDatasets(actor: Actor) {
  if (!can(actor.role, "evaluation:read")) throw forbidden();
  await ensureOfficialDataset();
  const rows = await db().evaluationDataset.findMany({ orderBy: [{ split: "asc" }, { createdAt: "asc" }], include: { importedBy: { select: { name: true } } } });
  return rows.map((d) => ({
    id: d.id,
    key: d.key,
    version: d.version,
    name: d.name,
    split: d.split,
    origin: d.origin,
    description: d.description,
    sha256: d.contentSha256,
    caseCount: d.caseCount,
    caseIds: casesOf(d).map((c) => c.claim_id),
    importedBy: d.importedBy?.name ?? null,
    createdAt: d.createdAt.toISOString(),
  }));
}

/** Imports an authorized synthetic dataset with its labels. Size, case count and references are bounded. */
export async function importDataset(actor: Actor, raw: string) {
  if (!can(actor.role, "evaluation:run")) throw forbidden();
  if (raw.length > DATASET_LIMITS.maxBytes) throw new ClaimError(413, "dataset_too_large", `Datasets are limited to ${DATASET_LIMITS.maxBytes / 1024} KB.`);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new ClaimError(422, "invalid_input", "The dataset is not valid JSON.");
  }
  const d = importSchema.parse(parsedJson);
  const policies = (await db().policy.findMany({ where: { source: "CATALOG" }, select: { id: true } })).map((p) => p.id);
  const problems = datasetProblems(d, { clauses: CONTRACT_CLAUSES, policies });
  if (problems.length) throw new ClaimError(422, "invalid_dataset", problems.slice(0, 10).join(" "));
  if (await db().evaluationDataset.findUnique({ where: { key_version: { key: d.key, version: d.version } } }))
    throw new ClaimError(409, "dataset_exists", "This dataset version already exists. Datasets are immutable: import it under a new version.");
  const created = await db().$transaction(async (tx) => {
    const row = await tx.evaluationDataset.create({
      data: { key: d.key, version: d.version, name: d.name, split: d.split, origin: "imported", description: d.description, contentSha256: datasetSha(d), caseCount: d.cases.length, cases: json(d.cases), labels: json(d.labels), importedById: actor.id },
    });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "dataset.imported", metadata: { dataset_id: row.id, key: d.key, version: d.version, split: d.split, cases: d.cases.length, outcome: "success" } } });
    return row;
  });
  return { id: created.id };
}

/* ------------------------------------------------------------- case execution */

class UnavailableClient implements AiClient {
  async healthCheck(): Promise<never> {
    throw new AiError("unavailable", "Simulated AI service outage (evaluation laboratory).", true, 503);
  }
  async submitClaim(): Promise<never> {
    throw new AiError("unavailable", "Simulated AI service outage (evaluation laboratory).", true, 503);
  }
  async getJob(): Promise<never> {
    throw new AiError("unavailable", "Simulated AI service outage (evaluation laboratory).", true, 503);
  }
}

export type CaseExecution = {
  claimId: string | null;
  claimReference: string | null;
  analysisRunId: string | null;
  status: "SUCCEEDED" | "FAILED";
  result: ClaimResult | null;
  job: Job | null;
  wallMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  claimStatusAfter: string | null;
  files: string[];
};

const safeMessage = (e: unknown) =>
  e instanceof AiError || e instanceof ClaimError ? e.message.slice(0, 300) : e instanceof z.ZodError ? "Invalid input." : "Unexpected error while running the case.";
const codeOf = (e: unknown) => (e instanceof AiError || e instanceof ClaimError ? e.code : e instanceof z.ZodError ? "invalid_input" : "internal_error");

/**
 * Analyses one dataset case through the normal application pipeline: an isolated evaluation-only
 * claim is created from the case input (never from its label), the bundled files are stored through
 * the standard validated upload path, and the analysis is submitted and polled like any other run.
 */
export async function analyseCase(
  actor: Actor,
  input: DatasetCase,
  o: { purpose: "EVALUATION" | "STRESS_TEST"; key: string; extraFiles?: Incoming[]; client?: AiClient },
): Promise<CaseExecution> {
  const out: CaseExecution = { claimId: null, claimReference: null, analysisRunId: null, status: "FAILED", result: null, job: null, wallMs: null, errorCode: null, errorMessage: null, claimStatusAfter: null, files: [] };
  try {
    const created = await createClaim(
      actor,
      {
        policy_id: input.policy_id,
        incident: input.incident,
        ...(input.estimated_amount_eur != null ? { estimated_amount_eur: input.estimated_amount_eur } : {}),
        ...(input.reported_by ? { reported_by: input.reported_by } : {}),
        intake: { method: "import", source_id: input.claim_id },
        attachment_references: [...input.attachments, ...(o.extraFiles ?? []).map((f) => f.name)],
      },
      o.key,
      { purpose: o.purpose },
    );
    out.claimReference = created.claim.id;
    out.claimId = (await db().claim.findUniqueOrThrow({ where: { reference: created.claim.id }, select: { id: true } })).id;
    const incoming: Incoming[] = [...(await Promise.all(input.attachments.map(async (name) => ({ name, bytes: await bundledSampleFile(name) })))), ...(o.extraFiles ?? [])];
    if (incoming.length && !created.replayed) await uploadFiles(actor, created.claim.id, incoming, "SAMPLE");
    out.files = incoming.map((f) => f.name);
    const started = performance.now();
    const ack = await submit(created.claim.id, o.key, actor, { client: o.client });
    const run = await db().analysisRun.findUnique({ where: { externalJobId: ack.job_id }, select: { id: true } });
    out.analysisRunId = run?.id ?? null;
    const { interval } = pollingConfig();
    let job: Job | null = null;
    while (performance.now() - started < RUNNER.caseTimeoutMs) {
      job = await retrieve(ack.job_id);
      if (job.status === "done" || job.status === "failed") break;
      await sleep(interval);
    }
    out.wallMs = Math.round(performance.now() - started);
    out.job = job;
    if (!job || (job.status !== "done" && job.status !== "failed")) {
      out.errorCode = "timeout";
      out.errorMessage = `No terminal job state within ${RUNNER.caseTimeoutMs} ms.`;
    } else if (job.status === "failed" || !job.result) {
      out.errorCode = job.error?.code ?? "engine_failed";
      out.errorMessage = job.error?.message?.slice(0, 300) ?? "The engine reported a failed job.";
    } else {
      out.status = "SUCCEEDED";
      out.result = job.result;
    }
  } catch (e) {
    out.errorCode = codeOf(e);
    out.errorMessage = safeMessage(e);
    if (!(e instanceof AiError || e instanceof ClaimError || e instanceof z.ZodError)) console.error(`[evaluation] case failed: ${e instanceof Error ? e.name : typeof e}`);
    if (!out.analysisRunId && out.claimId) {
      const run = await db().analysisRun.findFirst({ where: { claimId: out.claimId }, orderBy: { createdAt: "desc" }, select: { id: true } });
      out.analysisRunId = run?.id ?? null;
    }
  }
  if (out.claimId) out.claimStatusAfter = (await db().claim.findUnique({ where: { id: out.claimId }, select: { status: true } }))?.status ?? null;
  return out;
}

export { UnavailableClient };

/* ------------------------------------------------------------------ benchmarks */

const active = new Set<string>();

/** Marks queued or running benchmarks that stopped progressing (e.g. server restart) as interrupted. */
export async function recoverBenchmarks(startup = false) {
  const cutoff = new Date(Date.now() - RUNNER.staleMs);
  const where = {
    status: { in: ["QUEUED", "RUNNING"] },
    ...(startup ? {} : { OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null, createdAt: { lt: cutoff } }] }),
  } satisfies Prisma.BenchmarkRunWhereInput;
  const stale = await db().benchmarkRun.findMany({ where, select: { id: true } });
  for (const { id } of stale.filter(r => !active.has(r.id))) {
    const recovered = await db().$transaction(async tx => {
      const claimed = await tx.benchmarkRun.updateMany({
        where: { ...where, id },
        data: { status: "FAILED", finishedAt: new Date(), errorDetails: { code: "interrupted", message: "Execution was interrupted. Start a new benchmark to retry." } },
      });
      if (!claimed.count) return false;
      await tx.benchmarkCaseResult.updateMany({
        where: { benchmarkRunId: id, status: { in: ["PENDING", "RUNNING"] } },
        data: { status: "FAILED", finishedAt: new Date(), errorCode: "interrupted", errorMessage: "The benchmark stopped before this case finished." },
      });
      const rows = await tx.benchmarkCaseResult.findMany({ where: { benchmarkRunId: id } });
      const metrics = computeMetrics(rows.map(toCaseInput));
      await tx.benchmarkRun.update({
        where: { id },
        data: { metrics: json(metrics), status: metrics.counts.succeeded ? "PARTIAL" : "FAILED" },
      });
      await tx.auditLog.create({ data: { action: "benchmark.failed", metadata: { benchmark_run_id: id, reason: "interrupted", outcome: "failure" } } });
      return true;
    });
    if (recovered) console.info("[evaluation] marked benchmark interrupted", id);
  }
}

const startSchema = z.object({ dataset_id: z.string().regex(UUID), case_ids: z.array(z.string().min(1).max(100)).max(DATASET_LIMITS.maxCases).optional() }).strict();

/** Queues a benchmark and starts it in the background. Only one benchmark may be active at a time. */
export async function startBenchmark(actor: Actor, input: unknown) {
  if (!can(actor.role, "evaluation:run")) throw forbidden();
  const body = startSchema.parse(input);
  await recoverBenchmarks();
  const mode = configuredMode(process.env);
  if (mode === "unconfigured") throw new ClaimError(503, "engine_unconfigured", "Set AI_ENGINE_MODE to run a benchmark.");
  const dataset = await db().evaluationDataset.findUnique({ where: { id: body.dataset_id } });
  if (!dataset) throw new ClaimError(404, "dataset_not_found", "Dataset not found.");
  const cases = casesOf(dataset),
    labels = labelsOf(dataset);
  const selected = body.case_ids?.length ? [...new Set(body.case_ids)] : cases.map((c) => c.claim_id);
  const unknown = selected.filter((id) => !cases.some((c) => c.claim_id === id));
  if (unknown.length) throw new ClaimError(422, "invalid_input", `Unknown cases: ${unknown.join(", ")}.`, "case_ids");
  const provenance = provenanceFor(mode);
  try {
    const run = await db().$transaction(async (tx) => {
      const r = await tx.benchmarkRun.create({
        data: {
          datasetId: dataset.id,
          provenance,
          engineMode: mode,
          engineConfig: json({
            mode,
            concurrency: RUNNER.concurrency,
            case_timeout_ms: RUNNER.caseTimeoutMs,
            poll_interval_ms: pollingConfig().interval,
            mock_scenario: mode === "mock" ? (process.env.AI_ENGINE_MOCK_SCENARIO ?? "default") : undefined,
            engine_url_configured: mode === "live" ? !!process.env.AI_ENGINE_URL : undefined,
          }),
          appVersion: appVersion(),
          caseIds: selected,
          concurrency: RUNNER.concurrency,
          limitations: limitationsFor(provenance, dataset.split, selected.length),
          startedById: actor.id,
          cases: { create: selected.map((caseId) => ({ caseId, expected: json(labels.find((l) => l.claim_id === caseId)) })) },
        },
      });
      await tx.auditLog.create({
        data: { actorId: actor.id, action: "benchmark.started", metadata: { benchmark_run_id: r.id, dataset_id: dataset.id, dataset_version: dataset.version, cases: selected.length, provenance, outcome: "success" } },
      });
      return r;
    });
    active.add(run.id);
    void executeBenchmark(run.id, actor).finally(() => active.delete(run.id));
    return { id: run.id };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ClaimError(409, "benchmark_running", "A benchmark is already running. Wait for it to finish.");
    throw e;
  }
}

async function executeBenchmark(id: string, actor: Actor) {
  const t0 = performance.now();
  try {
    const run = await db().benchmarkRun.update({ where: { id }, data: { status: "RUNNING", startedAt: new Date(), heartbeatAt: new Date() }, include: { dataset: true } });
    const cases = casesOf(run.dataset);
    const queue = [...run.caseIds];
    const worker = async () => {
      for (let caseId = queue.shift(); caseId; caseId = queue.shift()) {
        const input = cases.find((c) => c.claim_id === caseId)!;
        await db().benchmarkCaseResult.update({ where: { benchmarkRunId_caseId: { benchmarkRunId: id, caseId } }, data: { status: "RUNNING", startedAt: new Date() } });
        const x = await analyseCase(actor, input, { purpose: "EVALUATION", key: `bench-${id.slice(0, 8)}-${caseId}`.replace(/[^\w-]/g, "_").slice(0, 120) });
        const label = labelSchema.parse((await db().benchmarkCaseResult.findUniqueOrThrow({ where: { benchmarkRunId_caseId: { benchmarkRunId: id, caseId } } })).expected);
        const score = x.result ? scoreCase(label, x.result, CONTRACT_CLAUSES) : null;
        await db().$transaction([
          db().benchmarkCaseResult.update({
            where: { benchmarkRunId_caseId: { benchmarkRunId: id, caseId } },
            data: {
              status: x.status,
              claimId: x.claimId,
              claimReference: x.claimReference,
              analysisRunId: x.analysisRunId,
              outcome: score ? json({ ...score, failedSteps: failedSteps(x.job) }) : json({ failedSteps: failedSteps(x.job) }),
              wallMs: x.wallMs,
              errorCode: x.errorCode,
              errorMessage: x.errorMessage,
              finishedAt: new Date(),
            },
          }),
          db().benchmarkRun.update({ where: { id }, data: { heartbeatAt: new Date() } }),
        ]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(run.concurrency, queue.length) }, worker));
    const rows = await db().benchmarkCaseResult.findMany({ where: { benchmarkRunId: id } });
    const metrics = computeMetrics(rows.map(toCaseInput));
    const producedBy = [...new Set(rows.flatMap((r) => ((r.outcome as { actual?: { produced_by?: string } } | null)?.actual?.produced_by ? [(r.outcome as { actual: { produced_by: string } }).actual.produced_by] : [])))];
    const status: BenchmarkStatus = metrics.counts.failed === 0 ? "COMPLETED" : metrics.counts.succeeded === 0 ? "FAILED" : "PARTIAL";
    await db().$transaction([
      db().benchmarkRun.update({
        where: { id },
        data: {
          status,
          metrics: json(metrics),
          engineConfig: json({ ...(run.engineConfig as object), produced_by: producedBy }),
          finishedAt: new Date(),
          durationMs: Math.round(performance.now() - t0),
          errorDetails: metrics.counts.failed ? json({ failed_cases: metrics.counts.failedCases }) : Prisma.DbNull,
        },
      }),
      db().auditLog.create({
        data: { actorId: actor.id, action: status === "FAILED" ? "benchmark.failed" : "benchmark.completed", metadata: { benchmark_run_id: id, status, succeeded: metrics.counts.succeeded, failed: metrics.counts.failed, outcome: status === "FAILED" ? "failure" : "success" } },
      }),
    ]);
  } catch (e) {
    console.error(`[evaluation] benchmark aborted: ${e instanceof Error ? e.name : typeof e}`);
    await db()
      .$transaction([
        db().benchmarkCaseResult.updateMany({ where: { benchmarkRunId: id, status: { in: ["PENDING", "RUNNING"] } }, data: { status: "FAILED", errorCode: "aborted", errorMessage: "The benchmark stopped before this case finished." } }),
        db().benchmarkRun.update({ where: { id }, data: { status: "FAILED", finishedAt: new Date(), durationMs: Math.round(performance.now() - t0), errorDetails: { code: "aborted", message: safeMessage(e) } } }),
        db().auditLog.create({ data: { actorId: actor.id, action: "benchmark.failed", metadata: { benchmark_run_id: id, reason: codeOf(e), outcome: "failure" } } }),
      ])
      .catch(() => console.error("[evaluation] could not record the benchmark failure"));
  }
}

const failedSteps = (job: Job | null) => job?.progress.steps.filter((s) => s.status === "failed").map((s) => s.name) ?? [];

type CaseRow = Prisma.BenchmarkCaseResultGetPayload<object>;
function toCaseInput(r: CaseRow): CaseInput {
  const outcome = r.outcome as (CaseScore & { failedSteps?: string[] }) | { failedSteps?: string[] } | null;
  return {
    caseId: r.caseId,
    label: labelSchema.parse(r.expected),
    status: r.status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED",
    score: outcome && "actual" in outcome ? outcome : null,
    wallMs: r.wallMs,
    errorCode: r.errorCode,
    failedSteps: outcome?.failedSteps ?? [],
  };
}

/** Human assertion assessments of the benchmark's analysis runs, aggregated (current assessment per assertion). */
async function semanticFor(runIds: string[]) {
  if (!runIds.length) return semanticMetrics(0, []);
  const [runs, assessments] = await Promise.all([
    db().analysisRun.findMany({ where: { id: { in: runIds } }, select: { id: true, jobSnapshot: true, externalJobId: true } }),
    db().assertionReview.findMany({ where: { analysisRunId: { in: runIds } }, orderBy: { createdAt: "desc" }, select: { analysisRunId: true, assertionIndex: true, verdict: true } }),
  ]);
  let total = 0;
  const current: { index: number; verdict: "SUPPORTED" | "UNSUPPORTED" | "INSUFFICIENT_EVIDENCE" }[] = [];
  for (const run of runs) {
    const parsed = jobSchema.safeParse(run.jobSnapshot);
    const n = parsed.success ? (parsed.data.result?.assertions.length ?? 0) : 0;
    const seen = new Set<number>();
    for (const a of assessments.filter((x) => x.analysisRunId === run.id)) if (!seen.has(a.assertionIndex) && a.assertionIndex < n && seen.add(a.assertionIndex)) current.push({ index: total + a.assertionIndex, verdict: a.verdict });
    total += n;
  }
  return semanticMetrics(total, current);
}

const runInclude = { dataset: { select: { id: true, key: true, version: true, name: true, split: true, contentSha256: true } }, startedBy: { select: { name: true } } } as const;
type RunRecord = Prisma.BenchmarkRunGetPayload<{ include: typeof runInclude }>;

function runSummary(r: RunRecord, progress?: { done: number; total: number }) {
  return {
    id: r.id,
    status: r.status,
    provenance: r.provenance,
    engineMode: r.engineMode,
    dataset: { id: r.dataset.id, key: r.dataset.key, version: r.dataset.version, name: r.dataset.name, split: r.dataset.split, sha256: r.dataset.contentSha256 },
    caseIds: r.caseIds,
    concurrency: r.concurrency,
    appVersion: r.appVersion,
    modelVersion: r.modelVersion,
    engineConfig: r.engineConfig,
    startedBy: r.startedBy.name,
    createdAt: r.createdAt.toISOString(),
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
    durationMs: r.durationMs,
    progress: progress ?? null,
    metrics: r.metrics as BenchmarkMetrics | null,
    errorDetails: r.errorDetails,
    limitations: r.limitations,
  };
}

export async function listBenchmarks(actor: Actor) {
  if (!can(actor.role, "evaluation:read")) throw forbidden();
  await recoverBenchmarks();
  const runs = await db().benchmarkRun.findMany({ include: runInclude, orderBy: { createdAt: "desc" }, take: 50 });
  const counts = await db().benchmarkCaseResult.groupBy({ by: ["benchmarkRunId", "status"], where: { benchmarkRunId: { in: runs.map((r) => r.id) } }, _count: { _all: true } });
  return runs.map((r) => {
    const mine = counts.filter((c) => c.benchmarkRunId === r.id);
    const total = mine.reduce((a, c) => a + c._count._all, 0);
    const done = mine.filter((c) => c.status === "SUCCEEDED" || c.status === "FAILED").reduce((a, c) => a + c._count._all, 0);
    return runSummary(r, { done, total });
  });
}

export async function getBenchmark(actor: Actor, id: string) {
  if (!can(actor.role, "evaluation:read")) throw forbidden();
  if (!UUID.test(id)) throw new ClaimError(404, "benchmark_not_found", "Benchmark run not found.");
  await recoverBenchmarks();
  const run = await db().benchmarkRun.findUnique({ where: { id }, include: runInclude });
  if (!run) throw new ClaimError(404, "benchmark_not_found", "Benchmark run not found.");
  const rows = await db().benchmarkCaseResult.findMany({ where: { benchmarkRunId: id }, orderBy: { caseId: "asc" } });
  const previous = await db().benchmarkRun.findFirst({
    where: { datasetId: run.datasetId, createdAt: { lt: run.createdAt }, status: { in: ["COMPLETED", "PARTIAL", "FAILED"] } },
    orderBy: { createdAt: "desc" },
    include: runInclude,
  });
  const semantic = await semanticFor(rows.flatMap((r) => (r.analysisRunId && r.status === "SUCCEEDED" ? [r.analysisRunId] : [])));
  const done = rows.filter((r) => r.status === "SUCCEEDED" || r.status === "FAILED").length;
  const summary = runSummary(run, { done, total: rows.length });
  // Render historical timings at their recorded precision without rewriting the original run.
  if (summary.metrics) summary.metrics.performance = computeMetrics(rows.map(toCaseInput)).performance;
  return {
    run: summary,
    cases: rows.map((r) => ({
      caseId: r.caseId,
      status: r.status,
      claimReference: r.claimReference,
      analysisRunId: r.analysisRunId,
      expected: labelSchema.parse(r.expected) as Label,
      outcome: r.outcome as (CaseScore & { failedSteps?: string[] }) | null,
      wallMs: r.wallMs,
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      startedAt: r.startedAt?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
    })),
    semantic,
    previous: previous ? runSummary(previous) : null,
  };
}

/* --------------------------------------------------------------------- exports */

export async function exportBenchmark(actor: Actor, id: string, format: "json" | "csv") {
  if (!can(actor.role, "evaluation:run")) throw forbidden();
  const b = await getBenchmark(actor, id);
  await db().auditLog.create({ data: { actorId: actor.id, action: "benchmark.exported", metadata: { benchmark_run_id: id, format, outcome: "success" } } });
  return formatBenchmark(b, format, new Date().toISOString());
}

/**
 * The RESULTS_EXPECTATIONS.md decision summary of one benchmark case, from its actual persisted result.
 * Carries the run's provenance so a mock output is never mistaken for a competition result.
 */
export async function exampleDecision(actor: Actor, id: string, caseId: string) {
  const b = await getBenchmark(actor, id);
  const c = b.cases.find((x) => x.caseId === caseId && x.status === "SUCCEEDED" && x.analysisRunId);
  if (!c) throw new ClaimError(404, "case_not_found", "No completed result for this case.");
  const run = await db().analysisRun.findUniqueOrThrow({ where: { id: c.analysisRunId! }, select: { jobSnapshot: true } });
  const job = jobSchema.parse(run.jobSnapshot);
  if (!job.result) throw new ClaimError(404, "case_not_found", "No completed result for this case.");
  return { ...decisionSummary(job.result as ClaimResult, c.caseId), provenance: b.run.provenance, benchmark_run_id: id, analysis_run_id: c.analysisRunId };
}
