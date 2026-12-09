import { readFile } from "node:fs/promises";
import path from "node:path";
import cases from "../../../../../../data/synthetic-dataset/claims.json";
import { mockFixture } from "@/lib/ai/fixtures";
import { configuredMode } from "@/lib/ai/config";
import { accessError, routeError } from "@/lib/ai/http";
import { getPrisma } from "@/lib/prisma";
import { claimSchema, parseJob } from "@/lib/ai/validation";
import type { Workspace, Row } from "@/features/workspace/model";
export async function GET(req: Request) {
  const mode = configuredMode(process.env);
  const stored =
    mode === "live" ||
    new URL(req.url).searchParams.get("source") === "database";
  try {
    let data: Workspace;
    if (!stored) {
      const rows = await Promise.all(
        cases.map(async (c) => {
          const claim = claimSchema.parse(c);
          const originals = c.attachments.map((p) => p.split("/").pop()!);
          return {
            claim,
            status: "done",
            updated: c.incident.date,
            history: [],
            originals,
            result: mockFixture(
              claim,
              await Promise.all(
                originals.map(
                  async (n) =>
                    new File(
                      [
                        new Uint8Array(
                          await readFile(
                            path.join(process.cwd(), "public/sample", n),
                          ),
                        ),
                      ],
                      n,
                      {
                        type: n.endsWith(".svg")
                          ? "image/svg+xml"
                          : "text/plain",
                      },
                    ),
                ),
              ),
            ),
          };
        }),
      );
      data = { rows, source: "fixtures", mode, audit: [] };
    } else {
      const denied = accessError(req);
      if (denied) return denied;
      const db = getPrisma();
      const [claims, logs] = await Promise.all([
        db.claim.findMany({
          include: {
            analysisRuns: {
              orderBy: { createdAt: "desc" },
              include: {
                reviews: {
                  orderBy: { createdAt: "desc" },
                  take: 1,
                  include: { reviewer: { select: { name: true } } },
                },
              },
            },
          },
          orderBy: { updatedAt: "desc" },
        }),
        db.auditLog.findMany({
          include: { claim: true, actor: true },
          orderBy: { createdAt: "desc" },
          take: 200,
        }),
      ]);
      const rows: Row[] = claims.map((c) => {
        const run = c.analysisRuns[0],
          job =
            run?.externalJobId && run.jobSnapshot
              ? parseJob(run.jobSnapshot, run.externalJobId)
              : null;
        return {
          claim: run?.originalClaim
            ? claimSchema.parse(run.originalClaim)
            : {
                claim_id: c.reference,
                policy_id: c.policyReference,
                incident: {
                  type: "Unspecified",
                  date: c.incidentDate.toISOString().slice(0, 10),
                  description: c.description,
                },
                estimated_amount_eur: c.estimatedAmountEur?.toNumber(),
              },
          result: job?.result ?? null,
          status: job?.status ?? run?.status ?? c.status,
          updated: (
            run?.finishedAt ??
            run?.createdAt ??
            c.updatedAt
          ).toISOString(),
          jobId: run?.externalJobId,
          progress: job?.progress,
          failure: job?.error?.message ?? run?.errorCode,
          review: run?.reviews[0]
            ? {
                decision: run.reviews[0].decision,
                date: run.reviews[0].createdAt.toISOString(),
                reviewer: run.reviews[0].reviewer.name,
              }
            : undefined,
          history: c.analysisRuns.map((a) => ({
            status: a.status,
            date: a.createdAt.toISOString(),
          })),
        };
      });
      data = {
        rows,
        mode,
        source: "database",
        audit: logs.map((l) => ({
          date: l.createdAt.toISOString(),
          actor: l.actor?.name ?? "System",
          action: l.action,
          claim: l.claim?.reference ?? "—",
          details: JSON.stringify(l.metadata),
        })),
      };
    }
    return Response.json(data, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return routeError(e);
  }
}
