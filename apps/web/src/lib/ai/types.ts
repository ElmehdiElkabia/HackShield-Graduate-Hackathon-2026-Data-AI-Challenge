export type Decision = "covered" | "not_covered" | "undetermined";
export type Route = "automatic" | "human_review" | "fraud_review";
export type FraudRisk = "low" | "medium" | "high" | "unknown";
export type JobStatus = "queued" | "running" | "done" | "failed";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "failed";
export type StepName =
  | "validation"
  | "form_agent"
  | "document_agent"
  | "image_agent"
  | "contract"
  | "consistency"
  | "fraud"
  | "arbiter"
  | "citation_check"
  | "letter";
export type ErrorCode =
  | "invalid_input"
  | "low_quality"
  | "extraction_failed"
  | "citation_invalid"
  | "internal_error"
  | "job_not_found";

export interface ApiError {
  code: ErrorCode;
  message: string;
  field?: string;
  file_id?: string;
}

export interface Step {
  name: StepName;
  status: StepStatus;
  ms?: number;
}

export interface Evidence {
  evidence_id: string;
  source_type: "form" | "image" | "pdf" | "audio" | "contract";
  source_ref?: string;
  claim: string;
  confidence: number;
  attributes?: Record<string, unknown>;
}

/** A fraud signal or consistency issue with the evidence it is based on (agents extension). */
export interface EvidenceDetail {
  code: string;
  message: string;
  evidence_ids: string[];
  weight?: number;
  contradiction?: boolean;
}

export interface EvidenceStore {
  claim_id: string;
  domain: "auto";
  evidences: Evidence[];
  fraud: { score: number; signals: string[]; risk?: FraudRisk; details?: EvidenceDetail[] };
  consistency: {
    status: "consistent" | "ambiguous" | "inconsistent";
    issues: string[];
    details?: EvidenceDetail[];
  };
}

export interface Assertion {
  statement: string;
  evidence_ids: string[];
  clause_ids: string[];
}

export interface InputFile {
  file_id: string;
  filename: string;
  kind: "image" | "document";
  content_type: string;
  size_bytes: number;
  status: "used" | "low_quality" | "unreadable" | "ignored";
  evidence_ids: string[];
}

export interface ClaimResult {
  claim_id: string;
  decision: Decision;
  route: Route;
  confidence: number;
  needs_human_review: boolean;
  eligible_amount_eur: number | null;
  fraud_score: number;
  fraud_risk: FraudRisk;
  fraud_signals: string[];
  explanation: string;
  assertions: Assertion[];
  citations: string[];
  inputs: InputFile[];
  evidence_store: EvidenceStore;
  letter: { language: "en" | "fr"; text: string; needs_human_check: boolean };
  timings_ms: { total: number } & Partial<Record<StepName, number>>;
  errors: ApiError[];
  produced_by: string;
  /** Clauses the assertions rely on, in order (agents extension; absent from mock output). */
  cited_clauses?: string[];
}

export interface Job {
  job_id: string;
  claim_id: string;
  status: JobStatus;
  progress: { percent: number; current_step: StepName | null; steps: Step[] };
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  result: ClaimResult | null;
  error: ApiError | null;
}

export interface ClaimInput {
  claim_id: string;
  policy_id: string;
  incident: { date: string; type: string; description?: string };
  estimated_amount_eur?: number;
  reported_by?: string;
}
export interface JobAcknowledgement {
  job_id: string;
  claim_id: string;
  status: "queued";
  status_url: string;
  created_at: string;
}
export interface AiClient {
  healthCheck(): Promise<{ status: "healthy"; service: string }>;
  submitClaim(
    claim: ClaimInput,
    files: readonly File[],
  ): Promise<JobAcknowledgement>;
  getJob(jobId: string): Promise<Job>;
}
