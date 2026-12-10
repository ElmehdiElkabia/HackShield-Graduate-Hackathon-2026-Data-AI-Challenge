BEGIN;
CREATE TYPE "PolicySource" AS ENUM ('CATALOG', 'SAMPLE_DECLARATION', 'HISTORICAL_REFERENCE');
CREATE TYPE "IntakeMethod" AS ENUM ('MANUAL', 'IMPORT', 'SAMPLE');
CREATE TABLE "Policy" (
  "id" TEXT PRIMARY KEY,
  "source" "PolicySource" NOT NULL,
  "product" TEXT,
  "effectiveFrom" DATE,
  "effectiveTo" DATE,
  "coverage" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "deductibleEur" DECIMAL(12,2)
);
-- Keep every existing reference valid, including historical policies outside the supplied catalog.
LOCK TABLE "Claim" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO "Policy" ("id", "source")
SELECT DISTINCT "policyReference", 'HISTORICAL_REFERENCE'::"PolicySource" FROM "Claim";
ALTER TABLE "Claim"
  ADD COLUMN "intakeMethod" "IntakeMethod",
  ADD COLUMN "sourceReference" TEXT,
  ADD COLUMN "attachmentReferences" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD CONSTRAINT "Claim_policyReference_fkey" FOREIGN KEY ("policyReference") REFERENCES "Policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Claim_sourceReference_idx" ON "Claim"("sourceReference");
COMMIT;
