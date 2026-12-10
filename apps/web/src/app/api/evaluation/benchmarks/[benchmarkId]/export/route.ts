import { requireApi } from "@/lib/auth/server";
import { errorResponse } from "@/lib/claims/errors";
import { exportBenchmark } from "@/lib/evaluation/runner";

/** GET ?format=json|csv: reproducible benchmark report download (audited as benchmark.exported). */
export async function GET(req: Request, { params }: RouteContext<"/api/evaluation/benchmarks/[benchmarkId]/export">) {
  const guard = await requireApi("evaluation:run", req);
  if (guard.response) return guard.response;
  try {
    const format = new URL(req.url).searchParams.get("format") === "csv" ? "csv" : "json";
    const file = await exportBenchmark(guard.user, (await params).benchmarkId, format);
    return new Response(file.body, {
      headers: { "Content-Type": file.type, "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
