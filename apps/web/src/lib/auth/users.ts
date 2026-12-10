import { z } from "zod";

/** Fields that may ever leave the server for a user. Never includes passwordHash or sessionVersion. */
export const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  retiredRole: true,
  active: true,
  createdAt: true,
  updatedAt: true,
  lastLoginAt: true,
} as const;

/**
 * The only account change: (de)activation. There is one role (ADMIN), no in-app account creation
 * (the administrator is provisioned from the root .env by `make seed` and on every start) and no role editing.
 */
export const updateUserSchema = z.object({ active: z.boolean() }).strict();

type Target = { id: string; role: string | null; active: boolean };

/**
 * Guards against lock-out and escalation: an administrator cannot change their own status, the last
 * active administrator cannot be deactivated, and a retired account (no role) can never be reactivated.
 */
export function checkUserChange(actorId: string, target: Target, change: { active?: boolean }, activeAdmins: number): string | null {
  if (target.id === actorId) return "self_change";
  if (change.active && target.role === null) return "retired_account";
  if (target.role === "ADMIN" && target.active && change.active === false && activeAdmins <= 1) return "last_admin";
  return null;
}
