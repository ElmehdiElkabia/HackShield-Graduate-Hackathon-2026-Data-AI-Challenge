import { connection } from "next/server";
import { getAiClient } from "@/lib/ai";
import { configuredMode } from "@/lib/ai/config";
import { requireApi } from "@/lib/auth/server";

export async function GET() {
  await connection();
  const guard = await requireApi();
  if (guard.response) return guard.response;
  const mode = configuredMode(process.env);
  const headers = { "Cache-Control": "no-store" };

  try {
    await getAiClient().healthCheck();
    return Response.json({ mode, available: true, status: "healthy" }, { headers });
  } catch {
    return Response.json(
      { mode, available: false, status: mode === "unconfigured" ? "unconfigured" : "unavailable" },
      { status: 503, headers },
    );
  }
}
