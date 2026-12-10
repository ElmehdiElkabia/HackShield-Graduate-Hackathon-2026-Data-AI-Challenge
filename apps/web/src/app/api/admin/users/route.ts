import { getPrisma } from "@/lib/prisma";
import { requireApi } from "@/lib/auth/server";
import { publicUserSelect } from "@/lib/auth/users";

const noStore = { "Cache-Control": "no-store" };

/**
 * Accounts, including retired ones kept for traceability. There is no account creation endpoint:
 * the single administrator is provisioned by the development seed, and there is no registration.
 */
export async function GET(req: Request) {
  const guard = await requireApi("users:manage", req);
  if (guard.response) return guard.response;
  const users = await getPrisma().user.findMany({ select: publicUserSelect, orderBy: [{ active: "desc" }, { name: "asc" }] });
  return Response.json({ users }, { headers: noStore });
}
