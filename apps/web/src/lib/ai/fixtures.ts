import "server-only";
import { AiError } from "./errors.ts";
import type { ClaimResult, ClaimInput, FraudRisk } from "./types.ts";

const clauses = {
  "C-01":
    "Collision damage is covered when the incident occurs between the policy effective dates and the reported damage is consistent with the declared event.",
  "C-02":
    "Mechanical failure without an insured collision is excluded from `collision_damage` coverage.",
  "C-03":
    "The claimant must provide a description of the incident and reasonable evidence of the damage. Missing evidence does not prove fraud; it requires human review.",
  "C-04":
    "Material contradictions between the declared date, the damage description, the repair estimate and available history require a fraud review. A fraud signal is not, by itself, proof of fraud.",
  "C-05":
    "When a covered claim is accepted, the deductible stated in the policy is subtracted from the eligible repair amount.",
};

interface Fixture {
  policy: string;
  outcome: ClaimResult["decision"];
  route: ClaimResult["route"];
  score: number;
  status: ClaimResult["evidence_store"]["consistency"]["status"];
  observation: string;
  statement: string;
  clauses: (keyof typeof clauses)[];
  amount?: number;
  signal?: string;
  contradiction?: string;
}

const fixtures: ReadonlyMap<string, Fixture> = new Map([
  [
    "CLM-SYN-001",
    {
      policy: "POL-SYN-AUTO-001",
      outcome: "covered",
      route: "automatic",
      score: 0.12,
      status: "consistent",
      observation:
        "The synthetic collision case has a repair estimate of EUR 1,850.",
      statement:
        "Collision damage is covered. EUR 1,550 remains after the EUR 300 deductible.",
      clauses: ["C-01", "C-05"],
      amount: 1550,
    },
  ],
  [
    "CLM-SYN-002",
    {
      policy: "POL-SYN-AUTO-002",
      outcome: "undetermined",
      route: "human_review",
      score: 0.25,
      status: "ambiguous",
      observation:
        "The synthetic claim lists damage imagery and lacks repair evidence.",
      statement:
        "A handler should request supporting repair documentation before deciding coverage.",
      clauses: ["C-03"],
    },
  ],
  [
    "CLM-SYN-003",
    {
      policy: "POL-SYN-AUTO-003",
      outcome: "undetermined",
      route: "fraud_review",
      score: 0.82,
      status: "inconsistent",
      observation:
        "The synthetic claim declares EUR 9,800 and references an estimate for EUR 1,850 dated before the incident.",
      statement:
        "A fraud analyst should review the timing and amount discrepancies.",
      clauses: ["C-01", "C-04"],
      signal:
        "The estimate predates the incident and differs from the declared amount.",
      contradiction:
        "The claim amount and incident date conflict with the attached estimate.",
    },
  ],
  [
    "CLM-SYN-004",
    {
      policy: "POL-SYN-AUTO-004",
      outcome: "not_covered",
      route: "automatic",
      score: 0.08,
      status: "consistent",
      observation:
        "The synthetic claim reports mechanical failure without a collision.",
      statement:
        "The policy excludes mechanical failure without an insured collision.",
      clauses: ["C-02"],
    },
  ],
]);

export function mockFixture(
  claim: ClaimInput,
  files: readonly File[],
): ClaimResult {
  // Official claims match by ID; claims created in the app (CLM-<year>-<n>) use the scenario of
  // their synthetic policy. Any other policy is unknown to the web mock.
  const f =
    fixtures.get(claim.claim_id) ??
    [...fixtures.values()].find((x) => x.policy === claim.policy_id);
  if (!f || f.policy !== claim.policy_id)
    throw new AiError("invalid_input", "Unknown synthetic case.", false, 422);
  const evidences: ClaimResult["evidence_store"]["evidences"] = [
    {
      evidence_id: "ev-form-case",
      source_type: "form",
      source_ref: "claim#/incident",
      claim: f.observation,
      confidence: 1,
    },
    ...f.clauses.map((id) => ({
      evidence_id: "ev-contract-" + id.toLowerCase(),
      source_type: "contract" as const,
      source_ref: "auto-policy-synthetic.md#" + id,
      claim: clauses[id],
      confidence: 1,
      attributes: { clause_id: id },
    })),
  ];
  const citations = evidences.map((e) => e.evidence_id);
  const signals = f.signal ? [f.signal] : [];
  const risk: FraudRisk =
    f.route === "fraud_review"
      ? "high"
      : f.route === "human_review"
        ? "unknown"
        : "low";
  return {
    claim_id: claim.claim_id,
    decision: f.outcome,
    route: f.route,
    confidence: f.route === "automatic" ? 0.9 : 0.5,
    needs_human_review: f.route !== "automatic",
    eligible_amount_eur: f.amount ?? null,
    fraud_score: f.score,
    fraud_risk: risk,
    fraud_signals: signals,
    explanation: f.statement,
    assertions: [
      {
        statement: f.statement,
        evidence_ids: citations,
        clause_ids: f.clauses,
      },
    ],
    citations,
    inputs: files.map((file, i) => ({
      file_id: "f" + (i + 1),
      filename: file.name,
      kind: /\.(pdf|txt)$/i.test(file.name) ? "document" : "image",
      content_type: file.type,
      size_bytes: file.size,
      status: "ignored",
      evidence_ids: [],
    })),
    evidence_store: {
      claim_id: claim.claim_id,
      domain: "auto",
      evidences,
      fraud: { score: f.score, signals },
      consistency: {
        status: f.status,
        issues: f.contradiction ? [f.contradiction] : [],
      },
    },
    letter: { language: "en", text: f.statement, needs_human_check: true },
    timings_ms: { total: 1000 },
    errors: [],
    produced_by: "web-mock",
  };
}
