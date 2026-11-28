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
const collab = createCollaborationServer(infra, settings, namespace);
collab.server.listen(4000, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    const janitor = redis.duplicate({ lazyConnect: false });
    janitor.on("error", () => {});
    void collab
      .close()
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
