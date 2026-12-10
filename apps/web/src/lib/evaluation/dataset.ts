import { createHash } from "node:crypto";
import { z } from "zod";
import { claimSchema } from "../claim-input.ts";

/**
 * Evaluation datasets. A dataset is a list of analysis *inputs* (cases) and, separately, their
 * ground-truth *labels*. The two never mix: a case is the claim declaration plus the names of its
 * bundled attachments, and the strict schema rejects label fields inside a case, so expected outcomes
 * cannot reach the analysis payload. Labels are read only when scoring finished results.
 */
export const DATASET_LIMITS = { maxCases: 50, maxBytes: 256 * 1024, maxAttachmentsPerCase: 10 } as const;

/**
 * Files a case may reference: the bundled synthetic sample files, by name. Datasets never carry
 * paths or bytes, so an import cannot point the server at an arbitrary file.
 */
export const BUNDLED_ATTACHMENTS = ["damage-front-bumper.svg", "damage-left-side.svg", "damage-rear-view.svg", "repair-estimate.txt"] as const;

/** A bare bundled file name, or the official dataset's `../sample-claim/<name>` form. */
const attachment = z
  .string()
  .max(200)
  .transform((a, ctx) => {
    const name = a.startsWith("../sample-claim/") ? a.slice("../sample-claim/".length) : a;
    if (!(BUNDLED_ATTACHMENTS as readonly string[]).includes(name)) {
      ctx.addIssue({ code: "custom", message: `Attachment "${a}" is not a bundled synthetic file.` });
      return z.NEVER;
    }
    return name as (typeof BUNDLED_ATTACHMENTS)[number];
  });

export const caseSchema = claimSchema
  .extend({ attachments: z.array(attachment).max(DATASET_LIMITS.maxAttachmentsPerCase).default([]) })
  .strict();
export type DatasetCase = z.infer<typeof caseSchema>;

export const DECISIONS = ["covered", "not_covered", "undetermined"] as const;
export const ROUTES = ["automatic", "human_review", "fraud_review"] as const;
export const RISKS = ["low", "medium", "high", "unknown"] as const;

export const labelSchema = z
  .object({
    claim_id: z.string().min(1).max(100),
    coverage_decision: z.enum(DECISIONS),
    route: z.enum(ROUTES),
    fraud_risk: z.enum(RISKS),
    required_citations: z.array(z.string().regex(/^C-\d{2}$/)).max(20),
    /**
     * Optional *verified* fraud outcome. The official synthetic labels do not have one: their
     * fraud_review route and "high" risk are expected review outcomes, not confirmed fraud.
     */
    verified_fraud: z.boolean().optional(),
  })
  .strict();
export type Label = z.infer<typeof labelSchema>;

export const SPLITS = ["OFFICIAL_DEVELOPMENT", "ADDITIONAL_DEVELOPMENT", "HELD_OUT"] as const;
export type Split = (typeof SPLITS)[number];

export const importSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/, "Use 2-49 lowercase letters, digits or dashes."),
    version: z.string().regex(/^[\w.-]{1,40}$/),
    name: z.string().trim().min(3).max(120),
    split: z.enum(["ADDITIONAL_DEVELOPMENT", "HELD_OUT"]),
    description: z.string().trim().max(1000).optional(),
    cases: z.array(caseSchema).min(1).max(DATASET_LIMITS.maxCases),
    labels: z.array(labelSchema).min(1).max(DATASET_LIMITS.maxCases),
  })
  .strict();

export type Dataset = { key: string; version: string; name: string; split: Split; description?: string; cases: DatasetCase[]; labels: Label[] };

/** Problems that make a dataset unusable, or []. `clauses` and `policies` are the known identifiers. */
export function datasetProblems(d: Pick<Dataset, "cases" | "labels">, known: { clauses: readonly string[]; policies: readonly string[] }) {
  const problems: string[] = [];
  const ids = d.cases.map((c) => c.claim_id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) problems.push(`Duplicate case IDs: ${[...new Set(dup)].join(", ")}.`);
  const labelled = new Set(d.labels.map((l) => l.claim_id));
  if (labelled.size !== d.labels.length) problems.push("Each case must have exactly one label.");
  const unlabelled = ids.filter((id) => !labelled.has(id));
  if (unlabelled.length) problems.push(`Cases without a label: ${unlabelled.join(", ")}.`);
  const orphan = d.labels.filter((l) => !ids.includes(l.claim_id)).map((l) => l.claim_id);
  if (orphan.length) problems.push(`Labels without a case: ${orphan.join(", ")}.`);
  for (const l of d.labels)
    for (const c of l.required_citations) if (!known.clauses.includes(c)) problems.push(`${l.claim_id}: unknown contract clause ${c}.`);
  for (const c of d.cases) if (!known.policies.includes(c.policy_id)) problems.push(`${c.claim_id}: unknown policy ${c.policy_id}.`);
  return problems;
}

/** Stable content hash: the same cases and labels always give the same hash, whatever their order. */
export function datasetSha(d: Pick<Dataset, "cases" | "labels">) {
  const by = <T extends { claim_id: string }>(a: T[]) => [...a].sort((x, y) => x.claim_id.localeCompare(y.claim_id));
  return createHash("sha256").update(JSON.stringify({ cases: by(d.cases), labels: by(d.labels) })).digest("hex");
}

/** Clause identifiers declared in the synthetic contract ("## Clause C-01 - …"). */
export const contractClauses = (markdown: string) => [...markdown.matchAll(/^##\s+Clause\s+(C-\d{2})\b/gm)].map((m) => m[1]);

/**
 * The official development dataset, built from data/synthetic-dataset. Its version is derived from
 * the content, so a changed file becomes a new dataset version instead of rewriting history.
 */
export function officialDataset(claims: unknown, expected: unknown): Dataset {
  const cases = z.array(caseSchema).parse(claims);
  const labels = z.array(labelSchema).parse(expected);
  return {
    key: "official-synthetic",
    version: "sha-" + datasetSha({ cases, labels }).slice(0, 12),
    name: "Official synthetic dataset (development labels)",
    split: "OFFICIAL_DEVELOPMENT",
    description:
      "The four public HackShield cases. Their labels are visible to every team and were used during development, so results on them are not evidence of generalization.",
    cases,
    labels,
  };
}
