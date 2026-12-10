import catalog from "../../../data/synthetic-dataset/policies.json" with { type: "json" };
import sample from "../../../data/sample-claim/claim.json" with { type: "json" };
import type { PrismaClient } from "../src/generated/prisma/client.ts";

export async function seedPolicies(db: PrismaClient) {
  const records = catalog.map(p => ({
    id: p.policy_id, source: "CATALOG" as const, product: p.product,
    effectiveFrom: new Date(p.effective_from), effectiveTo: new Date(p.effective_to),
    coverage: p.coverage, deductibleEur: p.deductible_eur,
  }));
  const standalone = {
    id: sample.policy.policy_id, source: "SAMPLE_DECLARATION" as const,
    product: null, effectiveFrom: null, effectiveTo: null,
    coverage: [sample.policy.coverage], deductibleEur: sample.policy.deductible_eur,
  };
  await db.$transaction([...records, standalone].map(({ id, ...fields }) =>
    db.policy.upsert({ where: { id }, update: fields, create: { id, ...fields } })
  ));
}
