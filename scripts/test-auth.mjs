import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { loadEnvFile } from "node:process";
import { existsSync } from "node:fs";

if (existsSync(".env")) loadEnvFile(".env");
if (!process.env.DATABASE_URL || !process.env.REDIS_URL) {
  throw new Error("DATABASE_URL and REDIS_URL are required");
}
const requestedSuite = process.argv[2] ?? "auth";
const liveReview = requestedSuite === "reviews-live";
const liveBrowser = requestedSuite === "browser-live";
if (liveBrowser && process.env.DEVCOLAB_APPROVE_LIVE_BROWSER !== "1")
  throw new Error(
    "Explicit approval is required for four synthetic Groq requests",
  );
if (liveReview && process.env.DEVCOLAB_APPROVE_LIVE_REVIEW !== "1")
  throw new Error(
    "Explicit approval is required for the single synthetic Groq request",
  );
const perfReview = requestedSuite === "reviews-perf";
const suite = liveBrowser
  ? "browser"
  : liveReview || perfReview
    ? "reviews"
    : requestedSuite;
if (
  suite !== "auth" &&
  suite !== "core" &&
  suite !== "browser" &&
  suite !== "realtime" &&
  suite !== "reviews"
)
  throw new Error("Unknown integration suite");
const database = `devcolab_auth_test_${randomBytes(8).toString("hex")}`;
const url = new URL(process.env.DATABASE_URL);
if (url.hostname !== "127.0.0.1" || url.port !== "5433") {
  throw new Error(
    "Integration tests require local DevColab PostgreSQL on 127.0.0.1:5433",
  );
}
const redis = new URL(process.env.REDIS_URL);
if (redis.hostname !== "127.0.0.1" || redis.port !== "6380") {
  throw new Error(
    "Integration tests require local DevColab Redis on 127.0.0.1:6380",
  );
}
url.pathname = `/${database}`;
url.search = "";
const env = {
  ...process.env,
  DATABASE_URL: url.href,
  AUTH_TEST_RUN: database,
  NODE_ENV: "test",
  DEVCOLAB_REVIEW_TEST_MODE: liveReview
    ? "live"
    : perfReview
      ? "performance"
      : "deterministic",
  DEVCOLAB_BROWSER_REVIEWS: suite === "browser" ? "1" : "0",
  DEVCOLAB_BROWSER_LIVE: liveBrowser ? "1" : "0",
  ...(liveBrowser
    ? {
        AI_REVIEW_GLOBAL: "1",
        AI_REVIEW_PER_USER: "1",
        AI_REVIEW_OUTPUT_TOKENS: "768",
      }
    : {}),
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} exited unsuccessfully`);
}

function postgres(sql) {
  run("docker", [
    "compose",
    "-p",
    "devcolab",
    "exec",
    "-T",
    "postgres",
    "sh",
    "-ec",
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "$1"',
    "sh",
    sql,
  ]);
}

run("pnpm", ["db:generate"]);
postgres(`CREATE DATABASE "${database}"`);
try {
  run("pnpm", ["db:deploy"], { env });
  if (suite !== "auth") run("pnpm", ["db:seed"], { env });
  if (suite === "browser")
    run(
      "pnpm",
      [
        "exec",
        "playwright",
        "test",
        ...(liveBrowser
          ? ["--grep", "bounded live Groq workspace review", "--retries=0"]
          : process.argv.slice(3)),
      ],
      {
        env,
      },
    );
  else
    run(
      "pnpm",
      [
        "--filter",
        "@devcolab/collab-server",
        `test:${suite}:integration`,
        ...(liveReview ? ["-t", "opt-in synthetic live Groq review"] : []),
        ...(perfReview
          ? [
              "-t",
              "deterministic review performance sample",
              "--disableConsoleIntercept",
            ]
          : []),
      ],
      { env },
    );
} finally {
  try {
    postgres(`DROP DATABASE "${database}" WITH (FORCE)`);
  } finally {
    if (liveBrowser)
      run("docker", [
        "compose",
        "-p",
        "devcolab",
        "exec",
        "-T",
        "redis",
        "sh",
        "-ec",
        'export REDISCLI_AUTH="$REDIS_PASSWORD"; redis-cli --scan --pattern "$1" | while IFS= read -r key; do redis-cli UNLINK "$key" >/dev/null; done',
        "sh",
        `devcolab:browser:test:${database}:*`,
      ]);
  }
}
