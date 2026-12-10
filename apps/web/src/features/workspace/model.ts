import type { ClaimInput, ClaimResult, Job } from "@/lib/ai/types";
export type Row = {
  claim: ClaimInput;
  result: ClaimResult | null;
  status: string;
  updated: string;
  jobId?: string | null;
  progress?: Job["progress"];
  failure?: string | null;
  review?: { decision: string; date: string; reviewer: string };
  history: { status: string; date: string }[];
  originals?: string[];
  /** Authorized URLs of the stored files the latest analysis used, by original file name. */
  fileUrls?: Record<string, string>;
  /** The latest result is a seeded synthetic fixture, not live inference. */
  synthetic?: boolean;
  /** Latest analysis run of a persisted claim, its engine mode and review tasks (Task 11). */
  runId?: string;
  engineMode?: string | null;
  queue?: "HUMAN_REVIEW" | "FRAUD_REVIEW" | null;
  reviewTasks?: { type: "HUMAN" | "FRAUD"; status: "IN_PROGRESS" | "EVIDENCE_REQUESTED" | "ESCALATED" | "COMPLETED"; humanDecision: string | null }[];
};
export type Workspace = {
  source: "fixtures" | "database";
  mode: string;
  rows: Row[];
  audit: {
    date: string;
    actor: string;
    action: string;
    claim: string;
    details: string;
  }[];
};
export const label = (s?: string | null) =>
  s
    ? s
        .replaceAll("_", " ")
        .toLowerCase()
        .replace(/^./, (c) => c.toUpperCase())
    : "Unavailable";
export const money = (v: number | null | undefined) =>
  v == null
    ? "—"
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "EUR",
        maximumFractionDigits: 2,
      }).format(v);
export const link = (r: Row) =>
  "/claims/" + encodeURIComponent(r.claim.claim_id);
