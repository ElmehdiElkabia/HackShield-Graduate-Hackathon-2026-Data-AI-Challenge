import "../root-env.mjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { seedPolicies } from "./seed-policies.mts";
import sample from "../../../data/sample-claim/claim.json" with { type: "json" };
import evidenceStore from "../../../data/sample-claim/expected-evidence-store.json" with { type: "json" };
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "../src/generated/prisma/client.ts";
import { getStorage, isStorageKey, storageKey } from "../src/lib/files/storage.ts";
import { detectFile } from "../src/lib/files/detect.ts";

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
        // reviewed, and can never sign in. The designated administrator comes from seed-dev-users.mts.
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

  const { id: claimId } = await prisma.claim.findUniqueOrThrow({ where: { reference: sample.claim_id }, select: { id: true } });
  const { id: uploaderId } = await prisma.user.findUniqueOrThrow({ where: { email: reviewerEmail }, select: { id: true } });
  const files = await seedFiles(claimId, uploaderId);
  console.log(`Seeded demo claim ${sample.claim_id} (${files.stored} file(s) stored, ${files.repaired} repaired, ${files.unchanged} unchanged).`);
}

/**
 * Stores the sample dossier's files in private evidence storage (FILE_STORAGE_ROOT) under
 * server-generated keys, with the same metadata a real upload gets. Rows written by earlier
 * versions of this seed (repository paths as storage keys) keep their IDs and are repaired in place.
 * The uploader is the seed's historical demo reviewer: stored files must name who added them.
 */
async function seedFiles(claimId: string, uploaderId: string) {
  const storage = getStorage();
  const counts = { stored: 0, repaired: 0, unchanged: 0 };
  const entries = [
    { name: "claim.json", form: true },
    ...sample.attachments.map(({ path }) => ({ name: path, form: false })),
  ];
  for (const { name, form } of entries) {
    const bytes = new Uint8Array(await readFile(new URL(`../../../data/sample-claim/${name}`, import.meta.url)));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const meta = form
      ? { type: "FORM" as const, contentType: "application/json", extension: "json", width: null, height: null }
      : (() => {
          const d = detectFile(name, bytes);
          return { type: d.kind, contentType: d.mime, extension: d.extension, width: d.width ?? null, height: d.height ?? null };
        })();
    const existing = await prisma.claimFile.findFirst({ where: { claimId, fileName: name }, orderBy: { createdAt: "asc" } });
    if (existing && isStorageKey(existing.storageKey) && existing.sha256 === sha256 && (await storage.exists(existing.storageKey))) {
      counts.unchanged++;
      continue;
    }
    const id = existing?.id ?? randomUUID();
    const key = storageKey(claimId, id);
    if (!(await storage.exists(key))) await storage.put(key, bytes);
    const data = { ...meta, storageKey: key, sizeBytes: bytes.length, sha256, status: "STORED" as const, origin: "SAMPLE" as const, uploadedById: uploaderId };
    if (existing) {
      await prisma.claimFile.update({ where: { id }, data });
      counts.repaired++;
    } else {
      await prisma.claimFile.create({ data: { id, claimId, fileName: name, ...data } });
      counts.stored++;
    }
  }
  return counts;
}

try {
  await seed();
} finally {
  await prisma.$disconnect();
}
