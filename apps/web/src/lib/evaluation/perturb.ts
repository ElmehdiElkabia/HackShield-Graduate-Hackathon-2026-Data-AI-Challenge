import { z } from "zod";
import type { ClaimResult } from "../ai/types.ts";
import type { DatasetCase } from "./dataset.ts";

/**
 * Stress-test perturbations. Each one derives a *new* test input from a dataset case; the case itself,
 * the dataset and every existing claim stay untouched. The expected behaviour is stated only where
 * the contract or the challenge brief defines one: a changed input does not automatically mean more
 * fraud risk, and a missing document is never proof of fraud.
 */
export const UNREADABLE_FILE = "unreadable-scan.pdf";

export const PERTURBATIONS = {
  remove_repair_estimate: {
    label: "Remove the repair estimate",
    expected: "Missing repair evidence should lead to human review rather than an automatic decision (clause C-03). It is not a fraud signal.",
  },
  remove_vehicle_image: {
    label: "Remove a vehicle image",
    expected: "The result should not report image findings for the removed photo; if the damage can no longer be verified it should go to human review.",
  },
  change_amount: {
    label: "Modify the declared amount",
    expected: null,
  },
  change_incident_date: {
    label: "Modify the incident date",
    expected: null,
  },
  change_description: {
    label: "Change the incident description",
    expected: null,
  },
  unreadable_document: {
    label: "Add an unreadable synthetic document",
    expected: "The unreadable file should be reported (unreadable status or an extraction error) and the analysis should still finish with a usable state.",
  },
  engine_unavailable: {
    label: "Simulate an unavailable AI service",
    expected: "No decision should be produced; the failure should be visible and the claim should remain in a recoverable state.",
  },
} as const;
export type PerturbationKind = keyof typeof PERTURBATIONS;
export const perturbationKinds = Object.keys(PERTURBATIONS) as PerturbationKind[];

export const perturbationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("remove_repair_estimate") }).strict(),
  z.object({ kind: z.literal("remove_vehicle_image"), file: z.string().max(200).optional() }).strict(),
  z.object({ kind: z.literal("change_amount"), amount_eur: z.number().nonnegative().max(1_000_000) }).strict(),
  z.object({ kind: z.literal("change_incident_date"), date: z.iso.date() }).strict(),
  z.object({ kind: z.literal("change_description"), description: z.string().trim().min(3).max(2000) }).strict(),
  z.object({ kind: z.literal("unreadable_document") }).strict(),
  z.object({ kind: z.literal("engine_unavailable") }).strict(),
]);
export type Perturbation = z.infer<typeof perturbationSchema>;

export type PerturbedInput = {
  input: DatasetCase;
  modifiedFields: string[];
  removed: string[];
  added: string[];
  expectedBehavior: string | null;
  /** Run the perturbed analysis against a simulated unavailable engine (test infrastructure only). */
  simulateUnavailable: boolean;
};

export class PerturbationError extends Error {}

const isImage = (name: string) => /\.(svg|png|jpe?g|webp)$/i.test(name);

export function applyPerturbation(base: DatasetCase, p: Perturbation): PerturbedInput {
  const input: DatasetCase = structuredClone(base);
  const out = (fields: string[], removed: string[] = [], added: string[] = []): PerturbedInput => ({
    input,
    modifiedFields: fields,
    removed,
    added,
    expectedBehavior: PERTURBATIONS[p.kind].expected,
    simulateUnavailable: p.kind === "engine_unavailable",
  });
  switch (p.kind) {
    case "remove_repair_estimate": {
      const estimate = input.attachments.filter((a) => a === "repair-estimate.txt");
      if (!estimate.length) throw new PerturbationError("This case has no repair estimate to remove.");
      input.attachments = input.attachments.filter((a) => a !== "repair-estimate.txt");
      return out(["attachments"], estimate);
    }
    case "remove_vehicle_image": {
      const images: string[] = input.attachments.filter(isImage);
      const target = p.file ?? images[0];
      if (!target || !images.includes(target)) throw new PerturbationError("This case has no such vehicle image to remove.");
      input.attachments = input.attachments.filter((a) => a !== target);
      return out(["attachments"], [target]);
    }
    case "change_amount":
      if (input.estimated_amount_eur === p.amount_eur) throw new PerturbationError("The new amount equals the declared amount.");
      input.estimated_amount_eur = p.amount_eur;
      return out(["estimated_amount_eur"]);
    case "change_incident_date":
      if (input.incident.date === p.date) throw new PerturbationError("The new date equals the declared date.");
      input.incident.date = p.date;
      return out(["incident.date"]);
    case "change_description":
      if ((input.incident.description ?? "") === p.description) throw new PerturbationError("The new description equals the declared one.");
      input.incident.description = p.description;
      return out(["incident.description"]);
    case "unreadable_document":
      return out(["attachments"], [], [UNREADABLE_FILE]);
    case "engine_unavailable":
      return out([]);
  }
}

/**
 * A controlled synthetic PDF that passes upload security (header, %%EOF, no active content) but has
 * no extractable text: its only page draws an opaque noise pattern. Deterministic, never random.
 */
export function unreadablePdf(): Uint8Array {
  let noise = "";
  for (let i = 0; i < 400; i++) noise += `${(i * 37) % 600} ${(i * 53) % 800} ${1 + (i % 7)} ${1 + ((i * 3) % 5)} re f\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R >>",
    `<< /Length ${noise.length} >>\nstream\n${noise}endstream`,
  ];
  let body = "%PDF-1.4\n% VeriClaim synthetic unreadable test document\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

export type Side = {
  input: DatasetCase;
  files: string[];
  status: "SUCCEEDED" | "FAILED";
  result: ClaimResult | null;
  errorCode: string | null;
  wallMs: number | null;
};

const fmt = (v: unknown) => (v == null ? null : Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Field-by-field comparison of the baseline and perturbed analyses; only actual values, never assumptions. */
export function compareSides(a: Side, b: Side) {
  const r = (s: Side) => s.result;
  const fileStatus = (s: Side) => r(s)?.inputs.map((f) => `${f.filename}: ${f.status}`) ?? null;
  const rows: [string, (s: Side) => unknown][] = [
    ["Declared amount (EUR)", (s) => s.input.estimated_amount_eur ?? null],
    ["Incident date", (s) => s.input.incident.date],
    ["Incident description", (s) => s.input.incident.description ?? null],
    ["Available files", (s) => s.files],
    ["File processing", fileStatus],
    ["Processing status", (s) => s.status.toLowerCase()],
    ["Coverage decision", (s) => r(s)?.decision],
    ["Review route", (s) => r(s)?.route],
    ["Fraud score", (s) => r(s)?.fraud_score],
    ["Fraud risk", (s) => r(s)?.fraud_risk],
    ["Fraud signals", (s) => r(s)?.fraud_signals],
    ["Confidence", (s) => r(s)?.confidence],
    ["Eligible amount (EUR)", (s) => r(s)?.eligible_amount_eur],
    ["EvidenceStore items", (s) => r(s)?.evidence_store.evidences.length],
    ["Evidence IDs", (s) => r(s)?.evidence_store.evidences.map((e) => e.evidence_id)],
    ["Contract citations", (s) => r(s)?.assertions.flatMap((x) => x.clause_ids)],
    ["Consistency issues", (s) => r(s)?.evidence_store.consistency.issues],
    ["Processing errors", (s) => [...(s.errorCode ? [s.errorCode] : []), ...(r(s)?.errors.map((e) => e.code) ?? [])]],
    ["Engine latency (ms)", (s) => r(s)?.timings_ms.total],
    ["End-to-end latency (ms)", (s) => s.wallMs],
  ];
  return rows.map(([field, get]) => {
    const baseline = fmt(get(a)),
      perturbed = fmt(get(b));
    return { field, baseline, perturbed, changed: baseline !== perturbed };
  });
}
