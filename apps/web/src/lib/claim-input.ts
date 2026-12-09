import { z } from "zod";
const text = z.string().min(1);
export const claimSchema = z.object({
  claim_id: text,
  policy_id: text,
  incident: z.object({
    date: z.iso.date(),
    type: text,
    description: z.string().optional(),
  }),
  estimated_amount_eur: z.number().nonnegative().max(9999999999.99).optional(),
  reported_by: text.optional(),
});
