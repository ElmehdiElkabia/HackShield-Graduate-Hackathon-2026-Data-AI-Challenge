import assert from "node:assert/strict";
import { test } from "node:test";
import expected from "../../../../../data/synthetic-dataset/expected-results.json" with { type: "json" };
import { archiveClaimSchema, createClaimSchema, listQuerySchema, MAX_PAGE_SIZE, updateClaimSchema } from "./schema.ts";
import { canStartAnalysis, isArchivable, isEditable, statusAfterReview, statusAfterRun } from "./state.ts";
import { dashboardCounts, listFilters, listOrderBy, pageWindow, scopeCounts, type Group } from "./query.ts";
import { claimWhere } from "../auth/access.ts";

const base = { policy_id: "POL-SYN-AUTO-001", incident: { date: "2026-11-17", type: "collision" } };

test("create schema accepts a minimal declaration and normalises money to an exact decimal string", () => {
  const ok = createClaimSchema.parse({ ...base, estimated_amount_eur: 1850 });
  assert.equal(ok.estimated_amount_eur, "1850.00");
  assert.equal(createClaimSchema.parse({ ...base, estimated_amount_eur: "0.1" }).estimated_amount_eur, "0.10");
  // Missing supporting evidence and optional fields are allowed: the engine routes those to review.
  assert.ok(createClaimSchema.safeParse(base).success);
});

test("create schema rejects malformed, unsafe and invalid values", () => {
  const bad = [
    { ...base, policy_id: "pol syn" },
    { ...base, incident: { ...base.incident, date: "2999-01-01" } },
    { ...base, incident: { ...base.incident, date: "17/11/2026" } },
    { ...base, incident: { ...base.incident, type: "Collision!" } },
    { ...base, estimated_amount_eur: -1 },
    { ...base, estimated_amount_eur: 12.345 },
    { ...base, attachment_references: ["../../etc/passwd"] },
    { ...base, attachment_references: ["photo.exe"] },
    { ...base, intake: { method: "sample", source_id: "CLM-SYN-999" } },
    { incident: base.incident },
  ];
  for (const input of bad) assert.equal(createClaimSchema.safeParse(input).success, false, JSON.stringify(input));
});

test("browser-supplied ownership, status or AI outcome fields are refused", () => {
  for (const extra of [{ createdById: "x" }, { status: "COMPLETED" }, { claim_id: "CLM-SYN-001" }, { coverage_decision: "covered" }])
    assert.equal(createClaimSchema.safeParse({ ...base, ...extra }).success, false);
});

test("expected-result fixtures cannot be submitted as claim data", () => {
  for (const result of expected as unknown[]) {
    assert.equal(createClaimSchema.safeParse(result).success, false);
    assert.equal(createClaimSchema.safeParse({ ...base, ...(result as object) }).success, false);
  }
});

test("update requires a version and at least one change; archive requires a reason", () => {
  assert.equal(updateClaimSchema.safeParse({ version: 0 }).success, false);
  assert.equal(updateClaimSchema.safeParse({ policy_id: "POL-SYN-AUTO-002" }).success, false);
  assert.ok(updateClaimSchema.safeParse({ version: 0, reported_by: null }).success);
  assert.equal(archiveClaimSchema.safeParse({ version: 1, reason: "x" }).success, false);
  assert.ok(archiveClaimSchema.safeParse({ version: 1, reason: "Duplicate" }).success);
});

test("lifecycle rules keep in-flight and archived claims immutable", () => {
  const at = (status: Parameters<typeof isEditable>[0]["status"], archivedAt: string | null = null) => ({ status, archivedAt });
  assert.ok(isEditable(at("RECEIVED")));
  assert.ok(isEditable(at("FAILED")));
  assert.equal(isEditable(at("COMPLETED")), false);
  assert.equal(isEditable(at("RECEIVED", "2026-12-01")), false);
  assert.equal(isArchivable(at("ANALYZING")), false);
  assert.equal(canStartAnalysis(at("QUEUED")), false);
  assert.ok(canStartAnalysis(at("COMPLETED")));
  assert.equal(statusAfterRun("done", "automatic"), "COMPLETED");
  assert.equal(statusAfterRun("done", "fraud_review"), "AWAITING_REVIEW");
  assert.equal(statusAfterRun("failed"), "FAILED");
  assert.equal(statusAfterReview("APPROVE", "AWAITING_REVIEW"), "COMPLETED");
  assert.equal(statusAfterReview("REQUEST_INFORMATION", "AWAITING_REVIEW"), "AWAITING_REVIEW");
});

test("list queries authorize first, bound the page size and allow-list sorting", () => {
  const q = listQuerySchema.parse({ q: "SYN", page: "2", pageSize: "10", sort: "estimated", dir: "asc" });
  const actor = { id: "00000000-0000-4000-8000-000000000001", role: "FRAUD_ANALYST" as const };
  const filters = listFilters(actor, q);
  assert.deepEqual(filters[0], claimWhere(actor));
  assert.equal(listQuerySchema.safeParse({ pageSize: String(MAX_PAGE_SIZE + 1) }).success, false);
  assert.equal(listQuerySchema.safeParse({ sort: "passwordHash" }).success, false);
  assert.deepEqual(listOrderBy(q)[0], { estimatedAmountEur: { sort: "asc", nulls: "last" } });
  assert.deepEqual(pageWindow(q, 25), { page: 2, pageSize: 10, total: 25, totalPages: 3, skip: 10, take: 10 });
  assert.equal(pageWindow({ page: 1, pageSize: 10 }, 0).totalPages, 1);
});

test("dashboard rates are unavailable without data and carry their denominators", () => {
  const empty = dashboardCounts([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.rates.automaticResolution.value, null);
  const g = (status: string, coverageDecision: string | null, reviewRoute: string | null, queue: string | null, count: number): Group => ({ status, coverageDecision, reviewRoute, queue, count });
  const groups = [
    g("RECEIVED", null, null, null, 3),
    g("COMPLETED", "COVERED", "AUTOMATIC", null, 2),
    g("COMPLETED", "NOT_COVERED", "AUTOMATIC", null, 1),
    g("AWAITING_REVIEW", "UNDETERMINED", "HUMAN_REVIEW", "HUMAN_REVIEW", 1),
    g("AWAITING_REVIEW", "UNDETERMINED", "FRAUD_REVIEW", "FRAUD_REVIEW", 1),
  ];
  const c = dashboardCounts(groups);
  assert.equal(c.total, 8);
  assert.equal(c.analysed, 5);
  assert.equal(c.notAnalysed, 3);
  assert.deepEqual([c.rates.automaticResolution.numerator, c.rates.automaticResolution.denominator], [3, 5]);
  assert.equal(c.awaitingHuman, 1);
  assert.equal(c.awaitingFraud, 1);
  const tabs = scopeCounts(groups);
  assert.equal(tabs.all, 8);
  assert.equal(tabs.covered, 2);
});
