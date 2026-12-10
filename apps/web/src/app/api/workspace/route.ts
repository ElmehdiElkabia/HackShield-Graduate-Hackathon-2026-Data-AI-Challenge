import { readFile } from "node:fs/promises";
import path from "node:path";
import cases from "../../../../../../data/synthetic-dataset/claims.json";
import { mockFixture } from "@/lib/ai/fixtures";
import { configuredMode } from "@/lib/ai/config";
import { routeError } from "@/lib/ai/http";
import { requireApi } from "@/lib/auth/server";
import { can } from "@/lib/auth/permissions";
import { getPrisma } from "@/lib/prisma";
import { claimSchema } from "@/lib/ai/validation";
import { safeMetadata } from "@/lib/auth/audit";
import { loadRows } from "@/lib/claims/service";
import type { Workspace } from "@/features/workspace/model";
/**
 * Rows for the review, fraud, evidence and audit workspaces, always from PostgreSQL and limited to
 * claims the user may access. `scope=fixtures` serves the four official synthetic scenarios computed
 * by the web mock; only the evaluation page uses it and labels it as fixtures, never as live results.
 */
const scopes: Record<string, Record<string, unknown>> = {
  review: { OR: [{ reviewRoute: { in: ["HUMAN_REVIEW", "FRAUD_REVIEW"] } }, { queue: { not: null } }] },
  fraud: { OR: [{ reviewRoute: "FRAUD_REVIEW" }, { queue: "FRAUD_REVIEW" }] },
  evidence: { coverageDecision: { not: null } },
  all: {},
};
const LIMIT = 200;

export async function GET(req: Request) {
  const guard = await requireApi("claims:read", req);
  if (guard.response) return guard.response;
  const { user } = guard;
  const mode = configuredMode(process.env);
  const scope = new URL(req.url).searchParams.get("scope") ?? "all";
  try {
    let data: Workspace;
    if (scope === "fixtures") {
      const rows = await Promise.all(
        cases.map(async (c) => {
          const claim = claimSchema.parse(c);
          const originals = c.attachments.map((p) => p.split("/").pop()!);
          const files = await Promise.all(
            originals.map(
              async (n) =>
                new File([new Uint8Array(await readFile(path.join(process.cwd(), "public/sample", n)))], n, {
                  type: n.endsWith(".svg") ? "image/svg+xml" : "text/plain",
                }),
            ),
          );
          return { claim, status: "done", updated: c.incident.date, history: [], originals, synthetic: true, result: mockFixture(claim, files) };
        }),
      );
      data = { rows, source: "fixtures", mode, audit: [] };
    } else if (scope === "audit") {
      if (!can(user.role, "audit:read")) return Response.json({ status: "error", error: { code: "forbidden" } }, { status: 403 });
      const logs = await getPrisma().auditLog.findMany({
        include: { claim: { select: { reference: true } }, actor: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: LIMIT,
      });
      data = {
        rows: [],
        mode,
        source: "database",
        audit: logs.map((l) => ({
          date: l.createdAt.toISOString(),
          actor: l.actor?.name ?? "System",
          action: l.action,
          claim: l.claim?.reference ?? "—",
          details: JSON.stringify(l.metadata ? safeMetadata(l.metadata as Record<string, unknown>) : {}),
        })),
      };
    } else {
      if (!Object.hasOwn(scopes, scope)) return Response.json({ status: "error", error: { code: "invalid_input", field: "scope" } }, { status: 422 });
      data = { rows: await loadRows(user, scopes[scope], LIMIT), mode, source: "database", audit: [] };
    }
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return routeError(e);
  }
}
