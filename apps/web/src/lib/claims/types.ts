import type { Row } from "@/features/workspace/model";
import type { Scope } from "./schema";
import type { DashboardCounts, Rate } from "./query";

/** API shapes for claim management. Amounts are decimal strings ("1850.00"), never floats. */
export type ClaimSummary = {
  id: string; // public claim ID, e.g. CLM-2026-000001 or CLM-SYN-001
  policyId: string;
  incident: { date: string; type: string; description: string | null };
  estimatedAmountEur: string | null;
  eligibleAmountEur: string | null;
  status: "received" | "queued" | "analyzing" | "awaiting_review" | "completed" | "failed";
  decision: "covered" | "not_covered" | "undetermined" | null;
  route: "automatic" | "human_review" | "fraud_review" | null;
  risk: "low" | "medium" | "high" | "unknown" | null;
  reviewDecision: "pending" | "approved" | "declined";
  queue: "human_review" | "fraud_review" | null;
  reportedBy: string | null;
  createdBy: string | null;
  assignee: string | null;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  jobId: string | null;
};

export type ClaimList = {
  items: ClaimSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  counts: Record<Scope, number>;
};

export type AnalysisRunSummary = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  jobId: string | null;
  engineMode: string | null;
  synthetic: boolean;
  errorCode: string | null;
  latencyMs: number | null;
  createdAt: string;
  finishedAt: string | null;
};

export type ReviewSummary = { id: string; decision: string; rationale: string; reviewer: string; date: string };

export type PolicyInfo = {
  policy_id: string;
  source: "CATALOG" | "SAMPLE_DECLARATION" | "HISTORICAL_REFERENCE";
  product: string | null;
  effective_from: string | null;
  effective_to: string | null;
  coverage: string[];
  deductible_eur: string | null;
};

export type ClaimDetail = {
  policy: PolicyInfo;
  claim: ClaimSummary & {
    intakeMethod: "MANUAL" | "IMPORT" | "SAMPLE" | null;
    sourceReference: string | null;
    attachmentReferences: string[];
    version: number;
    location: string | null;
    declaredAt: string;
    archivedAt: string | null;
    archivedBy: string | null;
  };
  /** Latest analysis in the workspace row shape used by the analysis, evidence and review views. */
  row: Row;
  runs: AnalysisRunSummary[];
  reviews: ReviewSummary[];
  allowed: { edit: boolean; archive: boolean; analyse: boolean };
};

export type HistoryEntry = {
  id: string;
  date: string;
  action: string;
  actor: string;
  details: Record<string, string | number | boolean | null>;
};

export type DashboardStats = {
  generatedAt: string;
  range: { days: number | null };
  counts: DashboardCounts;
  archived: number;
  latency: { averageMs: number | null; runs: number; definition: string };
  recent: ClaimSummary[];
  attention: (ClaimSummary & { reason: string; priority: "High" | "Review" })[];
  activity: { id: string; date: string; action: string; actor: string; claim: string | null }[];
  live: Row | null;
};
export type { Rate };

/** Where an analysis result came from. Only "live" is real inference, and only if the engine says so. */
export type Provenance = "live" | "mock" | "synthetic_fixture" | "unknown";

/** One analysis run, self-contained: its own input snapshot, file mapping, result and review. */
export type RunView = {
  run: {
    id: string;
    status: "queued" | "running" | "succeeded" | "failed";
    jobId: string | null;
    engineMode: string | null;
    provenance: Provenance;
    producedBy: string | null;
    errorCode: string | null;
    latencyMs: number | null;
    createdAt: string;
    finishedAt: string | null;
    latest: boolean;
  };
  /** The claim exactly as sent to the engine for this run (null for runs recorded without a snapshot). */
  input: import("@/lib/ai/types").ClaimInput | null;
  /** f1…fN of this run mapped to stored files; url is null when the content cannot be opened. */
  files: { file_id: string; claim_file_id: string | null; filename: string; size_bytes: number | null; sha256: string | null; content_type: string | null; available: boolean; url: string | null; note: string | null }[];
  job: import("@/lib/ai/types").Job | null;
  validation: { status: "valid" | "invalid" | "not_available"; issues: string[] };
  review: { decision: string; rationale: string; reviewer: string; date: string } | null;
  policy: PolicyInfo;
};
