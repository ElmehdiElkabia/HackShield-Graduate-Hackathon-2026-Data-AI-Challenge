import "server-only";
import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import type { Policy, IntakeMethod } from "@/generated/prisma/client";
import type { PolicyInfo } from "./types";
import { Prisma } from "@/generated/prisma/client";
import type { Row } from "@/features/workspace/model";
import { parseJob } from "@/lib/ai/validation";
import { can } from "@/lib/auth/permissions";
import { canAccessClaim, claimWhere, type Actor } from "@/lib/auth/access";
import { safeMetadata } from "@/lib/auth/audit";
import { ClaimError, forbidden, notFound } from "./errors";
import { attachSampleFiles } from "@/lib/files/service";
import { linkDeclaration } from "@/lib/voice/service";
import { archiveClaimSchema, createClaimSchema, listQuerySchema, updateClaimSchema, type CreateClaim } from "./schema";
import { businessClaims, dashboardCounts, listFilters, listOrderBy, listWhere, pageWindow, scopeCounts, type Group } from "./query";
import { canStartAnalysis, isArchivable, isEditable } from "./state";
import type { AnalysisRunSummary, ClaimDetail, ClaimList, ClaimSummary, DashboardStats, HistoryEntry } from "./types";

/**
 * Claim management service. Every function takes the authenticated actor resolved from the server
 * session; ownership, role and status are never read from the request. Authorization runs before
 * any read or count, and inaccessible claims are reported as missing (404) to avoid enumeration.
 */

type Tx = Prisma.TransactionClient;
const db = () => getPrisma();
const where = (w: Record<string, unknown>) => w as Prisma.ClaimWhereInput;

const summarySelect = {
  id: true,
  reference: true,
  purpose: true,
  sourceReference: true,
  intakeMethod: true,
  attachmentReferences: true,
  policyReference: true,
  incidentDate: true,
  incidentType: true,
  description: true,
  estimatedAmountEur: true,
  eligibleAmountEur: true,
  status: true,
  coverageDecision: true,
  reviewRoute: true,
  fraudRisk: true,
  decisionStatus: true,
  queue: true,
  reportedBy: true,
  createdById: true,
  assigneeId: true,
  createdAt: true,
  updatedAt: true,
  archivedAt: true,
  createdBy: { select: { name: true } },
  assignee: { select: { name: true } },
  analysisRuns: { orderBy: { createdAt: "desc" }, take: 1, select: { externalJobId: true } },
} satisfies Prisma.ClaimSelect;
type SummaryRecord = Prisma.ClaimGetPayload<{ select: typeof summarySelect }>;

const lower = <T extends string>(v: string | null) => (v ? (v.toLowerCase() as T) : null);
const money = (d: Prisma.Decimal | null) => (d ? d.toFixed(2) : null);

function policyInfo(p: Policy): PolicyInfo {
  return {
    policy_id: p.id, source: p.source, product: p.product, coverage: p.coverage,
    effective_from: p.effectiveFrom?.toISOString().slice(0, 10) ?? null,
    effective_to: p.effectiveTo?.toISOString().slice(0, 10) ?? null,
    deductible_eur: money(p.deductibleEur),
  };
}

export async function listPolicies(actor: Actor) {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const policies = await db().policy.findMany({ where: { source: { in: ["CATALOG", "SAMPLE_DECLARATION"] } }, orderBy: { id: "asc" } });
  return policies.map(policyInfo);
}

async function requirePolicy(tx: Tx, id: string, allowStandalone: boolean) {
  const p = await tx.policy.findUnique({ where: { id }, select: { source: true } });
  if (p?.source !== "CATALOG" && !(allowStandalone && p?.source === "SAMPLE_DECLARATION"))
    throw new ClaimError(422, "unknown_policy", "Select an available insurance policy.", "policy_id");
}

function originOf(d: CreateClaim) {
  const method: IntakeMethod = d.intake?.method === "sample" ? "SAMPLE" : d.intake?.method === "import" ? "IMPORT" : d.intake?.method === "voice" ? "VOICE" : "MANUAL";
  const source = !d.intake ? null : "source_id" in d.intake ? d.intake.source_id ?? null : "declaration_id" in d.intake ? d.intake.declaration_id : null;
  return { intakeMethod: method, sourceReference: source, attachmentReferences: d.attachment_references ?? [] };
}

export function toSummary(c: SummaryRecord): ClaimSummary {
  return {
    id: c.reference,
    purpose: c.purpose.toLowerCase() as ClaimSummary["purpose"],
    policyId: c.policyReference,
    incident: { date: c.incidentDate.toISOString().slice(0, 10), type: c.incidentType, description: c.description || null },
    estimatedAmountEur: money(c.estimatedAmountEur),
    eligibleAmountEur: money(c.eligibleAmountEur),
    status: c.status.toLowerCase() as ClaimSummary["status"],
    decision: lower(c.coverageDecision),
    route: lower(c.reviewRoute),
    risk: lower(c.fraudRisk),
    reviewDecision: c.decisionStatus.toLowerCase() as ClaimSummary["reviewDecision"],
    queue: lower(c.queue),
    reportedBy: c.reportedBy,
    createdBy: c.createdBy?.name ?? null,
    assignee: c.assignee?.name ?? null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    archived: !!c.archivedAt,
    jobId: c.analysisRuns[0]?.externalJobId ?? null,
  };
}

const runSelect = {
  id: true,
  status: true,
  externalJobId: true,
  engineMode: true,
  errorCode: true,
  latencyMs: true,
  createdAt: true,
  finishedAt: true,
  jobSnapshot: true,
  fileManifest: true,
  reviews: { orderBy: { createdAt: "desc" }, take: 1, select: { decision: true, createdAt: true, reviewer: { select: { name: true } } } },
  reviewTasks: { select: { type: true, status: true, humanDecision: true } },
} satisfies Prisma.AnalysisRunSelect;
type RunRecord = Prisma.AnalysisRunGetPayload<{ select: typeof runSelect }>;

/** Seeded official scenarios are marked so the UI never presents them as live inference. */
export const SYNTHETIC_ENGINE = "synthetic-fixture";

/** Workspace row (claim facts + latest persisted analysis) consumed by the analysis/evidence/review views. */
export function toRow(c: SummaryRecord, runs: RunRecord[]): Row {
  const run = runs[0];
  let job: ReturnType<typeof parseJob> | null = null,
    invalid = false;
  // A stored result that no longer matches the contract stays visible as invalid; it never breaks the list.
  if (run?.externalJobId && run.jobSnapshot)
    try {
      job = parseJob(run.jobSnapshot, run.externalJobId);
    } catch {
      invalid = true;
    }
  return {
    claim: {
      claim_id: c.reference,
      policy_id: c.policyReference,
      incident: { date: c.incidentDate.toISOString().slice(0, 10), type: c.incidentType, description: c.description || undefined },
      // Display only; amounts are never computed from this float.
      estimated_amount_eur: c.estimatedAmountEur ? Number(c.estimatedAmountEur.toFixed(2)) : undefined,
      reported_by: c.reportedBy ?? undefined,
    },
    result: job?.result ?? null,
    status: run ? (invalid ? "failed" : (job?.status ?? run.status.toLowerCase())) : c.status.toLowerCase(),
    updated: (run?.finishedAt ?? run?.createdAt ?? c.updatedAt).toISOString(),
    jobId: run?.externalJobId,
    progress: job?.progress,
    failure: invalid ? "The stored analysis result does not match the agreed contract and is not shown as a decision." : (job?.error?.message ?? run?.errorCode),
    synthetic: run?.engineMode === SYNTHETIC_ENGINE,
    review: run?.reviews[0]
      ? { decision: run.reviews[0].decision, date: run.reviews[0].createdAt.toISOString(), reviewer: run.reviews[0].reviewer.name }
      : undefined,
    history: runs.map((a) => ({ status: a.status, date: a.createdAt.toISOString() })),
    fileUrls: manifestUrls(c.reference, run?.fileManifest),
    runId: run?.id,
    engineMode: run?.engineMode ?? null,
    queue: c.queue,
    reviewTasks: run?.reviewTasks ?? [],
  };
}

/** f1…fN of a run point at ClaimFile records; expose them as authorized URLs keyed by file name. */
function manifestUrls(reference: string, manifest: unknown) {
  if (!Array.isArray(manifest)) return undefined;
  const urls: Record<string, string> = {};
  for (const m of manifest)
    if (m && typeof m.filename === "string" && typeof m.claim_file_id === "string" && /^[0-9a-f-]{36}$/.test(m.claim_file_id))
      urls[m.filename] = `/api/claims/${encodeURIComponent(reference)}/files/${m.claim_file_id}`;
  return urls;
}

/** Rows for a set of accessible claims with their latest run, in two queries (no N+1). */
export async function loadRows(actor: Actor, filter: Record<string, unknown>, take: number): Promise<Row[]> {
  const claims = await db().claim.findMany({
    where: where({ AND: [claimWhere(actor), businessClaims, { archivedAt: null }, filter] }),
    select: summarySelect,
    orderBy: { updatedAt: "desc" },
    take,
  });
  if (!claims.length) return [];
  const runs = await db().analysisRun.findMany({
    where: { claimId: { in: claims.map((c) => c.id) } },
    select: { ...runSelect, claimId: true },
    orderBy: { createdAt: "desc" },
  });
  return claims.map((c) => toRow(c, runs.filter((r) => r.claimId === c.id)));
}

async function nextReference(tx: Tx, now = new Date()) {
  const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('claim_reference_seq') AS n`;
  return `CLM-${now.getUTCFullYear()}-${String(n).padStart(6, "0")}`;
}

const sameFacts = (c: SummaryRecord, d: CreateClaim) =>
  (c.intakeMethod ?? "MANUAL") === originOf(d).intakeMethod &&
  c.sourceReference === originOf(d).sourceReference &&
  JSON.stringify(c.attachmentReferences) === JSON.stringify(d.attachment_references ?? []) &&
  c.policyReference === d.policy_id &&
  c.incidentDate.toISOString().slice(0, 10) === d.incident.date &&
  c.incidentType === d.incident.type &&
  (c.description || "") === (d.incident.description ?? "") &&
  money(c.estimatedAmountEur) === (d.estimated_amount_eur ?? null) &&
  c.reportedBy === (d.reported_by ?? null);

/**
 * Creates a claim owned by the actor. An Idempotency-Key makes repeated submissions return the
 * first claim instead of creating duplicates; reusing a key with different facts is a 409.
 */
export async function createClaim(actor: Actor, input: unknown, idempotencyKey?: string | null, opts: { purpose?: "WORKSPACE" | "EVALUATION" | "STRESS_TEST" } = {}) {
  if (!can(actor.role, "claims:create")) throw forbidden();
  const data = createClaimSchema.parse(input);
  if (idempotencyKey != null && !/^[\w-]{8,128}$/.test(idempotencyKey))
    throw new ClaimError(422, "invalid_input", "Idempotency-Key must be 8 to 128 letters, digits, dashes or underscores.", "Idempotency-Key");
  const creationKey = idempotencyKey ? createHash("sha256").update(actor.id + ":" + idempotencyKey).digest("hex") : null;

  const replay = async () => {
    const existing = creationKey ? await db().claim.findUnique({ where: { creationKey }, select: summarySelect }) : null;
    if (!existing) return null;
    if (!sameFacts(existing, data)) throw new ClaimError(409, "idempotency_conflict", "This submission key was already used for a different claim.");
    return { claim: toSummary(existing), replayed: true };
  };
  const earlier = await replay();
  if (earlier) return earlier;

  try {
    const created = await db().$transaction(async (tx) => {
      const origin = originOf(data);
      await requirePolicy(tx, data.policy_id, origin.intakeMethod === "IMPORT");
      const claim = await tx.claim.create({
        data: {
          ...origin,
          reference: await nextReference(tx),
          purpose: opts.purpose ?? "WORKSPACE",
          policyReference: data.policy_id,
          declaredAt: new Date(),
          incidentDate: new Date(data.incident.date),
          incidentType: data.incident.type,
          description: data.incident.description ?? "",
          estimatedAmountEur: data.estimated_amount_eur,
          reportedBy: data.reported_by,
          createdById: actor.id,
          creationKey,
        },
        select: summarySelect,
      });
      // The transcript stays the engine's own record; the claim fields are what the analyst confirmed.
      if (data.intake?.method === "voice") await linkDeclaration(tx, actor, data.intake.declaration_id, claim.id);
      await tx.auditLog.create({
        data: {
          claimId: claim.id,
          actorId: actor.id,
          action: "claim.created",
          metadata: safeMetadata({ reference: claim.reference, policy_id: data.policy_id, incident_type: data.incident.type, outcome: "success" }),
        },
      });
      if (origin.intakeMethod !== "MANUAL") {
        await tx.auditLog.create({ data: {
          claimId: claim.id, actorId: actor.id, action: origin.intakeMethod === "VOICE" ? "voice.confirmed" : "dossier.imported",
          metadata: safeMetadata({ method: origin.intakeMethod, source_reference: origin.sourceReference,
            declared_attachments: origin.attachmentReferences.length }),
        } });
      }
      return claim;
    });
    // Official sample dossiers: copy their declared files from the bundled samples into private storage.
    // A failure leaves the claim saved with its evidence visibly missing, never half-stored.
    let sampleFiles: { attached: number; error?: string } | undefined;
    if (data.intake?.method === "sample") {
      try {
        sampleFiles = { attached: (await attachSampleFiles(actor, created.reference, data.intake.source_id, data.attachment_references ?? [])).files.length };
      } catch (e) {
        sampleFiles = { attached: 0, error: e instanceof ClaimError ? e.message : "The sample files could not be stored." };
      }
    }
    return { claim: toSummary(created), replayed: false, sampleFiles };
  } catch (e) {
    // A concurrent duplicate with the same key lost the race: return the winner.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const winner = await replay();
      if (winner) return winner;
    }
    throw e;
  }
}

export async function listClaims(actor: Actor, params: URLSearchParams): Promise<ClaimList> {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const q = listQuerySchema.parse(Object.fromEntries(params));
  const [total, groups] = await Promise.all([
    db().claim.count({ where: where(listWhere(actor, q)) }),
    db().claim.groupBy({ by: ["status", "coverageDecision", "reviewRoute", "queue"], where: where({ AND: listFilters(actor, q) }), _count: { _all: true } }),
  ]);
  const page = pageWindow(q, total);
  const items = await db().claim.findMany({
    where: where(listWhere(actor, q)),
    select: summarySelect,
    orderBy: listOrderBy(q) as Prisma.ClaimOrderByWithRelationInput[],
    skip: page.skip,
    take: page.take,
  });
  return {
    items: items.map(toSummary),
    page: page.page,
    pageSize: page.pageSize,
    total,
    totalPages: page.totalPages,
    counts: scopeCounts(groups.map((g) => ({ ...g, count: g._count._all }))),
  };
}

/** Accessible claim by public ID with access-policy fields, or 404. */
async function findClaim(actor: Actor, reference: string) {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const claim = await db().claim.findUnique({ where: { reference }, select: { ...summarySelect, version: true } });
  if (!claim || !canAccessClaim(actor, claim)) throw notFound();
  return claim;
}

export async function getClaim(actor: Actor, reference: string): Promise<ClaimDetail> {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const c = await db().claim.findFirst({
    where: { AND: [{ reference }, claimWhere(actor)] },
    select: {
      ...summarySelect,
      version: true,
      policy: true,
      incidentLocation: true,
      declaredAt: true,
      archivedBy: { select: { name: true } },
      analysisRuns: { orderBy: { createdAt: "desc" }, select: runSelect },
      reviews: { orderBy: { createdAt: "desc" }, take: 50, select: { id: true, decision: true, rationale: true, createdAt: true, reviewer: { select: { name: true } } } },
    },
  });
  if (!c) throw notFound();
  const runs: AnalysisRunSummary[] = c.analysisRuns.map((r) => ({
    id: r.id,
    status: r.status.toLowerCase() as AnalysisRunSummary["status"],
    jobId: r.externalJobId,
    engineMode: r.engineMode,
    synthetic: r.engineMode === SYNTHETIC_ENGINE,
    errorCode: r.errorCode,
    latencyMs: r.latencyMs,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  }));
  return {
    policy: policyInfo(c.policy),
    claim: {
      ...toSummary(c),
      intakeMethod: c.intakeMethod, sourceReference: c.sourceReference, attachmentReferences: c.attachmentReferences,
      version: c.version,
      location: c.incidentLocation,
      declaredAt: c.declaredAt.toISOString(),
      archivedAt: c.archivedAt?.toISOString() ?? null,
      archivedBy: c.archivedBy?.name ?? null,
    },
    row: toRow(c, c.analysisRuns),
    runs,
    reviews: c.reviews.map((r) => ({ id: r.id, decision: r.decision, rationale: r.rationale, reviewer: r.reviewer.name, date: r.createdAt.toISOString() })),
    allowed: {
      edit: can(actor.role, "claims:update") && isEditable(c),
      archive: can(actor.role, "claims:archive") && isArchivable(c),
      analyse: can(actor.role, "claims:create") && canStartAnalysis(c),
    },
  };
}

/** Edits claim facts while the state allows it. AI outcomes, status and ownership are not editable. */
export async function updateClaim(actor: Actor, reference: string, input: unknown) {
  if (!can(actor.role, "claims:update")) throw forbidden();
  const data = updateClaimSchema.parse(input);
  const current = await findClaim(actor, reference);
  if (!isEditable(current))
    throw new ClaimError(409, "invalid_state", current.archivedAt ? "Archived claims cannot be edited." : "This claim can no longer be edited: an analysis has used its details.");
  if (current.version !== data.version) throw new ClaimError(409, "version_conflict", "The claim changed since you opened it. Reload and try again.");

  const next = {
    policyReference: data.policy_id,
    incidentDate: data.incident?.date ? new Date(data.incident.date) : undefined,
    incidentType: data.incident?.type,
    description: data.incident?.description === undefined ? undefined : (data.incident.description ?? ""),
    estimatedAmountEur: data.estimated_amount_eur,
    reportedBy: data.reported_by,
  };
  const before: Record<keyof typeof next, string | null> = {
    policyReference: current.policyReference,
    incidentDate: current.incidentDate.toISOString().slice(0, 10),
    incidentType: current.incidentType,
    description: current.description,
    estimatedAmountEur: money(current.estimatedAmountEur),
    reportedBy: current.reportedBy,
  };
  const after = (k: keyof typeof next) => {
    const v = next[k];
    return v instanceof Date ? v.toISOString().slice(0, 10) : (v ?? null);
  };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== undefined && after(k) !== before[k]);
  if (!changed.length) return { claim: toSummary(current), version: current.version, changed };

  const metadata: Record<string, unknown> = { fields: changed.join(","), outcome: "success" };
  // Old and new values for short fields; the free-text description is only flagged as changed.
  for (const k of changed) if (k !== "description") Object.assign(metadata, { ["from_" + k]: before[k], ["to_" + k]: after(k) });

  const updated = await db().$transaction(async (tx) => {
    if (data.policy_id && data.policy_id !== current.policyReference) await requirePolicy(tx, data.policy_id, false);
    const res = await tx.claim.updateMany({
      where: { id: current.id, version: data.version, archivedAt: null, status: { in: ["RECEIVED", "FAILED"] } },
      data: { ...Object.fromEntries(changed.map((k) => [k, next[k]])), version: { increment: 1 } },
    });
    if (res.count !== 1) throw new ClaimError(409, "version_conflict", "The claim changed since you opened it. Reload and try again.");
    await tx.auditLog.create({ data: { claimId: current.id, actorId: actor.id, action: "claim.updated", metadata: safeMetadata(metadata) } });
    return tx.claim.findUniqueOrThrow({ where: { id: current.id }, select: { ...summarySelect, version: true } });
  });
  return { claim: toSummary(updated), version: updated.version, changed };
}

/** Archives instead of deleting: runs, reviews, files and audit history stay intact. */
export async function archiveClaim(actor: Actor, reference: string, input: unknown) {
  if (!can(actor.role, "claims:archive")) throw forbidden();
  const data = archiveClaimSchema.parse(input);
  const current = await findClaim(actor, reference);
  if (!isArchivable(current))
    throw new ClaimError(409, "invalid_state", current.archivedAt ? "This claim is already archived." : "Wait for the running analysis to finish before archiving.");
  if (current.version !== data.version) throw new ClaimError(409, "version_conflict", "The claim changed since you opened it. Reload and try again.");
  const updated = await db().$transaction(async (tx) => {
    const res = await tx.claim.updateMany({
      where: { id: current.id, version: data.version, archivedAt: null, status: { notIn: ["QUEUED", "ANALYZING"] } },
      data: { archivedAt: new Date(), archivedById: actor.id, version: { increment: 1 } },
    });
    if (res.count !== 1) throw new ClaimError(409, "version_conflict", "The claim changed since you opened it. Reload and try again.");
    await tx.auditLog.create({
      data: { claimId: current.id, actorId: actor.id, action: "claim.archived", metadata: safeMetadata({ reason: data.reason, status: current.status, outcome: "success" }) },
    });
    return tx.claim.findUniqueOrThrow({ where: { id: current.id }, select: summarySelect });
  });
  return { claim: toSummary(updated) };
}

/** Audit trail of one claim, visible to anyone who may read the claim. */
export async function getClaimHistory(actor: Actor, reference: string, limit = 100): Promise<HistoryEntry[]> {
  const claim = await findClaim(actor, reference);
  const logs = await db().auditLog.findMany({
    where: { claimId: claim.id },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
    select: { id: true, action: true, createdAt: true, metadata: true, actor: { select: { name: true } } },
  });
  return logs.map((l) => ({
    id: l.id,
    date: l.createdAt.toISOString(),
    action: l.action,
    actor: l.actor?.name ?? "System",
    details: l.metadata && typeof l.metadata === "object" && !Array.isArray(l.metadata) ? safeMetadata(l.metadata as Record<string, unknown>) : {},
  }));
}

/** Dashboard figures computed in the database over active claims the actor may access. */
export async function dashboardStats(actor: Actor, days: number | null): Promise<DashboardStats> {
  if (!can(actor.role, "claims:read")) throw forbidden();
  const since = days ? new Date(Date.now() - days * 86_400_000) : null;
  const active = { AND: [claimWhere(actor), businessClaims, { archivedAt: null }, ...(since ? [{ createdAt: { gte: since } }] : [])] };
  const [groups, archived, latency, recent, attention, activity, liveClaim] = await Promise.all([
    db().claim.groupBy({ by: ["status", "coverageDecision", "reviewRoute", "queue"], where: where(active), _count: { _all: true } }),
    db().claim.count({ where: where({ AND: [claimWhere(actor), businessClaims, { archivedAt: { not: null } }] }) }),
    db().analysisRun.aggregate({
      where: { status: "SUCCEEDED", engineMode: "live", latencyMs: { not: null }, claim: where(active) },
      _avg: { latencyMs: true },
      _count: { _all: true },
    }),
    db().claim.findMany({ where: where(active), select: summarySelect, orderBy: { updatedAt: "desc" }, take: 6 }),
    db().claim.findMany({
      where: where({ AND: [active, { OR: [{ status: "FAILED" }, { status: "AWAITING_REVIEW" }] }] }),
      select: summarySelect,
      orderBy: { updatedAt: "asc" },
      take: 8,
    }),
    db().auditLog.findMany({
      where: { claim: where(active) },
      orderBy: { createdAt: "desc" },
      take: 6,
      select: { id: true, action: true, createdAt: true, actor: { select: { name: true } }, claim: { select: { reference: true } } },
    }),
    db().claim.findFirst({ where: where({ AND: [active, { analysisRuns: { some: {} } }] }), orderBy: { updatedAt: "desc" }, select: { id: true } }),
  ]);
  const live = liveClaim ? (await loadRows(actor, { id: liveClaim.id }, 1))[0] ?? null : null;
  const counts = dashboardCounts(groups.map((g): Group => ({ ...g, count: g._count._all })));
  return {
    generatedAt: new Date().toISOString(),
    range: { days },
    counts,
    archived,
    latency: {
      averageMs: latency._count._all ? Math.round(latency._avg.latencyMs ?? 0) : null,
      runs: latency._count._all,
      definition: "Mean engine-reported total time of completed live analysis runs on active claims in range.",
    },
    recent: recent.map(toSummary),
    attention: attention.map((c) => ({
      ...toSummary(c),
      priority: c.status === "FAILED" || c.queue === "FRAUD_REVIEW" ? "High" : "Review",
      reason:
        c.status === "FAILED"
          ? "Analysis failed"
          : c.queue === "FRAUD_REVIEW"
            ? "Fraud review requested"
            : "Human review required",
    })),
    activity: activity.map((a) => ({ id: a.id, date: a.createdAt.toISOString(), action: a.action, actor: a.actor?.name ?? "System", claim: a.claim?.reference ?? null })),
    live,
  };
}
