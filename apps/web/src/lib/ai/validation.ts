import { MAX_FILES, fileIssue } from "../claim-files.ts";
import { z } from "zod";
import Ajv from "ajv/dist/2020.js";
import schema from "../../../../../contracts/evidence-store.schema.json" with { type: "json" };
import type { EvidenceStore, Job } from "./types.ts";
import { AiError } from "./errors.ts";

const checkStore = new Ajv().compile(schema);
const obj = z.looseObject;
const text = z.string().min(1);
const strings = z.array(text);
const score = z.number().min(0).max(1);
const time = z.iso.datetime();
export const names = [
  "validation",
  "form_agent",
  "document_agent",
  "image_agent",
  "contract",
  "consistency",
  "fraud",
  "arbiter",
  "citation_check",
  "letter",
] as const;
const stepName = z.enum(names);
export {claimSchema} from "../claim-input.ts";
export const healthSchema = obj({
  service: text,
  status: z.literal("healthy"),
});
export const apiError = obj({
  code: z.enum([
    "invalid_input",
    "low_quality",
    "extraction_failed",
    "citation_invalid",
    "internal_error",
    "job_not_found",
  ]),
  message: text,
  field: text.optional(),
  file_id: text.optional(),
});
const jobId = text.refine(
  (id) => !/[/?#\\]/.test(id) && id !== "." && id !== "..",
);
export const ackSchema = obj({
  job_id: jobId,
  claim_id: text,
  status: z.literal("queued"),
  status_url: text,
  created_at: time,
}).refine(
  (a) => a.status_url === "/claims/jobs/" + encodeURIComponent(a.job_id),
);
const input = obj({
  file_id: text,
  filename: text,
  kind: z.enum(["image", "document"]),
  content_type: z.string(),
  size_bytes: z.int().nonnegative(),
  status: z.enum(["used", "low_quality", "unreadable", "ignored"]),
  evidence_ids: strings,
});
export const resultSchema = obj({
  claim_id: text,
  decision: z.enum(["covered", "not_covered", "undetermined"]),
  route: z.enum(["automatic", "human_review", "fraud_review"]),
  confidence: score,
  needs_human_review: z.boolean(),
  eligible_amount_eur: z.number().nonnegative().nullable(),
  fraud_score: score,
  fraud_risk: z.enum(["low", "medium", "high", "unknown"]),
  fraud_signals: strings,
  explanation: text,
  assertions: z.array(
    obj({ statement: text, evidence_ids: strings.min(1), clause_ids: strings }),
  ),
  citations: strings,
  inputs: z.array(input),
  evidence_store: z.custom<EvidenceStore>((v) => checkStore(v)),
  letter: obj({
    language: z.enum(["en", "fr"]),
    text: z.string(),
    needs_human_check: z.literal(true),
  }),
  timings_ms: z
    .record(z.string(), z.number().nonnegative())
    .and(obj({ total: z.number().nonnegative() })),
  errors: z.array(apiError),
  produced_by: text,
  // Optional fields the agents service adds (apps/agents/app/models.py). Kept and checked when present.
  cited_clauses: strings.optional(),
}).refine((r) => {
  const store = r.evidence_store;
  const evidence = new Map(store.evidences.map((e) => [e.evidence_id, e]));
  const cited = new Set(r.assertions.flatMap((a) => a.evidence_ids));
  const clauses = [...new Set(r.assertions.flatMap((a) => a.clause_ids))];
  return (
    store.claim_id === r.claim_id &&
    store.fraud.score === r.fraud_score &&
    JSON.stringify(store.fraud.signals) === JSON.stringify(r.fraud_signals) &&
    (r.route !== "automatic") === r.needs_human_review &&
    // An undetermined decision always goes to a person. A covered or refused one may too: the
    // engine routes a covered claim above its payout limit to human review.
    (r.decision !== "undetermined" || r.needs_human_review) &&
    (r.cited_clauses === undefined || JSON.stringify(r.cited_clauses) === JSON.stringify(clauses)) &&
    detailsValid(store, evidence) &&
    (r.eligible_amount_eur === null || r.decision === "covered") &&
    evidence.size === store.evidences.length &&
    r.citations.every((id) => cited.has(id)) &&
    [...cited].every((id) => evidence.has(id) && r.citations.includes(id)) &&
    r.assertions.every((a) =>
      a.clause_ids.every(
        (id) =>
          /^C-0[1-5]$/.test(id) &&
          a.evidence_ids.some((ref) => {
            const e = evidence.get(ref);
            return (
              e?.source_type === "contract" &&
              (e.attributes?.clause_id === id ||
                e.source_ref?.endsWith("#" + id))
            );
          }),
      ),
    ) &&
    r.inputs.every(
      (f, i) =>
        f.file_id === "f" + (i + 1) &&
        f.evidence_ids.every(
          (id) => evidence.get(id)?.source_ref?.split("#")[0] === f.file_id,
        ),
    ) &&
    store.evidences.every(
      (e) =>
        !/^f\d+(#|$)/.test(e.source_ref ?? "") ||
        r.inputs.some(
          (f) =>
            f.file_id === e.source_ref?.split("#")[0] &&
            f.evidence_ids.includes(e.evidence_id),
        ),
    )
  );
});
/** `fraud.details` and `consistency.details` (agents extension): each names existing evidence. */
const detail = obj({ code: text, message: z.string(), evidence_ids: strings.min(1), weight: score.optional(), contradiction: z.boolean().optional() });
function detailsValid(store: EvidenceStore, evidence: Map<string, unknown>) {
  const extra = store as EvidenceStore & { fraud: { details?: unknown }; consistency: { details?: unknown } };
  return [extra.fraud.details, extra.consistency.details].every((list) => {
    if (list === undefined) return true;
    const parsed = z.array(detail).safeParse(list);
    return parsed.success && parsed.data.every((d) => d.evidence_ids.every((id) => evidence.has(id)));
  });
}

export const jobSchema = obj({
  job_id: jobId,
  claim_id: text,
  status: z.enum(["queued", "running", "done", "failed"]),
  progress: obj({
    percent: z.number().min(0).max(100),
    current_step: stepName.nullable(),
    steps: z
      .array(
        obj({
          name: stepName,
          status: z.enum(["pending", "running", "done", "skipped", "failed"]),
          ms: z.number().nonnegative().optional(),
        }),
      )
      .length(10),
  }),
  created_at: time,
  started_at: time.nullable(),
  finished_at: time.nullable(),
  result: resultSchema.nullable(),
  error: apiError.nullable(),
}).refine(
  (j) =>
    j.progress.steps.every((s, i) => s.name === names[i]) &&
    (j.status === "failed") === !!j.error &&
    (j.status === "done") === !!j.result &&
    (!j.result ||
      (j.result.claim_id === j.claim_id &&
        j.progress.percent === 100 &&
        j.finished_at !== null &&
        j.progress.current_step === null)),
);

export function validateFiles(files: readonly File[]) {
  if (
    files.length > MAX_FILES || files.some((f) => !(f instanceof File) || fileIssue(f))
  )
    throw new AiError(
      "invalid_input",
      "Invalid file type, count, name or size.",
      false,
      422,
    );
}
export function parseJob(raw: unknown, id: string): Job {
  const job = jobSchema.safeParse(raw);
  if (!job.success || job.data.job_id !== id)
    throw new AiError(
      "invalid_response",
      "Invalid agents job response.",
      false,
      502,
    );
  return job.data;
}
