import { reviewTelemetry } from "./telemetry.js";
import { randomUUID } from "node:crypto";
import type { AIReviewExecutionRequest } from "@devcolab/shared-types";
import { z } from "zod";
import { languages } from "../core/validation.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { ReviewClientError, type ReviewClient } from "./client.js";
import type { ReviewSettings } from "./settings.js";

export async function claim(
  db: PrismaClient,
  id: string,
  settings: ReviewSettings,
) {
  const decision = await db.$transaction(async (tx) => {
    // One lock coordinates all workers' reservations and cross-process concurrency.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(781204, 2)`;
    await tx.$queryRaw`SELECT id FROM "AIReview" WHERE id = ${id}::uuid FOR UPDATE`;
    const [{ now }] = await tx.$queryRaw<
      { now: Date }[]
    >`SELECT clock_timestamp() AS now`;
    const review = await tx.aIReview.findUnique({
      where: { id },
      include: {
        files: { orderBy: { fileId: "asc" }, include: { revision: true } },
      },
    });
    if (
      !review?.submissionKey ||
      !review.tokenEstimate ||
      !review.outputTokens ||
      !review.selectedAgents.length ||
      !review.files.length ||
      !["QUEUED", "RUNNING"].includes(review.status) ||
      (review.leaseUntil && review.leaseUntil > now) ||
      (review.nextExecutionAt && review.nextExecutionAt > now)
    )
      return;
    if (review.executionCount >= settings.attempts) {
      await tx.aIReview.update({
        where: { id },
        data: {
          status: "FAILED",
          progress: "FAILED",
          failureCode: "EXECUTION_EXHAUSTED",
          completedAt: now,
          leaseUntil: null,
          nextExecutionAt: null,
        },
      });
      return;
    }
    const running = await tx.aIReview.count({
      where: { status: "RUNNING", leaseUntil: { gt: now } },
    });
    if (running >= settings.concurrency) return;

    const day = new Date(now.getTime() - 86400000);
    const minute = new Date(now.getTime() - 60000);
    await tx.reviewBudgetReservation.deleteMany({
      where: { createdAt: { lt: day } },
    });
    const period = async (start: Date) =>
      (
        await tx.reviewBudgetReservation.aggregate({
          where: { createdAt: { gte: start } },
          _sum: { requests: true, tokens: true },
        })
      )._sum;
    const daily = await period(day);
    const recent = await period(minute);
    const requests = review.selectedAgents.length;
    const tokens = review.tokenEstimate;
    const dailyBlocked =
      (daily.requests ?? 0) + requests > settings.requestsPerDay ||
      (daily.tokens ?? 0) + tokens > settings.tokensPerDay;
    const minuteBlocked =
      (recent.requests ?? 0) + requests > settings.requestsPerMinute ||
      (recent.tokens ?? 0) + tokens > settings.tokensPerMinute;
    if (dailyBlocked || minuteBlocked) {
      if (
        tokens > Math.min(settings.tokensPerMinute, settings.tokensPerDay) ||
        requests > Math.min(settings.requestsPerMinute, settings.requestsPerDay)
      ) {
        await tx.aIReview.update({
          where: { id },
          data: {
            status: "FAILED",
            progress: "FAILED",
            failureCode: "REVIEW_BUDGET",
            completedAt: now,
            leaseUntil: null,
            nextExecutionAt: null,
          },
        });
        return;
      }
      await tx.aIReview.update({
        where: { id },
        data: {
          status: "QUEUED",
          progress: "BUDGET_DEFERRED",
          leaseUntil: null,
          nextExecutionAt: new Date(
            now.getTime() + (dailyBlocked ? 300000 : 60000),
          ),
        },
      });
      return { deferred: true, tokens };
    }

    const executionId = randomUUID();
    await tx.reviewBudgetReservation.create({
      data: { id: executionId, createdAt: now, tokens, requests },
    });
    await tx.aIReview.update({
      where: { id },
      data: {
        status: "RUNNING",
        progress: "RUNNING",
        executionId,
        startedAt: review.startedAt ?? now,
        executionCount: { increment: 1 },
        leaseUntil: new Date(now.getTime() + settings.lease),
        nextExecutionAt: null,
      },
    });
    const payload: AIReviewExecutionRequest = {
      reviewId: id,
      executionId,
      agents: review.selectedAgents,
      outputTokenLimit: review.outputTokens,
      attemptLimit: 1,
      files: review.files.map(({ fileId, revision }) => ({
        fileId,
        version: revision.version,
        path: revision.path,
        source: revision.source,
        language: z.enum(languages).parse(revision.language),
      })),
    };
    return {
      payload,
      count: review.executionCount + 1,
      tokens,
      queueWaitMs: Math.max(0, now.getTime() - review.createdAt.getTime()),
    };
  });
  if (decision && "deferred" in decision) {
    reviewTelemetry("review_budget_deferred", {
      reviewId: id,
      estimatedTokens: decision.tokens,
    });
    return;
  }
  if (decision)
    reviewTelemetry("review_claimed", {
      reviewId: id,
      executionId: decision.payload.executionId,
      attempt: decision.count,
      estimatedTokens: decision.tokens,
      queueWaitMs: decision.queueWaitMs,
    });
  return decision;
}

async function fence(
  db: Pick<PrismaClient, "$queryRaw">,
  reviewId: string,
  executionId: string,
) {
  // Lock the review for the result transaction. Use database time for ownership checks.
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "AIReview" WHERE id = ${reviewId}::uuid
    AND "executionId" = ${executionId}::uuid AND status = 'RUNNING'
    AND "leaseUntil" > clock_timestamp() FOR UPDATE
  `;
  return rows.length === 1;
}

function persistedStatus(result: Awaited<ReturnType<ReviewClient>>) {
  return result.status === "TIMED_OUT"
    ? result.agents.some((agent) => agent.status === "COMPLETED")
      ? "PARTIAL"
      : "FAILED"
    : result.status;
}

export async function persist(
  db: PrismaClient,
  request: AIReviewExecutionRequest,
  result: Awaited<ReturnType<ReviewClient>>,
) {
  return db.$transaction(async (tx) => {
    if (!(await fence(tx, request.reviewId, request.executionId))) return false;
    const runIds = new Map<string, string>();
    for (const agent of result.agents) {
      for (const attempt of agent.attempts) {
        const run = await tx.agentRun.create({
          data: {
            reviewId: request.reviewId,
            type: agent.agent,
            attempt: attempt.number,
            status: attempt.failure ? "FAILED" : "COMPLETED",
            failureCode: attempt.failure,
            startedAt: attempt.startedAt,
            completedAt: attempt.completedAt,
            executionId: request.executionId,
            serviceRunId: agent.runId,
            provider: attempt.provider,
            model: attempt.model,
            durationMs: attempt.durationMs,
            inputTokens: attempt.inputTokens,
            outputTokens: attempt.outputTokens,
          },
          select: { id: true },
        });
        runIds.set(`${agent.runId}:${attempt.number}`, run.id);
      }
    }
    await tx.finding.createMany({
      data: result.findings.map(({ version, provenance, ...finding }) => {
        const origins = provenance.map((origin) => {
          const agentRunId = runIds.get(`${origin.runId}:${origin.attempt}`);
          if (!agentRunId) throw new Error("Missing validated provenance");
          return { ...origin, agentRunId };
        });
        return {
          ...finding,
          reviewId: request.reviewId,
          agentRunId: origins[0].agentRunId,
          provenance: origins.map((origin) => ({ ...origin, version })),
        };
      }),
    });
    const status = persistedStatus(result);
    await tx.aIReview.update({
      where: { id: request.reviewId },
      data: {
        status,
        progress: status,
        completedAt: new Date(),
        leaseUntil: null,
        failureCode:
          result.status === "TIMED_OUT"
            ? "REVIEW_DEADLINE"
            : status === "FAILED"
              ? "ALL_AGENTS_FAILED"
              : null,
      },
    });
    return true;
  });
}

export async function executeReview(
  db: PrismaClient,
  reviewId: string,
  client: ReviewClient,
  settings: ReviewSettings,
) {
  const execution = await claim(db, reviewId, settings);
  if (!execution) return;
  const { payload, count } = execution;
  let result: Awaited<ReturnType<ReviewClient>>;
  const httpStarted = performance.now();
  const identifiers = { reviewId, executionId: payload.executionId };
  try {
    result = await client(payload);
    reviewTelemetry("review_http_finished", {
      ...identifiers,
      durationMs: Math.round(performance.now() - httpStarted),
      status: result.status,
    });
  } catch (error) {
    if (!(error instanceof ReviewClientError)) throw error;
    reviewTelemetry("review_http_finished", {
      ...identifiers,
      durationMs: Math.round(performance.now() - httpStarted),
      failure: error.code,
    });
    const retried = await db.$transaction(async (tx) => {
      if (!(await fence(tx, reviewId, payload.executionId))) return;
      // Bound Retry-After deferrals. A longer upstream request is a terminal rate-limit failure.
      const retry =
        error.retryable &&
        count < settings.attempts &&
        error.retryAfterMs <= 3600000;
      const delay = Math.max(
        error.retryAfterMs,
        settings.backoff * 2 ** (count - 1) + Math.floor(Math.random() * 500),
      );
      await tx.aIReview.update({
        where: { id: reviewId },
        data: {
          status: retry ? "QUEUED" : "FAILED",
          progress: retry ? "RETRY_WAIT" : "FAILED",
          leaseUntil: null,
          failureCode: error.code,
          completedAt: retry ? null : new Date(),
          nextExecutionAt: retry ? new Date(Date.now() + delay) : null,
        },
      });
      return retry;
    });
    if (retried !== undefined)
      reviewTelemetry(
        retried ? "review_retry_scheduled" : "review_terminal_failure",
        { ...identifiers, failure: error.code },
      );
    return;
  }
  const persistenceStarted = performance.now();
  if (await persist(db, payload, result))
    reviewTelemetry("review_result_persisted", {
      ...identifiers,
      durationMs: Math.round(performance.now() - persistenceStarted),
      status: persistedStatus(result),
      findings: result.findings.length,
    });
}
