import "server-only";
import { getPrisma } from "@/lib/prisma";
import { can } from "@/lib/auth/permissions";
import type { Actor } from "@/lib/auth/access";
import { provenanceOf } from "@/lib/claims/runs";
import { forbidden } from "@/lib/claims/errors";
import { jobSchema } from "@/lib/ai/validation";
import { agreementReport, type ReviewRecord, type SemanticTotals } from "./agreement";

// Transport to FastAPI alone cannot establish the provenance of a reviewed result.
const reviewProvenance = (mode: string | null) => mode === "live" ? "unconfirmed" : provenanceOf(mode);

/**
 * Human-vs-AI agreement over every persisted review task, grouped by the provenance of the reviewed
 * analysis run. Semantic support totals come from the current assertion assessment per assertion.
 */
export async function humanAgreement(actor: Actor) {
  if (!can(actor.role, "evaluation:read")) throw forbidden();
  const db = getPrisma();
  const tasks = await db.reviewTask.findMany({
    select: { id: true, type: true, status: true, aiDecision: true, humanDecision: true, revision: true, analysisRunId: true, analysisRun: { select: { engineMode: true } }, claim: { select: { reference: true } } },
  });
  const records: ReviewRecord[] = tasks.map((t) => ({
    taskId: t.id,
    claim: t.claim.reference,
    runId: t.analysisRunId,
    type: t.type,
    status: t.status,
    aiDecision: t.aiDecision,
    humanDecision: t.humanDecision,
    provenance: reviewProvenance(t.analysisRun.engineMode),
    revision: t.revision,
  }));
  const assessments = await db.assertionReview.findMany({ orderBy: { createdAt: "desc" }, select: { analysisRunId: true, assertionIndex: true, statementSha256: true, verdict: true } });
  // Every reviewed run counts, so assertions of reviewed runs without any assessment appear as unreviewed.
  const runIds = [...new Set([...assessments.map((a) => a.analysisRunId), ...tasks.map((t) => t.analysisRunId)])];
  const runs = await db.analysisRun.findMany({ where: { id: { in: runIds } }, select: { id: true, engineMode: true, jobSnapshot: true } });
  const semantic: Record<string, SemanticTotals> = {};
  for (const run of runs) {
    const parsed = jobSchema.safeParse(run.jobSnapshot);
    const total = parsed.success ? (parsed.data.result?.assertions.length ?? 0) : 0;
    const seen = new Map<number, string>();
    for (const a of assessments) if (a.analysisRunId === run.id && a.assertionIndex < total && !seen.has(a.assertionIndex)) seen.set(a.assertionIndex, a.verdict);
    const p = reviewProvenance(run.engineMode);
    const s = (semantic[p] ??= { total: 0, reviewed: 0, supported: 0, unsupported: 0, insufficient: 0, unreviewed: 0 });
    const v = [...seen.values()];
    s.total += total;
    s.reviewed += seen.size;
    s.unreviewed += total - seen.size;
    s.supported += v.filter((x) => x === "SUPPORTED").length;
    s.unsupported += v.filter((x) => x === "UNSUPPORTED").length;
    s.insufficient += v.filter((x) => x === "INSUFFICIENT_EVIDENCE").length;
  }
  return { groups: agreementReport(records, semantic), generatedAt: new Date().toISOString() };
}
