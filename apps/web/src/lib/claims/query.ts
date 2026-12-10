import { claimWhere, type Actor } from "../auth/access.ts";
import type { ListQuery, Scope } from "./schema.ts";

/**
 * Pure builders for claim list queries and dashboard statistics. No database access here, so the
 * filter, sort and rate logic is unit-tested directly. Authorization is always the first AND term.
 */
type Where = Record<string, unknown>;
const upper = (values: readonly string[]) => values.map((v) => v.toUpperCase());

export const scopeWhere: Record<Scope, Where> = {
  all: {},
  processing: { status: { in: ["QUEUED", "ANALYZING"] } },
  covered: { coverageDecision: "COVERED" },
  human_review: { reviewRoute: "HUMAN_REVIEW" },
  fraud_review: { reviewRoute: "FRAUD_REVIEW" },
  not_covered: { coverageDecision: "NOT_COVERED" },
};

/**
 * Business claims only. Evaluation-only claims (benchmark cases and stress tests, Task 12) stay
 * reachable by URL for inspection but never enter claim lists or dashboard statistics.
 */
export const businessClaims: Where = { purpose: "WORKSPACE" };

/** Filters shared by the rows and the tab counts (everything except the scope tab). */
export function listFilters(actor: Actor, q: ListQuery): Where[] {
  const and: Where[] = [claimWhere(actor), businessClaims];
  if (q.archived === "exclude") and.push({ archivedAt: null });
  if (q.archived === "only") and.push({ archivedAt: { not: null } });
  if (q.q)
    and.push({
      OR: [{ reference: { contains: q.q, mode: "insensitive" } }, { sourceReference: { contains: q.q, mode: "insensitive" } }, { policyReference: { contains: q.q, mode: "insensitive" } }],
    });
  if (q.type) and.push({ incidentType: q.type });
  if (q.from || q.to)
    and.push({ incidentDate: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } });
  if (q.status.length) and.push({ status: { in: upper(q.status) } });
  if (q.decision.length) {
    const named = q.decision.filter((d) => d !== "none");
    const or: Where[] = named.length ? [{ coverageDecision: { in: upper(named) } }] : [];
    if (q.decision.includes("none")) or.push({ coverageDecision: null });
    and.push({ OR: or });
  }
  if (q.route.length) and.push({ reviewRoute: { in: upper(q.route) } });
  if (q.risk.length) and.push({ fraudRisk: { in: upper(q.risk) } });
  return and;
}

export function listWhere(actor: Actor, q: ListQuery): Where {
  return { AND: [...listFilters(actor, q), scopeWhere[q.scope]] };
}

const sortColumn = {
  updated: "updatedAt",
  created: "createdAt",
  reference: "reference",
  incident_date: "incidentDate",
  estimated: "estimatedAmountEur",
  eligible: "eligibleAmountEur",
} as const;

/** Allow-listed sort with a stable tie-breaker; missing amounts always sort last. */
export function listOrderBy(q: Pick<ListQuery, "sort" | "dir">): Where[] {
  const column = sortColumn[q.sort];
  const nullable = column === "estimatedAmountEur" || column === "eligibleAmountEur";
  return [{ [column]: nullable ? { sort: q.dir, nulls: "last" } : q.dir }, { id: q.dir }];
}

export function pageWindow(q: Pick<ListQuery, "page" | "pageSize">, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / q.pageSize));
  return { page: q.page, pageSize: q.pageSize, total, totalPages, skip: (q.page - 1) * q.pageSize, take: q.pageSize };
}

export type Group = {
  status: string;
  coverageDecision: string | null;
  reviewRoute: string | null;
  queue: string | null;
  count: number;
};

/** Tab counts for the claims list from one grouped query. */
export function scopeCounts(groups: Group[]): Record<Scope, number> {
  const sum = (f: (g: Group) => boolean) => groups.reduce((n, g) => n + (f(g) ? g.count : 0), 0);
  return {
    all: sum(() => true),
    processing: sum((g) => g.status === "QUEUED" || g.status === "ANALYZING"),
    covered: sum((g) => g.coverageDecision === "COVERED"),
    human_review: sum((g) => g.reviewRoute === "HUMAN_REVIEW"),
    fraud_review: sum((g) => g.reviewRoute === "FRAUD_REVIEW"),
    not_covered: sum((g) => g.coverageDecision === "NOT_COVERED"),
  };
}

export type Rate = { value: number | null; numerator: number; denominator: number; definition: string };
const rate = (numerator: number, denominator: number, definition: string): Rate => ({
  value: denominator ? numerator / denominator : null,
  numerator,
  denominator,
  definition,
});

/**
 * Dashboard figures over active (non-archived) claims the user may access. Every rate carries its
 * numerator, denominator and definition; with no eligible claims the value is null ("unavailable").
 */
export function dashboardCounts(groups: Group[]) {
  const sum = (f: (g: Group) => boolean) => groups.reduce((n, g) => n + (f(g) ? g.count : 0), 0);
  const total = sum(() => true);
  const analysed = sum((g) => g.coverageDecision !== null);
  const automatic = sum((g) => g.coverageDecision !== null && g.reviewRoute === "AUTOMATIC");
  const awaitingHuman = sum((g) => g.status === "AWAITING_REVIEW" && g.queue === "HUMAN_REVIEW");
  const awaitingFraud = sum((g) => g.status === "AWAITING_REVIEW" && g.queue === "FRAUD_REVIEW");
  return {
    total,
    analysed,
    notAnalysed: total - analysed,
    received: sum((g) => g.status === "RECEIVED"),
    processing: sum((g) => g.status === "QUEUED" || g.status === "ANALYZING"),
    failed: sum((g) => g.status === "FAILED"),
    covered: sum((g) => g.coverageDecision === "COVERED"),
    notCovered: sum((g) => g.coverageDecision === "NOT_COVERED"),
    undetermined: sum((g) => g.coverageDecision === "UNDETERMINED"),
    routedHuman: sum((g) => g.reviewRoute === "HUMAN_REVIEW"),
    routedFraud: sum((g) => g.reviewRoute === "FRAUD_REVIEW"),
    awaitingHuman,
    awaitingFraud,
    rates: {
      automaticResolution: rate(automatic, analysed, "Active claims whose latest completed analysis routed them automatically, out of active claims with a completed analysis."),
      coverage: rate(sum((g) => g.coverageDecision === "COVERED"), analysed, "Active claims whose latest completed analysis is covered, out of active claims with a completed analysis."),
      analysed: rate(analysed, total, "Active claims with a completed analysis, out of all active claims."),
    },
  };
}
export type DashboardCounts = ReturnType<typeof dashboardCounts>;
