import { z } from "zod";
import { roles } from "./permissions.ts";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./password.ts";

/** Fields that may ever leave the server for a user. Never includes passwordHash or sessionVersion. */
export const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  active: true,
  createdAt: true,
  updatedAt: true,
  lastLoginAt: true,
} as const;

export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  role: z.enum(roles),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});

export const updateUserSchema = z
  .object({ role: z.enum(roles).optional(), active: z.boolean().optional() })
  .refine((v) => v.role !== undefined || v.active !== undefined, "Nothing to update");

type Target = { id: string; role: string; active: boolean };

/**
 * Guards against lock-out and self-escalation: an administrator cannot change their own role or
 * status, and the last active administrator cannot be demoted or deactivated.
 */
export function checkUserChange(actorId: string, target: Target, change: { role?: string; active?: boolean }, activeAdmins: number): string | null {
  if (target.id === actorId) return "self_change";
  const losesAdmin = target.role === "ADMIN" && target.active && ((change.role !== undefined && change.role !== "ADMIN") || change.active === false);
  if (losesAdmin && activeAdmins <= 1) return "last_admin";
  return null;
}
