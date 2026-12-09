ALTER TABLE "AnalysisRun"
  ADD COLUMN "externalJobId" TEXT,
  ADD COLUMN "submissionKey" TEXT,
  ADD COLUMN "originalClaim" JSONB,
  ADD COLUMN "fileManifest" JSONB,
  ADD COLUMN "engineMode" TEXT,
  ADD COLUMN "jobSnapshot" JSONB,
  ADD COLUMN "acknowledgement" JSONB;
CREATE UNIQUE INDEX "AnalysisRun_externalJobId_key" ON "AnalysisRun"("externalJobId");
CREATE UNIQUE INDEX "AnalysisRun_submissionKey_key" ON "AnalysisRun"("submissionKey");
