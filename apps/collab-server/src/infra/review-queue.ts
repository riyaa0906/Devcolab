import type { ReviewJobPayload } from "@devcolab/shared-types";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";

export function createReviewQueue(connection: Redis) {
  const queue = new Queue<ReviewJobPayload, void, "review">("reviews", {
    prefix: "devcolab",
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: { age: 86_400, count: 1000 },
      removeOnFail: { age: 604_800, count: 5000 },
    },
  });
  queue.on("error", () => console.error("Review queue connection error"));
  return queue;
}
