import { Redis } from "ioredis";

export function createRedis(
  url: string,
  role: "application" | "worker" = "application",
) {
  const worker = role === "worker";
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 750,
    maxRetriesPerRequest: worker ? null : 1,
    retryStrategy: (attempt) => Math.min(attempt * 100, 2000),
    ...(worker ? {} : { commandTimeout: 900 }),
  });
  // Readiness and queue callers receive operation failures separately.
  client.on("error", () => {});
  return client;
}
