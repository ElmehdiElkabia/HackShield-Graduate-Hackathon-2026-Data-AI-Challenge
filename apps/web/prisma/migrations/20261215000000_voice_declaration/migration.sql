-- Voice Declaration intake (Task 17): a fourth intake method and the transcript record kept
-- apart from ClaimFile. Additive only: no existing row or column changes.
-- AlterEnum
ALTER TYPE "IntakeMethod" ADD VALUE 'VOICE';

-- CreateTable
CREATE TABLE "VoiceDeclaration" (
    "id" UUID NOT NULL,
    "claimId" UUID,
    "createdById" UUID NOT NULL,
    "transcript" TEXT NOT NULL,
    "language" TEXT,
    "producedBy" TEXT NOT NULL,
    "fixture" BOOLEAN NOT NULL,
    "extraction" JSONB NOT NULL,
    "audioMime" TEXT NOT NULL,
    "audioBytes" INTEGER NOT NULL,
    "audioSha256" CHAR(64) NOT NULL,
    "audioKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoiceDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceDeclaration_claimId_key" ON "VoiceDeclaration"("claimId");

-- CreateIndex
CREATE INDEX "VoiceDeclaration_createdById_createdAt_idx" ON "VoiceDeclaration"("createdById", "createdAt");

-- AddForeignKey
ALTER TABLE "VoiceDeclaration" ADD CONSTRAINT "VoiceDeclaration_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceDeclaration" ADD CONSTRAINT "VoiceDeclaration_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

