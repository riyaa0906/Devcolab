-- DropIndex
DROP INDEX "SessionMember_userId_idx";

-- AlterTable
ALTER TABLE "SessionMember" ADD COLUMN     "revokedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CodeFile" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ReviewSession_updatedAt_id_idx" ON "ReviewSession"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "SessionMember_userId_revokedAt_idx" ON "SessionMember"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "CodeFile_sessionId_archivedAt_idx" ON "CodeFile"("sessionId", "archivedAt");
