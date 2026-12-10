-- Task 12: evaluation laboratory, stress tests and review revisions. Additive only: new tables,
-- two columns with defaults (existing claims become WORKSPACE claims, existing reviews revision 0).

CREATE TYPE "ClaimPurpose" AS ENUM ('WORKSPACE', 'EVALUATION', 'STRESS_TEST');

CREATE TYPE "DatasetSplit" AS ENUM ('OFFICIAL_DEVELOPMENT', 'ADDITIONAL_DEVELOPMENT', 'HELD_OUT');

CREATE TYPE "BenchmarkStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

CREATE TYPE "EngineProvenance" AS ENUM ('MOCK', 'UNKNOWN', 'LIVE_CONFIRMED');

CREATE TYPE "CaseRunStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

ALTER TABLE "Claim" ADD COLUMN     "purpose" "ClaimPurpose" NOT NULL DEFAULT 'WORKSPACE';

ALTER TABLE "ReviewTask" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ReviewTaskRevision" (
    "id" UUID NOT NULL,
    "reviewTaskId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" "ReviewTaskStatus" NOT NULL,
    "humanDecision" "HumanDecision",
    "justification" TEXT,
    "evidenceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clauseIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "completedById" UUID,
    "completedAt" TIMESTAMPTZ(3),
    "letterStatus" "LetterReviewStatus" NOT NULL,
    "reviewedLetter" TEXT,
    "letterReviewedById" UUID,
    "letterReviewedAt" TIMESTAMPTZ(3),
    "reopenedById" UUID NOT NULL,
    "reopenReason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewTaskRevision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EvaluationDataset" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "split" "DatasetSplit" NOT NULL,
    "origin" TEXT NOT NULL,
    "description" TEXT,
    "contentSha256" CHAR(64) NOT NULL,
    "caseCount" INTEGER NOT NULL,
    "cases" JSONB NOT NULL,
    "labels" JSONB NOT NULL,
    "importedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationDataset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BenchmarkRun" (
    "id" UUID NOT NULL,
    "datasetId" UUID NOT NULL,
    "status" "BenchmarkStatus" NOT NULL DEFAULT 'QUEUED',
    "provenance" "EngineProvenance" NOT NULL,
    "engineMode" TEXT NOT NULL,
    "engineConfig" JSONB NOT NULL,
    "appVersion" TEXT,
    "modelVersion" TEXT,
    "caseIds" TEXT[],
    "concurrency" INTEGER NOT NULL,
    "metrics" JSONB,
    "errorDetails" JSONB,
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "heartbeatAt" TIMESTAMPTZ(3),
    "durationMs" INTEGER,

    CONSTRAINT "BenchmarkRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BenchmarkCaseResult" (
    "id" UUID NOT NULL,
    "benchmarkRunId" UUID NOT NULL,
    "caseId" TEXT NOT NULL,
    "status" "CaseRunStatus" NOT NULL DEFAULT 'PENDING',
    "claimId" UUID,
    "claimReference" TEXT,
    "analysisRunId" UUID,
    "expected" JSONB NOT NULL,
    "outcome" JSONB,
    "wallMs" INTEGER,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BenchmarkCaseResult_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StressTestRun" (
    "id" UUID NOT NULL,
    "datasetId" UUID NOT NULL,
    "baseCaseId" TEXT NOT NULL,
    "perturbation" TEXT NOT NULL,
    "parameters" JSONB NOT NULL,
    "modifiedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "changedAttachments" JSONB NOT NULL,
    "expectedBehavior" TEXT,
    "status" "BenchmarkStatus" NOT NULL DEFAULT 'QUEUED',
    "provenance" "EngineProvenance" NOT NULL,
    "engineMode" TEXT NOT NULL,
    "baselineClaimId" UUID,
    "baselineAnalysisRunId" UUID,
    "perturbedClaimId" UUID,
    "perturbedAnalysisRunId" UUID,
    "comparison" JSONB,
    "errorDetails" JSONB,
    "startedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StressTestRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReviewTaskRevision_reviewTaskId_revision_key" ON "ReviewTaskRevision"("reviewTaskId", "revision");

CREATE UNIQUE INDEX "EvaluationDataset_key_version_key" ON "EvaluationDataset"("key", "version");

CREATE INDEX "BenchmarkRun_createdAt_idx" ON "BenchmarkRun"("createdAt");

CREATE INDEX "BenchmarkRun_status_idx" ON "BenchmarkRun"("status");

CREATE INDEX "BenchmarkCaseResult_analysisRunId_idx" ON "BenchmarkCaseResult"("analysisRunId");

CREATE UNIQUE INDEX "BenchmarkCaseResult_benchmarkRunId_caseId_key" ON "BenchmarkCaseResult"("benchmarkRunId", "caseId");

CREATE INDEX "StressTestRun_createdAt_idx" ON "StressTestRun"("createdAt");

CREATE INDEX "Claim_purpose_idx" ON "Claim"("purpose");

ALTER TABLE "ReviewTaskRevision" ADD CONSTRAINT "ReviewTaskRevision_reviewTaskId_fkey" FOREIGN KEY ("reviewTaskId") REFERENCES "ReviewTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ReviewTaskRevision" ADD CONSTRAINT "ReviewTaskRevision_reopenedById_fkey" FOREIGN KEY ("reopenedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EvaluationDataset" ADD CONSTRAINT "EvaluationDataset_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BenchmarkRun" ADD CONSTRAINT "BenchmarkRun_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "EvaluationDataset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BenchmarkRun" ADD CONSTRAINT "BenchmarkRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BenchmarkCaseResult" ADD CONSTRAINT "BenchmarkCaseResult_benchmarkRunId_fkey" FOREIGN KEY ("benchmarkRunId") REFERENCES "BenchmarkRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BenchmarkCaseResult" ADD CONSTRAINT "BenchmarkCaseResult_analysisRunId_fkey" FOREIGN KEY ("analysisRunId") REFERENCES "AnalysisRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StressTestRun" ADD CONSTRAINT "StressTestRun_baselineAnalysisRunId_fkey" FOREIGN KEY ("baselineAnalysisRunId") REFERENCES "AnalysisRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StressTestRun" ADD CONSTRAINT "StressTestRun_perturbedAnalysisRunId_fkey" FOREIGN KEY ("perturbedAnalysisRunId") REFERENCES "AnalysisRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StressTestRun" ADD CONSTRAINT "StressTestRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- At most one benchmark may be queued or running at a time (duplicate-execution guard).
CREATE UNIQUE INDEX "BenchmarkRun_one_active" ON "BenchmarkRun" ((true)) WHERE "status" IN ('QUEUED', 'RUNNING');

-- Review revisions are history: never updated or deleted.
CREATE FUNCTION "review_revision_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ReviewTaskRevision is append-only';
END $$;
CREATE TRIGGER "ReviewTaskRevision_append_only"
  BEFORE UPDATE OR DELETE ON "ReviewTaskRevision"
  FOR EACH ROW EXECUTE FUNCTION "review_revision_append_only"();
