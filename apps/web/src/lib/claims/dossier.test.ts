import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import sample from "../../../../../data/sample-claim/claim.json" with { type: "json" };
import cases from "../../../../../data/synthetic-dataset/claims.json" with { type: "json" };
import policies from "../../../../../data/synthetic-dataset/policies.json" with { type: "json" };
import { readDeclaration } from "./dossier.ts";
import { createClaimSchema } from "./schema.ts";

test("every sample loads a catalog policy and the exact published asset bytes", () => {
  for (const input of cases) {
    const { claim, sourceId, expected } = readDeclaration(input);
    assert.equal(sourceId, input.claim_id);
    assert.ok(policies.some((p) => p.policy_id === claim.policy_id));
    assert.ok(createClaimSchema.safeParse(claim).success);
    assert.equal(claim.estimated_amount_eur, input.estimated_amount_eur);
    for (const name of expected) {
      assert.deepEqual(
        readFileSync(new URL("../../../public/sample/" + name, import.meta.url)),
        readFileSync(new URL("../../../../../data/sample-claim/" + name, import.meta.url)),
      );
    }
  }
});
test("nested sample keeps its policy, amount and missing incident type", () => {
  const { claim, expected, importedPolicy } = readDeclaration(sample);
  assert.equal(claim.policy_id, sample.policy.policy_id);
  assert.equal(importedPolicy?.coverage, sample.policy.coverage);
  assert.equal(claim.estimated_amount_eur, sample.incident.estimated_amount_eur);
  assert.equal(claim.incident.type, "");
  assert.deepEqual(
    expected,
    sample.attachments.map((a) => a.path),
  );
});
test("import validates declaration fields and selects only analyst inputs", () => {
  assert.throws(() => readDeclaration({ ...cases[0], incident: { date: "invalid" } }));
  assert.throws(() => readDeclaration({ ...cases[0], estimated_amount_eur: -1 }));
  const result = readDeclaration({ ...cases[0], decision: "covered", fraud_score: 1, evidence_store: {} });
  assert.ok(!("decision" in result.claim || "fraud_score" in result.claim || "evidence_store" in result.claim));
});
