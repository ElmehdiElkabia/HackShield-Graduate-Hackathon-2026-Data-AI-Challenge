-- CreateEnum
CREATE TYPE "ReviewType" AS ENUM ('HUMAN', 'FRAUD');

-- CreateEnum
CREATE TYPE "ReviewTaskStatus" AS ENUM ('IN_PROGRESS', 'EVIDENCE_REQUESTED', 'ESCALATED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "HumanDecision" AS ENUM ('CONFIRM_COVERAGE', 'DECLINE_COVERAGE', 'UNDETERMINED');

-- CreateEnum
CREATE TYPE "AssertionVerdict" AS ENUM ('SUPPORTED', 'UNSUPPORTED', 'INSUFFICIENT_EVIDENCE');

-- CreateEnum
CREATE TYPE "AnnotationCategory" AS ENUM ('OBSERVATION', 'CLARIFICATION', 'CONCERN', 'CONTRADICTION', 'MISSING_INFORMATION');

-- CreateEnum
CREATE TYPE "AnnotationTarget" AS ENUM ('EVIDENCE', 'CONSISTENCY_ISSUE', 'FRAUD_SIGNAL', 'COMPARISON');

-- CreateEnum
CREATE TYPE "LetterReviewStatus" AS ENUM ('NOT_REVIEWED', 'REQUIRES_REVISION', 'REVIEWED');

-- AlterEnum
ALTER TYPE "ReviewDecision" ADD VALUE 'KEEP_UNDETERMINED';

-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "reviewTaskId" UUID;

-- CreateTable
CREATE TABLE "ReviewTask" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "analysisRunId" UUID NOT NULL,
    "type" "ReviewType" NOT NULL,
    "status" "ReviewTaskStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "aiDecision" TEXT NOT NULL,
    "humanDecision" "HumanDecision",
    "justification" TEXT,
    "evidenceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clauseIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startedById" UUID NOT NULL,
    "completedById" UUID,
    "letterStatus" "LetterReviewStatus" NOT NULL DEFAULT 'NOT_REVIEWED',
    "reviewedLetter" TEXT,
    "letterReviewedById" UUID,
    "letterReviewedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReviewTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssertionReview" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "analysisRunId" UUID NOT NULL,
    "assertionIndex" INTEGER NOT NULL,
    "statementSha256" CHAR(64) NOT NULL,
    "reviewerId" UUID NOT NULL,
    "verdict" "AssertionVerdict" NOT NULL,
    "justification" TEXT,
    "evidenceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "revisesId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssertionReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceAnnotation" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "analysisRunId" UUID NOT NULL,
    "targetType" "AnnotationTarget" NOT NULL,
    "target" TEXT NOT NULL,
    "category" "AnnotationCategory" NOT NULL,
    "body" TEXT NOT NULL,
    "authorId" UUID NOT NULL,
    "updatedById" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EvidenceAnnotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceAnnotationRevision" (
    "id" UUID NOT NULL,
    "annotationId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "category" "AnnotationCategory" NOT NULL,
    "body" TEXT NOT NULL,
    "editedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvidenceAnnotationRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewTask_claimId_createdAt_idx" ON "ReviewTask"("claimId", "createdAt");

-- CreateIndex
CREATE INDEX "ReviewTask_status_idx" ON "ReviewTask"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewTask_analysisRunId_type_key" ON "ReviewTask"("analysisRunId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "AssertionReview_revisesId_key" ON "AssertionReview"("revisesId");

-- CreateIndex
CREATE INDEX "AssertionReview_analysisRunId_assertionIndex_createdAt_idx" ON "AssertionReview"("analysisRunId", "assertionIndex", "createdAt");

-- CreateIndex
CREATE INDEX "AssertionReview_claimId_idx" ON "AssertionReview"("claimId");

-- CreateIndex
CREATE INDEX "EvidenceAnnotation_analysisRunId_target_idx" ON "EvidenceAnnotation"("analysisRunId", "target");

-- CreateIndex
CREATE INDEX "EvidenceAnnotation_claimId_idx" ON "EvidenceAnnotation"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "EvidenceAnnotationRevision_annotationId_version_key" ON "EvidenceAnnotationRevision"("annotationId", "version");

-- CreateIndex
CREATE INDEX "Review_reviewTaskId_idx" ON "Review"("reviewTaskId");

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_reviewTaskId_fkey" FOREIGN KEY ("reviewTaskId") REFERENCES "ReviewTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_claimId_analysisRunId_fkey" FOREIGN KEY ("claimId", "analysisRunId") REFERENCES "AnalysisRun"("claimId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_letterReviewedById_fkey" FOREIGN KEY ("letterReviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_claimId_analysisRunId_fkey" FOREIGN KEY ("claimId", "analysisRunId") REFERENCES "AnalysisRun"("claimId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_revisesId_fkey" FOREIGN KEY ("revisesId") REFERENCES "AssertionReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceAnnotation" ADD CONSTRAINT "EvidenceAnnotation_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceAnnotation" ADD CONSTRAINT "EvidenceAnnotation_claimId_analysisRunId_fkey" FOREIGN KEY ("claimId", "analysisRunId") REFERENCES "AnalysisRun"("claimId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceAnnotation" ADD CONSTRAINT "EvidenceAnnotation_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceAnnotation" ADD CONSTRAINT "EvidenceAnnotation_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceAnnotationRevision" ADD CONSTRAINT "EvidenceAnnotationRevision_annotationId_fkey" FOREIGN KEY ("annotationId") REFERENCES "EvidenceAnnotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Integrity rules enforced by the database as well as the service.
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_index_check" CHECK ("assertionIndex" >= 0);
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_sha_check" CHECK ("statementSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_justification_check"
  CHECK ("verdict" = 'SUPPORTED' OR length(btrim(coalesce("justification", ''))) >= 10);
ALTER TABLE "AssertionReview" ADD CONSTRAINT "AssertionReview_supported_evidence_check"
  CHECK ("verdict" <> 'SUPPORTED' OR cardinality("evidenceIds") > 0);
ALTER TABLE "EvidenceAnnotation" ADD CONSTRAINT "EvidenceAnnotation_body_check" CHECK (length(btrim("body")) BETWEEN 3 AND 4000);
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_completion_check"
  CHECK (("status" = 'IN_PROGRESS') = ("completedAt" IS NULL) AND ("completedAt" IS NULL) = ("completedById" IS NULL));
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_justification_check"
  CHECK ("status" = 'IN_PROGRESS' OR length(btrim(coalesce("justification", ''))) >= 10);
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_decision_check"
  CHECK ("humanDecision" IS NULL OR "status" = 'COMPLETED');
