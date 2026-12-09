import { getPrisma } from "@/lib/prisma";
import { requireApi, sameOrigin } from "@/lib/auth/server";
import { createUserSchema, publicUserSelect } from "@/lib/auth/users";
import { hashPassword } from "@/lib/auth/password";

const noStore = { "Cache-Control": "no-store" };

export async function GET(req: Request) {
  const guard = await requireApi("users:manage", req);
  if (guard.response) return guard.response;
  const users = await getPrisma().user.findMany({ select: publicUserSelect, orderBy: [{ active: "desc" }, { name: "asc" }] });
  return Response.json({ users }, { headers: noStore });
}

/** Account provisioning. There is no public registration; only administrators create accounts. */
export async function POST(req: Request) {
  const forged = sameOrigin(req);
  if (forged) return forged;
  const guard = await requireApi("users:manage", req);
  if (guard.response) return guard.response;
  const parsed = createUserSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return Response.json({ status: "error", error: { code: "invalid_input", fields: parsed.error.issues.map((i) => i.path.join(".")) } }, { status: 422, headers: noStore });
  const { password, ...data } = parsed.data;
  const db = getPrisma();
  if (await db.user.findUnique({ where: { email: data.email }, select: { id: true } }))
    return Response.json({ status: "error", error: { code: "email_taken" } }, { status: 409, headers: noStore });
  const user = await db.$transaction(async (tx) => {
    const created = await tx.user.create({ data: { ...data, passwordHash: await hashPassword(password) }, select: publicUserSelect });
    await tx.auditLog.create({
      data: { actorId: guard.user.id, action: "user.created", metadata: { target_user_id: created.id, role: created.role, outcome: "success" } },
    });
    return created;
  });
  return Response.json({ user }, { status: 201, headers: noStore });
}
