import { createDatabase } from "./database.js";
import { createRedis } from "./redis.js";
import { createReviewQueue } from "./review-queue.js";

export function createInfrastructure(config: {
  databaseUrl?: string;
  redisUrl?: string;
}) {
  const database = config.databaseUrl
    ? createDatabase(config.databaseUrl)
    : undefined;
  const redis = config.redisUrl ? createRedis(config.redisUrl) : undefined;
  let queue: ReturnType<typeof createReviewQueue> | undefined;

  return {
    database,
    redis,
    getReviewQueue() {
      if (!redis) throw new Error("REDIS_URL is required for the review queue");
      return (queue ??= createReviewQueue(redis));
    },
    async close() {
      try {
        await Promise.all([queue?.close(), database?.$disconnect()]);
      } finally {
        redis?.disconnect();
      }
    },
  };
}
