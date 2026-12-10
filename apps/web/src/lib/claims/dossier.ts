import { z } from "zod";
import { createClaimSchema, policyId } from "./schema.ts";

const declaration = z.object({
  claim_id: z.string().trim().min(1).max(100).optional(),
  policy_id: policyId.optional(),
  policy: z
    .object({
      policy_id: policyId,
      coverage: z.string().optional(),
      deductible_eur: z.number().nonnegative().optional(),
    })
    .optional(),
  incident: createClaimSchema.shape.incident
    .omit({ type: true })
    .extend({
      type: createClaimSchema.shape.incident.shape.type.optional(),
      estimated_amount_eur: createClaimSchema.shape.estimated_amount_eur,
    })
    .strip(),
  estimated_amount_eur: createClaimSchema.shape.estimated_amount_eur,
  reported_by: createClaimSchema.shape.reported_by,
  attachments: z.array(z.union([z.string().min(1), z.object({ path: z.string().min(1) })])).optional(),
});

export function readDeclaration(raw: unknown) {
  const result = declaration.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw Error(`Check ${issue.path.join(".") || "the declaration"}: ${issue.message}`);
  }
  const data = result.data;
  const policy = data.policy_id ?? data.policy?.policy_id;
  if (!policy) throw Error("The declaration needs a policy ID.");
  if (data.policy && data.policy.policy_id !== policy) throw Error("The declaration contains conflicting policy IDs.");
  const { date, type, description, estimated_amount_eur } = data.incident;
  const amount = data.estimated_amount_eur ?? estimated_amount_eur;
  return {
    sourceId: data.claim_id,
    importedPolicy: data.policy,
    expected: (data.attachments ?? []).map(
      (item) => (typeof item === "string" ? item : item.path).split(/[/\\]/).at(-1)!,
    ),
    claim: {
      policy_id: policy,
      incident: { date, type: type ?? "", description },
      estimated_amount_eur: amount === undefined ? undefined : Number(amount),
      reported_by: data.reported_by,
    },
  };
}

export type Declaration = ReturnType<typeof readDeclaration>;
