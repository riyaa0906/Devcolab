-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('REVIEWER', 'VIEWER');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgentStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgentType" AS ENUM ('BUG_DETECTION', 'SECURITY_ANALYSIS', 'CODE_QUALITY', 'TEST_GENERATION');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSession" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" UUID NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionMember" (
    "sessionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "MemberRole" NOT NULL DEFAULT 'REVIEWER',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionMember_pkey" PRIMARY KEY ("sessionId","userId")
);

-- CreateTable
CREATE TABLE "CodeFile" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodeFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FileRevision" (
    "sessionId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileRevision_pkey" PRIMARY KEY ("sessionId","fileId","version")
);

-- CreateTable
CREATE TABLE "Comment" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Comment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIReview" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'QUEUED',
    "queueJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "failureCode" VARCHAR(64),

    CONSTRAINT "AIReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIReviewFile" (
    "reviewId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "version" INTEGER NOT NULL,

    CONSTRAINT "AIReviewFile_pkey" PRIMARY KEY ("reviewId","fileId")
);

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "type" "AgentType" NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "status" "AgentStatus" NOT NULL DEFAULT 'PENDING',
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "failureCode" VARCHAR(64),

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Finding" (
    "id" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "agentRunId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "title" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "remediation" TEXT,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,

    CONSTRAINT "Finding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "ReviewSession_ownerId_status_idx" ON "ReviewSession"("ownerId", "status");

-- CreateIndex
CREATE INDEX "SessionMember_userId_idx" ON "SessionMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CodeFile_sessionId_path_key" ON "CodeFile"("sessionId", "path");

-- CreateIndex
CREATE UNIQUE INDEX "CodeFile_sessionId_id_key" ON "CodeFile"("sessionId", "id");

-- CreateIndex
CREATE INDEX "Comment_sessionId_fileId_version_startLine_idx" ON "Comment"("sessionId", "fileId", "version", "startLine");

-- CreateIndex
CREATE INDEX "Comment_sessionId_authorId_idx" ON "Comment"("sessionId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "AIReview_queueJobId_key" ON "AIReview"("queueJobId");

-- CreateIndex
CREATE INDEX "AIReview_sessionId_createdAt_idx" ON "AIReview"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "AIReview_sessionId_requestedById_idx" ON "AIReview"("sessionId", "requestedById");

-- CreateIndex
CREATE UNIQUE INDEX "AIReview_sessionId_id_key" ON "AIReview"("sessionId", "id");

-- CreateIndex
CREATE INDEX "AIReviewFile_sessionId_reviewId_idx" ON "AIReviewFile"("sessionId", "reviewId");

-- CreateIndex
CREATE INDEX "AIReviewFile_sessionId_fileId_version_idx" ON "AIReviewFile"("sessionId", "fileId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_reviewId_id_key" ON "AgentRun"("reviewId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_reviewId_type_attempt_key" ON "AgentRun"("reviewId", "type", "attempt");

-- CreateIndex
CREATE INDEX "Finding_reviewId_severity_idx" ON "Finding"("reviewId", "severity");

-- CreateIndex
CREATE INDEX "Finding_reviewId_agentRunId_idx" ON "Finding"("reviewId", "agentRunId");

-- CreateIndex
CREATE INDEX "Finding_reviewId_fileId_idx" ON "Finding"("reviewId", "fileId");

-- AddForeignKey
ALTER TABLE "ReviewSession" ADD CONSTRAINT "ReviewSession_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SessionMember" ADD CONSTRAINT "SessionMember_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ReviewSession"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SessionMember" ADD CONSTRAINT "SessionMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CodeFile" ADD CONSTRAINT "CodeFile_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ReviewSession"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "FileRevision" ADD CONSTRAINT "FileRevision_sessionId_fileId_fkey" FOREIGN KEY ("sessionId", "fileId") REFERENCES "CodeFile"("sessionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_sessionId_fileId_version_fkey" FOREIGN KEY ("sessionId", "fileId", "version") REFERENCES "FileRevision"("sessionId", "fileId", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_sessionId_authorId_fkey" FOREIGN KEY ("sessionId", "authorId") REFERENCES "SessionMember"("sessionId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AIReview" ADD CONSTRAINT "AIReview_sessionId_requestedById_fkey" FOREIGN KEY ("sessionId", "requestedById") REFERENCES "SessionMember"("sessionId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AIReviewFile" ADD CONSTRAINT "AIReviewFile_sessionId_reviewId_fkey" FOREIGN KEY ("sessionId", "reviewId") REFERENCES "AIReview"("sessionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AIReviewFile" ADD CONSTRAINT "AIReviewFile_sessionId_fileId_version_fkey" FOREIGN KEY ("sessionId", "fileId", "version") REFERENCES "FileRevision"("sessionId", "fileId", "version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "AIReview"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_reviewId_agentRunId_fkey" FOREIGN KEY ("reviewId", "agentRunId") REFERENCES "AgentRun"("reviewId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_reviewId_fileId_fkey" FOREIGN KEY ("reviewId", "fileId") REFERENCES "AIReviewFile"("reviewId", "fileId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Invariants that Prisma schema syntax cannot express.
ALTER TABLE "User"
    ADD CONSTRAINT user_normalized_email CHECK (email <> '' AND email = lower(btrim(email)) AND email !~ '[[:space:]]');

ALTER TABLE "CodeFile"
    ADD CONSTRAINT code_file_relative_path CHECK (path <> '' AND path !~ '(^/|(^|/)\.{1,2}(/|$)|//|/$)' AND position(chr(92) in path) = 0);

ALTER TABLE "FileRevision"
    ADD CONSTRAINT file_revision_positive_version CHECK (version > 0);

ALTER TABLE "Comment"
    ADD CONSTRAINT comment_line_range CHECK ("startLine" > 0 AND "endLine" >= "startLine");

ALTER TABLE "Finding"
    ADD CONSTRAINT finding_line_range CHECK ("startLine" > 0 AND "endLine" >= "startLine");

ALTER TABLE "AIReview"
    ADD CONSTRAINT ai_review_timestamp_order CHECK (
        ("startedAt" IS NULL OR "startedAt" >= "createdAt") AND
        ("completedAt" IS NULL OR "completedAt" >= coalesce("startedAt", "createdAt"))
    ),
    ADD CONSTRAINT ai_review_failure_code CHECK ("failureCode" ~ '^[A-Z][A-Z0-9_]{0,63}$');

ALTER TABLE "AgentRun"
    ADD CONSTRAINT agent_run_positive_attempt CHECK (attempt > 0),
    ADD CONSTRAINT agent_run_timestamp_order CHECK ("completedAt" IS NULL OR "startedAt" IS NULL OR "completedAt" >= "startedAt"),
    ADD CONSTRAINT agent_run_failure_code CHECK ("failureCode" ~ '^[A-Z][A-Z0-9_]{0,63}$');

CREATE FUNCTION devcolab_reject_history_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Historical revisions and review file references are append-only'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER file_revision_append_only
BEFORE UPDATE OR DELETE ON "FileRevision"
FOR EACH ROW EXECUTE FUNCTION devcolab_reject_history_change();

CREATE TRIGGER review_file_append_only
BEFORE UPDATE OR DELETE ON "AIReviewFile"
FOR EACH ROW EXECUTE FUNCTION devcolab_reject_history_change();

-- Count one-based logical lines using LF, including an empty final line.
CREATE FUNCTION devcolab_validate_line_bounds() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    line_count integer;
BEGIN
    IF TG_TABLE_NAME = 'Comment' THEN
        SELECT 1 + length(r.source) - length(replace(r.source, E'\n', ''))
          INTO line_count
          FROM "FileRevision" r
          WHERE (r."sessionId", r."fileId", r.version) = (NEW."sessionId", NEW."fileId", NEW.version);
    ELSE
        SELECT 1 + length(r.source) - length(replace(r.source, E'\n', ''))
          INTO line_count
          FROM "AIReviewFile" f
          JOIN "FileRevision" r ON (r."sessionId", r."fileId", r.version) = (f."sessionId", f."fileId", f.version)
          WHERE (f."reviewId", f."fileId") = (NEW."reviewId", NEW."fileId");
    END IF;

    IF NEW."endLine" > line_count THEN
        RAISE EXCEPTION 'Line range exceeds the immutable revision'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER comment_revision_line_bounds
BEFORE INSERT OR UPDATE OF "sessionId", "fileId", version, "startLine", "endLine" ON "Comment"
FOR EACH ROW EXECUTE FUNCTION devcolab_validate_line_bounds();

CREATE TRIGGER finding_revision_line_bounds
BEFORE INSERT OR UPDATE OF "reviewId", "fileId", "startLine", "endLine" ON "Finding"
FOR EACH ROW EXECUTE FUNCTION devcolab_validate_line_bounds();
