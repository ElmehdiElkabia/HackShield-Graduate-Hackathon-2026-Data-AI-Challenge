import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { requireApi, sameOrigin } from "@/lib/auth/server";
import { checkUserChange, publicUserSelect, updateUserSchema } from "@/lib/auth/users";

const noStore = { "Cache-Control": "no-store" };
const fail = (status: number, code: string) => Response.json({ status: "error", error: { code } }, { status, headers: noStore });

/** Role change and (de)activation. Both revoke the user's existing sessions immediately. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("users:manage", req);
  if (guard.response) return guard.response;
  const id = (await params).id;
  if (!z.uuid().safeParse(id).success) return fail(404, "user_not_found");
  const parsed = updateUserSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(422, "invalid_input");
  const change = parsed.data;
  const db = getPrisma();
  const result = await db.$transaction(async (tx) => {
    // Serialize admin changes so two concurrent demotions cannot remove the last administrator.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('vericlaim:user-admin', 0))`;
    const target = await tx.user.findUnique({ where: { id }, select: { id: true, role: true, active: true } });
    if (!target) return { code: 404, error: "user_not_found" } as const;
    const admins = await tx.user.count({ where: { role: "ADMIN", active: true } });
    const blocked = checkUserChange(guard.user.id, target, change, admins);
    if (blocked) return { code: 409, error: blocked } as const;
    const user = await tx.user.update({
      where: { id },
      data: { ...change, sessionVersion: { increment: 1 } },
      select: publicUserSelect,
    });
    const events: [string, Record<string, string>][] = [];
    if (change.role !== undefined && change.role !== target.role) events.push(["user.role_changed", { from_role: target.role, to_role: change.role }]);
    if (change.active !== undefined && change.active !== target.active) events.push([change.active ? "user.reactivated" : "user.deactivated", {}]);
    for (const [action, meta] of events)
      await tx.auditLog.create({ data: { actorId: guard.user.id, action, metadata: { target_user_id: id, outcome: "success", ...meta } } });
    return { user } as const;
  });
  if (!("user" in result) || !result.user) return fail(result.code ?? 500, result.error ?? "internal_error");
  return Response.json({ user: result.user }, { headers: noStore });
}
