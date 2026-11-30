ALTER TABLE "AIReview"
  ADD COLUMN "submissionKey" VARCHAR(128),
  ADD COLUMN "requestHash" VARCHAR(64),
  ADD COLUMN "selectedAgents" "AgentType"[] NOT NULL DEFAULT ARRAY[]::"AgentType"[],
  ADD COLUMN "outputTokens" INTEGER,
  ADD COLUMN "tokenEstimate" INTEGER,
  ADD COLUMN "executionId" UUID,
  ADD COLUMN "executionCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "leaseUntil" TIMESTAMP(3),
  ADD COLUMN "dispatchedAt" TIMESTAMP(3),
  ADD COLUMN "nextExecutionAt" TIMESTAMP(3),
  ADD COLUMN "progress" VARCHAR(32);

CREATE UNIQUE INDEX "AIReview_sessionId_requestedById_submissionKey_key" ON "AIReview"("sessionId", "requestedById", "submissionKey");
CREATE INDEX "AIReview_status_nextExecutionAt_idx" ON "AIReview"("status", "nextExecutionAt");
CREATE INDEX "AIReview_requestedById_status_idx" ON "AIReview"("requestedById", "status");

ALTER TABLE "AgentRun"
  ADD COLUMN "executionId" UUID,
  ADD COLUMN "serviceRunId" UUID,
  ADD COLUMN "provider" VARCHAR(16),
  ADD COLUMN "model" VARCHAR(201),
  ADD COLUMN "durationMs" INTEGER,
  ADD COLUMN "inputTokens" INTEGER,
  ADD COLUMN "outputTokens" INTEGER;

ALTER TABLE "Finding"
  ADD COLUMN "fingerprint" VARCHAR(64),
  ADD COLUMN "provenance" JSONB;

CREATE UNIQUE INDEX "Finding_reviewId_fingerprint_key" ON "Finding"("reviewId", "fingerprint");

CREATE TABLE "ReviewBudgetReservation" (
  "id" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "requests" INTEGER NOT NULL CHECK ("requests" > 0),
  "tokens" INTEGER NOT NULL CHECK ("tokens" > 0),
  CONSTRAINT "ReviewBudgetReservation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ReviewBudgetReservation_createdAt_idx" ON "ReviewBudgetReservation"("createdAt");
