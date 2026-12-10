import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { seedPolicies } from "./seed-policies.mts";
import sample from "../../../data/sample-claim/claim.json" with { type: "json" };
import evidenceStore from "../../../data/sample-claim/expected-evidence-store.json" with { type: "json" };
import { PrismaClient } from "../src/generated/prisma/client.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const declaredAt = new Date(sample.declared_at);
const reviewerEmail = "handler@example.invalid";
const failedRunId = "e1d6352b-c877-4c01-a58a-583c8f93ef08";
const successfulRunId = "12dcb794-41d8-4316-aacf-670be9fadd38";

async function seed() {
  await seedPolicies(prisma);
  await prisma.$transaction(async (tx) => {
    await tx.user.createMany({
      data: [
        // Historical reviewer of the seeded evaluation record. No role and inactive: it identifies who
        // reviewed, and can never sign in. The designated administrator comes from seed:dev-users.
        { email: reviewerEmail, name: "Demo Reviewer (historical)", role: null, retiredRole: "CLAIM_HANDLER", active: false },
      ],
      skipDuplicates: true,
    });

    const reviewer = await tx.user.findUniqueOrThrow({ where: { email: reviewerEmail } });
    const claim = await tx.claim.upsert({
      where: { reference: sample.claim_id },
      update: {},
      create: {
        reference: sample.claim_id,
        domain: sample.domain,
        policyReference: sample.policy.policy_id,
        declaredAt,
        incidentDate: new Date(sample.incident.date),
        incidentLocation: sample.incident.location,
        description: sample.incident.description,
        estimatedAmountEur: sample.incident.estimated_amount_eur,
        status: "COMPLETED",
        decisionStatus: "APPROVED",
      },
    });

    await tx.claimFile.createMany({
      data: [
        {
          claimId: claim.id,
          type: "FORM",
          fileName: "claim.json",
          storageKey: "data/sample-claim/claim.json",
          contentType: "application/json",
        },
        ...sample.attachments.map(({ type, path }) => ({
          claimId: claim.id,
          type: type === "image" ? "IMAGE" as const : "PDF" as const,
          fileName: path,
          storageKey: `data/sample-claim/${path}`,
          contentType: type === "image" ? "image/svg+xml" : "text/plain",
        })),
      ],
      skipDuplicates: true,
    });

    await tx.analysisRun.createMany({
      data: [
        {
          id: failedRunId,
          claimId: claim.id,
          engineMode: "synthetic-fixture",
          status: "FAILED",
          errorCode: "extraction_failed",
          createdAt: declaredAt,
          startedAt: declaredAt,
          finishedAt: new Date("2026-11-18T09:31:00Z"),
        },
        {
          id: successfulRunId,
          claimId: claim.id,
          engineMode: "synthetic-fixture",
          status: "SUCCEEDED",
          evidenceStore,
          createdAt: new Date("2026-11-18T09:32:00Z"),
          startedAt: new Date("2026-11-18T09:32:00Z"),
          finishedAt: new Date("2026-11-18T09:33:00Z"),
        },
      ],
      skipDuplicates: true,
    });

    const reviewedAt = new Date("2026-11-18T09:40:00Z");

    await tx.review.createMany({
      data: [{
        id: "a67f22c7-ea06-4b21-88c7-024c98c74b5f",
        claimId: claim.id,
        analysisRunId: successfulRunId,
        reviewerId: reviewer.id,
        decision: "APPROVE",
        rationale: "Demo approval based on ev-policy-collision-coverage and ev-pdf-estimate-amount.",
        createdAt: reviewedAt,
      }],
      skipDuplicates: true,
    });

    await tx.auditLog.createMany({
      data: [{
        id: "1dd22e59-78f4-4f22-8f92-c126861cda21",
        claimId: claim.id,
        actorId: reviewer.id,
        action: "review.recorded",
        metadata: { source: "synthetic_seed", decision: "APPROVE" },
        createdAt: reviewedAt,
      }],
      skipDuplicates: true,
    });
  });

  console.log(`Seeded demo claim ${sample.claim_id}.`);
}

try {
  await seed();
} finally {
  await prisma.$disconnect();
}
