import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Queue } from "bullmq";
import type { ReviewJobPayload } from "@devcolab/shared-types";
import { createRedis } from "../src/infra/redis.js";
import { aiClient } from "../src/reviews/client.js";
import { reviewSettings } from "../src/reviews/settings.js";
import { dispatch, startReviewWorker } from "../src/reviews/worker.js";
import { createCollaborationServer } from "../src/realtime/server.js";
import { readAuthSettings } from "../src/auth/settings.js";
import { connectionUrl } from "../src/infra/connection-url.js";
import { createInfrastructure } from "../src/infra/index.js";

const slug = process.env.AUTH_TEST_RUN;
const databaseUrl = connectionUrl("DATABASE_URL");
const redisUrl = connectionUrl("REDIS_URL");
if (
  !slug ||
  !/^devcolab_auth_test_[a-f0-9]{16}$/.test(slug) ||
  !databaseUrl ||
  !redisUrl ||
  new URL(databaseUrl).pathname !== `/${slug}` ||
  new URL(databaseUrl).hostname !== "127.0.0.1" ||
  new URL(databaseUrl).port !== "5433" ||
  new URL(redisUrl).hostname !== "127.0.0.1" ||
  new URL(redisUrl).port !== "6380"
) {
  throw new Error("Browser tests require the isolated DevColab database");
}
const infra = createInfrastructure({ databaseUrl, redisUrl });
const redis = infra.redis;
if (!redis) throw new Error("Redis is required");
const namespace = `devcolab:browser:test:${slug}`;
const settings = readAuthSettings({
  ...process.env,
  NODE_ENV: "test",
  AUTH_ALLOWED_ORIGINS: "http://127.0.0.1:3002",
  AUTH_COOKIE_SECURE: "false",
  AUTH_RATE_REGISTER_LIMIT: "100",
  AUTH_RATE_LOGIN_LIMIT: "100",
  AUTH_RATE_ACCOUNT_LIMIT: "100",
});
async function startFixture() {
  if (process.env.DEVCOLAB_BROWSER_REVIEWS !== "1") return undefined;
  if (!infra.database || !redisUrl)
    throw new Error("Browser fixture infrastructure required");
  const db = infra.database;
  const live = process.env.DEVCOLAB_BROWSER_LIVE === "1";
  if (live && process.env.DEVCOLAB_APPROVE_LIVE_BROWSER !== "1")
    throw new Error(
      "Explicit approval is required for the live browser fixture",
    );
  const secret = randomBytes(32).toString("hex");
  const cwd = resolve("../ai-service");
  const child = spawn(
    resolve(cwd, ".venv/bin/python"),
    ["-m", "tests.worker_fixture"],
    {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        DEVCOLAB_WORKER_TEST_MODE: live ? "live" : "browser",
        ...(live ? { AI_LIVE_TEST_ENABLED: "true" } : {}),
        DEVCOLAB_WORKER_TEST_SECRET: secret,
      },
    },
  );
  const exited = once(child, "exit");
  const reader = createInterface({ input: child.stdout });
  const prefix = `${namespace}:ai`;
  const connection = createRedis(redisUrl, "worker");
  const queue = new Queue<ReviewJobPayload, void, "review">("reviews", {
    connection,
    prefix,
  });
  queue.on("error", () => {});
  try {
    const port = await Promise.race([
      once(reader, "line").then(([line]) => Number(line)),
      exited.then(() => {
        throw new Error("AI fixture stopped before readiness");
      }),
    ]);
    const url = new URL(`http://127.0.0.1:${port}/internal/v1/reviews/execute`);
    const limits = live
      ? { ...reviewSettings(process.env), attempts: 1 }
      : {
          ...reviewSettings({}),
          requestsPerMinute: 1000,
          tokensPerMinute: 100000,
        };
    const worker = startReviewWorker(
      connection,
      db,
      aiClient({ url, secret }, limits.timeout),
      limits,
      prefix,
    );
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (!pending)
        pending = dispatch(db, queue)
          .catch(() => {})
          .finally(() => {
            pending = undefined;
          });
    }, 1400);
    return async () => {
      clearInterval(timer);
      try {
        await pending;
        await worker.close();
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
        connection.disconnect();
        child.kill("SIGTERM");
        await exited;
      }
    };
  } catch (error) {
    child.kill("SIGTERM");
    connection.disconnect();
    await queue.close();
    throw error;
  } finally {
    reader.close();
  }
}

if (process.env.DEVCOLAB_BROWSER_REVIEWS === "1")
  process.env.REALTIME_VALIDATION_MS = "1000";
const stopFixture = await startFixture();
const collab = createCollaborationServer(infra, settings, namespace);
collab.server.listen(4000, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    const janitor = redis.duplicate({ lazyConnect: false });
    janitor.on("error", () => {});
    void Promise.resolve(stopFixture?.())
      .finally(() => collab.close())
      .then(async () => {
        let cursor = "0";
        do {
          const [next, keys] = await janitor.scan(
            cursor,
            "MATCH",
            `${namespace}:*`,
            "COUNT",
            100,
          );
          if (keys.length) await janitor.del(...keys);
          cursor = next;
        } while (cursor !== "0");
      })
      .catch(() => {
        process.exitCode = 1;
      })
      .finally(() => janitor.disconnect());
  });
