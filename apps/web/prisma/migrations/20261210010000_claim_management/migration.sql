-- CreateEnum
CREATE TYPE "CoverageDecision" AS ENUM ('COVERED', 'NOT_COVERED', 'UNDETERMINED');

-- CreateEnum
CREATE TYPE "ReviewRoute" AS ENUM ('AUTOMATIC', 'HUMAN_REVIEW', 'FRAUD_REVIEW');

-- CreateEnum
CREATE TYPE "FraudRisk" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'UNKNOWN');

-- AlterTable
ALTER TABLE "AnalysisRun" ADD COLUMN     "latencyMs" INTEGER;

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "archivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "archivedById" UUID,
ADD COLUMN     "coverageDecision" "CoverageDecision",
ADD COLUMN     "creationKey" TEXT,
ADD COLUMN     "eligibleAmountEur" DECIMAL(12,2),
ADD COLUMN     "fraudRisk" "FraudRisk",
ADD COLUMN     "incidentType" TEXT NOT NULL DEFAULT 'unspecified',
ADD COLUMN     "reportedBy" TEXT,
ADD COLUMN     "reviewRoute" "ReviewRoute",
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "Claim_creationKey_key" ON "Claim"("creationKey");

-- CreateIndex
CREATE INDEX "Claim_archivedAt_updatedAt_idx" ON "Claim"("archivedAt", "updatedAt");

-- CreateIndex
CREATE INDEX "Claim_coverageDecision_idx" ON "Claim"("coverageDecision");

-- CreateIndex
CREATE INDEX "Claim_reviewRoute_idx" ON "Claim"("reviewRoute");

-- CreateIndex
CREATE INDEX "Claim_fraudRisk_idx" ON "Claim"("fraudRisk");

-- CreateIndex
CREATE INDEX "Claim_incidentDate_idx" ON "Claim"("incidentDate");

-- CreateIndex
CREATE INDEX "Claim_policyReference_idx" ON "Claim"("policyReference");

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_archivedById_fkey" FOREIGN KEY ("archivedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Public claim references for claims created in the application: CLM-<year>-<6 digits>.
-- Official synthetic references (CLM-SYN-###) are inserted as-is and never use this sequence.
CREATE SEQUENCE "claim_reference_seq" AS BIGINT START 1;

-- Amounts are money: never negative.
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_amounts_non_negative"
  CHECK (("estimatedAmountEur" IS NULL OR "estimatedAmountEur" >= 0) AND ("eligibleAmountEur" IS NULL OR "eligibleAmountEur" >= 0));
-- Archive actor and timestamp are recorded together.
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_archive_consistent"
  CHECK ("archivedById" IS NULL OR "archivedAt" IS NOT NULL);

-- Backfill (non-destructive): incident type and reporter from the original claim of the latest run.
UPDATE "Claim" c
SET "incidentType" = COALESCE(NULLIF(lower(r.oc->'incident'->>'type'), ''), c."incidentType"),
    "reportedBy" = COALESCE(c."reportedBy", r.oc->>'reported_by')
FROM (
  SELECT DISTINCT ON ("claimId") "claimId", "originalClaim" AS oc
  FROM "AnalysisRun" WHERE "originalClaim" IS NOT NULL
  ORDER BY "claimId", "createdAt" DESC
) r
WHERE r."claimId" = c.id;

-- Backfill latency for completed runs.
UPDATE "AnalysisRun"
SET "latencyMs" = ("jobSnapshot"->'result'->'timings_ms'->>'total')::numeric::int
WHERE status = 'SUCCEEDED' AND jsonb_typeof("jobSnapshot"::jsonb->'result'->'timings_ms'->'total') = 'number';

-- Backfill AI outcome columns from the latest completed run with a result.
UPDATE "Claim" c
SET "coverageDecision" = upper(r.res->>'decision')::"CoverageDecision",
    "reviewRoute" = upper(r.res->>'route')::"ReviewRoute",
    "fraudRisk" = upper(r.res->>'fraud_risk')::"FraudRisk",
    "eligibleAmountEur" = CASE WHEN jsonb_typeof(r.res->'eligible_amount_eur') = 'number'
                               THEN (r.res->>'eligible_amount_eur')::numeric(12,2) END
FROM (
  SELECT DISTINCT ON ("claimId") "claimId", "jobSnapshot"::jsonb->'result' AS res
  FROM "AnalysisRun"
  WHERE status = 'SUCCEEDED' AND jsonb_typeof("jobSnapshot"::jsonb->'result') = 'object'
  ORDER BY "claimId", "finishedAt" DESC NULLS LAST, "createdAt" DESC
) r
WHERE r."claimId" = c.id
  AND r.res->>'decision' IN ('covered', 'not_covered', 'undetermined')
  AND r.res->>'route' IN ('automatic', 'human_review', 'fraud_review')
  AND r.res->>'fraud_risk' IN ('low', 'medium', 'high', 'unknown');

-- Backfill processing status from the latest run (claims without runs stay RECEIVED).
UPDATE "Claim" c
SET status = CASE r.status
    WHEN 'QUEUED' THEN 'QUEUED'::"ClaimStatus"
    WHEN 'RUNNING' THEN 'ANALYZING'::"ClaimStatus"
    WHEN 'FAILED' THEN 'FAILED'::"ClaimStatus"
    WHEN 'SUCCEEDED' THEN CASE
      WHEN c."reviewRoute" IS NULL OR c."reviewRoute" = 'AUTOMATIC' OR c."decisionStatus" <> 'PENDING' THEN 'COMPLETED'::"ClaimStatus"
      ELSE 'AWAITING_REVIEW'::"ClaimStatus" END
  END
FROM (
  SELECT DISTINCT ON ("claimId") "claimId", status
  FROM "AnalysisRun" ORDER BY "claimId", "createdAt" DESC
) r
WHERE r."claimId" = c.id AND c.status = 'RECEIVED';
