import { reviewTelemetry } from "./telemetry.js";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { ReviewJobPayload } from "@devcolab/shared-types";
import { Worker } from "bullmq";
import { z } from "zod";
import { config } from "../config.js";
import { id } from "../core/validation.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { createInfrastructure } from "../infra/index.js";
import { createRedis } from "../infra/redis.js";
import type { createReviewQueue } from "../infra/review-queue.js";
import { aiClient } from "./client.js";
import { executeReview } from "./execution.js";
import { reviewSettings, workerConnection } from "./settings.js";

const jobPayload = z.strictObject({ reviewId: id });

export async function dispatch(
  db: PrismaClient,
  queue: ReturnType<typeof createReviewQueue>,
) {
  const now = new Date();
  const pending = await db.aIReview.findMany({
    where: {
      submissionKey: { not: null },
      OR: [
        {
          status: "QUEUED",
          OR: [{ nextExecutionAt: null }, { nextExecutionAt: { lte: now } }],
        },
        { status: "RUNNING", leaseUntil: { lte: now } },
      ],
    },
    select: { id: true, dispatchedAt: true },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  for (const review of pending) {
    const prior = await queue.getJob(review.id);
    if (prior) {
      const state = await prior.getState();
      if (state !== "completed" && state !== "failed") continue;
      await prior.remove();
    }
    await queue.add(
      "review",
      { reviewId: review.id },
      { jobId: review.id, attempts: 1 },
    );
    reviewTelemetry("review_dispatched", { reviewId: review.id });
    if (!review.dispatchedAt) {
      // Never overwrite progress if the worker claims the freshly enqueued job first.
      await db.aIReview.updateMany({
        where: { id: review.id, progress: "ACCEPTED" },
        data: {
          dispatchedAt: now,
          progress: "QUEUED",
        },
      });
      await db.aIReview.updateMany({
        where: { id: review.id, dispatchedAt: null },
        data: {
          dispatchedAt: now,
        },
      });
    }
  }
}

export function startReviewWorker(
  connection: ReturnType<typeof createRedis>,
  db: PrismaClient,
  client: ReturnType<typeof aiClient>,
  settings: ReturnType<typeof reviewSettings>,
  prefix = "devcolab",
) {
  const worker = new Worker<ReviewJobPayload, void, "review">(
    "reviews",
    async (job) => {
      const validated = jobPayload.safeParse(job.data);
      if (
        job.name !== "review" ||
        !validated.success ||
        job.id !== validated.data.reviewId
      )
        throw new Error("Invalid review job");
      await executeReview(db, validated.data.reviewId, client, settings);
    },
    { prefix, connection, concurrency: settings.concurrency },
  );
  worker.on("error", () => console.error("Review worker connection error"));
  worker.on("failed", () => console.error("Review job failed"));
  return worker;
}

async function main() {
  const settings = reviewSettings(process.env);
  const client = aiClient(
    workerConnection(process.env, settings),
    settings.timeout,
  );
  if (!config.redisUrl || !config.databaseUrl)
    throw new Error("Worker infrastructure is required");
  const infra = createInfrastructure(config);
  const db = infra.database!;
  const queue = infra.getReviewQueue();
  const connection = createRedis(config.redisUrl, "worker");
  const worker = startReviewWorker(connection, db, client, settings);
  const stopping = new AbortController();
  const stop = () => {
    if (stopping.signal.aborted) return;
    stopping.abort();
    void worker.close().catch(() => {});
    setTimeout(() => process.exit(1), settings.timeout + 10000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    while (!stopping.signal.aborted) {
      try {
        await dispatch(db, queue);
      } catch {
        console.error("Review reconciliation temporarily unavailable");
      }
      await delay(settings.poll, undefined, { signal: stopping.signal }).catch(
        () => {},
      );
    }
  } finally {
    await worker.close();
    connection.disconnect();
    await infra.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  void main().catch(() => {
    console.error("Review worker startup failed");
    process.exitCode = 1;
  });
