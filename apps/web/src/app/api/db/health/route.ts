import { connection } from "next/server";
import { getPrisma } from "@/lib/prisma";

export async function GET() {
  await connection();
  const headers = { "Cache-Control": "no-store" };

  try {
    await getPrisma().$queryRaw`SELECT 1`;
    return Response.json({ status: "ok" }, { headers });
  } catch {
    return Response.json(
      { status: "unavailable" },
      { status: 503, headers },
    );
  }
}
