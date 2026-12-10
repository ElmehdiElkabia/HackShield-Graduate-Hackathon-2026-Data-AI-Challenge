-- CreateEnum
CREATE TYPE "ClaimFileStatus" AS ENUM ('STORED', 'REMOVED', 'METADATA_ONLY');

-- CreateEnum
CREATE TYPE "FileOrigin" AS ENUM ('UPLOAD', 'SAMPLE');

-- AlterEnum
ALTER TYPE "ClaimFileType" ADD VALUE 'TEXT';

-- AlterTable
ALTER TABLE "ClaimFile" ADD COLUMN     "extension" TEXT,
ADD COLUMN     "height" INTEGER,
ADD COLUMN     "origin" "FileOrigin",
ADD COLUMN     "removedAt" TIMESTAMPTZ(3),
ADD COLUMN     "removedById" UUID,
ADD COLUMN     "sha256" CHAR(64),
ADD COLUMN     "sizeBytes" INTEGER,
-- Rows recorded before this migration have no persisted bytes.
ADD COLUMN     "status" "ClaimFileStatus" NOT NULL DEFAULT 'METADATA_ONLY',
ADD COLUMN     "uploadedById" UUID,
ADD COLUMN     "width" INTEGER;

-- CreateIndex
CREATE INDEX "ClaimFile_claimId_status_idx" ON "ClaimFile"("claimId", "status");

-- AddForeignKey
ALTER TABLE "ClaimFile" ADD CONSTRAINT "ClaimFile_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimFile" ADD CONSTRAINT "ClaimFile_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "ClaimFile" ALTER COLUMN "status" SET DEFAULT 'STORED';

-- Integrity rules the application relies on.
ALTER TABLE "ClaimFile"
  ADD CONSTRAINT "ClaimFile_size_bounds" CHECK ("sizeBytes" IS NULL OR ("sizeBytes" > 0 AND "sizeBytes" <= 10485760)),
  ADD CONSTRAINT "ClaimFile_sha256_hex" CHECK ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "ClaimFile_stored_complete" CHECK ("status" <> 'STORED' OR ("sha256" IS NOT NULL AND "sizeBytes" IS NOT NULL AND "uploadedById" IS NOT NULL)),
  ADD CONSTRAINT "ClaimFile_removal_consistent" CHECK (("status" = 'REMOVED') = ("removedAt" IS NOT NULL));
