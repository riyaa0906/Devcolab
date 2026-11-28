import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Queue, Worker } from "bullmq";
import { connectionUrl } from "../src/infra/connection-url.js";
import { createRedis } from "../src/infra/redis.js";
import { createReviewQueue } from "../src/infra/review-queue.js";

type Scenario = "success" | "retry" | "fail";
type SmokeJob = { scenario: Scenario };

const url = connectionUrl("REDIS_URL");
if (!url) throw new Error("REDIS_URL is required");
const connection = createRedis(url);
const workerConnection = createRedis(url, "worker");
const name = `smoke-${randomUUID()}`;
const prefix = "devcolab";
const queue = new Queue<SmokeJob, string, Scenario>(name, {
  prefix,
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 100 },
  },
});
const reviewQueue = createReviewQueue(connection);
const worker = new Worker<SmokeJob, string, Scenario>(
  name,
  async (job) => {
    if (
      job.data.scenario === "fail" ||
      (job.data.scenario === "retry" && job.attemptsMade < 2)
    ) {
      throw new Error("Synthetic smoke-test failure");
    }
    return "processed";
  },
  { prefix, connection: workerConnection },
);

function logConnectionError() {
  console.error("Smoke queue connection error");
}

queue.on("error", logConnectionError);
worker.on("error", logConnectionError);

async function finalJob(jobId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const job = await queue.getJob(jobId);
    const state = await job?.getState();
    if (state === "completed" || state === "failed") {
      // The job snapshot may predate the separate state lookup.
      const finished = await queue.getJob(jobId);
      if (finished) return { job: finished, state };
    }
    await sleep(100);
  }
  throw new Error(`Smoke job ${jobId} timed out`);
}

try {
  const ping = await connection.ping();
  assert.equal(ping, "PONG");
  console.log(`Redis PING: ${ping}`);
  await reviewQueue.close();
  for (const [scenario, expectedState, expectedAttempts] of [
    ["success", "completed", 1],
    ["retry", "completed", 3],
    ["fail", "failed", 3],
  ] as const) {
    await queue.add(scenario, { scenario }, { jobId: scenario });
    const { job, state } = await finalJob(scenario);
    assert.equal(state, expectedState);
    assert.equal(job.attemptsMade, expectedAttempts);
    if (state === "completed") assert.equal(job.returnvalue, "processed");
    else assert.equal(job.failedReason, "Synthetic smoke-test failure");
    console.log(`${scenario}: ${state}, attempts=${job.attemptsMade}`);
  }
} finally {
  try {
    await worker.close();
    await queue.obliterate();
    const [cursor, keys] = await connection.scan(
      "0",
      "MATCH",
      `${prefix}:${name}:*`,
      "COUNT",
      "1000",
    );
    let next = cursor;
    const leftovers = [...keys];
    while (next !== "0") {
      const [cursor, keys] = await connection.scan(
        next,
        "MATCH",
        `${prefix}:${name}:*`,
        "COUNT",
        "1000",
      );
      next = cursor;
      leftovers.push(...keys);
    }
    assert.deepEqual(leftovers, []);
    console.log("Smoke worker closed and isolated queue keys removed");
  } finally {
    await Promise.allSettled([queue.close(), reviewQueue.close()]);
    connection.disconnect();
    workerConnection.disconnect();
  }
}
