import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { availableParallelism, platform, release, arch } from "node:os";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { Queue } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { readAuthSettings } from "../src/auth/settings.js";
import { createInfrastructure } from "../src/infra/index.js";
import { createRedis } from "../src/infra/redis.js";
import type { createReviewQueue } from "../src/infra/review-queue.js";
import { aiClient, validateResult } from "../src/reviews/client.js";
import { claim, executeReview, persist } from "../src/reviews/execution.js";
import { reviewSettings } from "../src/reviews/settings.js";
import { dispatch, startReviewWorker } from "../src/reviews/worker.js";

const slug = process.env.AUTH_TEST_RUN;
const { DATABASE_URL: databaseUrl, REDIS_URL: redisUrl } = process.env;
if (
  !slug ||
  !/^devcolab_auth_test_[a-f0-9]{16}$/.test(slug) ||
  !databaseUrl ||
  !redisUrl
)
  throw new Error("Use pnpm test:reviews");
const pg = new URL(databaseUrl);
const cache = new URL(redisUrl);
assert.equal(pg.origin, "null");
assert.equal(pg.hostname, "127.0.0.1");
assert.equal(pg.port, "5433");
assert.equal(pg.pathname, `/${slug}`);
assert.equal(cache.hostname, "127.0.0.1");
assert.equal(cache.port, "6380");

const prefix = `devcolab:test:${slug}`;
const infra = createInfrastructure({ databaseUrl, redisUrl });
const { database: db, redis } = infra;
assert.ok(db && redis);
const database = db;
const connection = createRedis(redisUrl, "worker");
const queue: ReturnType<typeof createReviewQueue> = new Queue("reviews", {
  prefix,
  connection: redis,
});
queue.on("error", () => {});
const settings = {
  ...reviewSettings({}),
  requestsPerMinute: 1000,
  tokensPerMinute: 100000,
  tokensPerDay: 100000,
  poll: 100,
};
const live =
  process.env.DEVCOLAB_REVIEW_TEST_MODE === "live" &&
  process.env.DEVCOLAB_APPROVE_LIVE_REVIEW === "1";
const secret = randomBytes(32).toString("hex");
const api = request(
  createApp(
    infra,
    readAuthSettings({
      AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
      AUTH_RATE_REGISTER_LIMIT: "100",
    }),
    prefix,
  ),
);
const origin = "http://127.0.0.1:3002";
const cookies = new Map<string, string>();
let processHandle: ChildProcess | undefined;
let endpoint: URL;
let worker: ReturnType<typeof startReviewWorker> | undefined;

function call(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  user = "owner",
) {
  return api[method]("/api" + path)
    .set("Origin", origin)
    .set("X-DevColab-CSRF", "1")
    .set("Cookie", cookies.get(user) ?? "");
}

async function fixture(source = "historical sample", user = "owner") {
  const session = await call("post", "/sessions", user)
    .send({ title: "Review test" })
    .expect(201);
  const url = `/sessions/${session.body.id}`;
  const file = await call("post", url + "/files", user)
    .send({
      path: "sample.ts",
      language: "typescript",
      source,
    })
    .expect(201);
  return { url, fileId: file.body.id as string };
}

function submit(
  f: Awaited<ReturnType<typeof fixture>>,
  key = randomUUID(),
  user = "owner",
  agents = ["BUG_DETECTION", "SECURITY_ANALYSIS"],
) {
  return call("post", f.url + "/reviews", user)
    .set("Idempotency-Key", key)
    .send({ files: [{ fileId: f.fileId, expectedRevision: 1 }], agents });
}

async function waitUntil<T>(check: () => Promise<T>, timeout = 6000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await delay(25);
  }
  throw new Error("Test condition timed out");
}

async function terminal(id: string) {
  return waitUntil(async () => {
    const row = await database.aIReview.findUniqueOrThrow({
      where: { id },
      include: { agentRuns: true },
    });
    return ["COMPLETED", "PARTIAL", "FAILED"].includes(row.status)
      ? {
          ...row,
          findings: await database.finding.findMany({
            where: { reviewId: id },
          }),
        }
      : undefined;
  });
}

beforeAll(async () => {
  for (const user of ["owner", "viewer", "outsider", "contributor"]) {
    const body = {
      email: `${user}@example.invalid`,
      password: "synthetic review test passphrase",
    };
    await call("post", "/auth/register", user)
      .send({ ...body, displayName: user })
      .expect(201);
    const login = await call("post", "/auth/login", user)
      .send(body)
      .expect(200);
    const headers = login.headers["set-cookie"] as unknown as string[];
    const cookie = headers.find((value) =>
      value.startsWith("devcolab_access="),
    );
    assert.ok(cookie);
    cookies.set(user, cookie.split(";")[0]);
  }
  const cwd = resolve("../ai-service");
  const child = spawn(
    resolve(cwd, ".venv/bin/python"),
    ["-m", "tests.worker_fixture"],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        DEVCOLAB_WORKER_TEST_SECRET: secret,
        DEVCOLAB_WORKER_TEST_MODE: live ? "live" : "deterministic",
      },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  processHandle = child;
  const reader = createInterface({ input: child.stdout });
  const port = await Promise.race([
    once(reader, "line").then(([line]) => Number(line)),
    once(child, "exit").then(() => {
      throw new Error("FastAPI fixture failed to start");
    }),
  ]);
  reader.close();
  const url = new URL(`http://127.0.0.1:${port}`);
  await waitUntil(() =>
    fetch(new URL("/health", url))
      .then((response) => response.ok)
      .catch(() => false),
  );
  endpoint = new URL("/internal/v1/reviews/execute", url);
}, 15000);

afterAll(async () => {
  try {
    await worker?.close();
    if (processHandle && processHandle.exitCode === null) {
      const exited = once(processHandle, "exit");
      processHandle.kill("SIGTERM");
      await exited;
    }
    await queue.obliterate({ force: true });
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length) await redis.del(...keys);
  } finally {
    await queue.close();
    connection.disconnect();
    await infra.close();
  }
});

it("retains the same seeded history when seed is applied twice", async () => {
  const before = await database.aIReview.findFirstOrThrow({
    where: { submissionKey: null },
    include: { files: true, agentRuns: true },
  });
  const seeded = spawnSync(
    process.execPath,
    ["--import", "tsx", "tools/seed.ts"],
    { stdio: "ignore" },
  );
  expect(seeded.status).toBe(0);
  expect(
    await database.aIReview.findUniqueOrThrow({
      where: { id: before.id },
      include: { files: true, agentRuns: true },
    }),
  ).toEqual(before);
  expect(
    await database.aIReview.count({ where: { submissionKey: null } }),
  ).toBe(1);
  expect(await database.finding.count({ where: { reviewId: before.id } })).toBe(
    1,
  );
});

it("accepts before execution, deduplicates submissions, and preserves the submitted revision", async () => {
  const f = await fixture();
  const key = randomUUID();
  const accepted = await submit(f, key).expect(202);
  const id: string = accepted.body.reviewId;
  expect(accepted.body.status).toBe("QUEUED");
  expect(await queue.getJob(id)).toBeUndefined();
  expect((await submit(f, key).expect(202)).body.reviewId).toBe(id);
  await submit(f, key, "owner", ["CODE_QUALITY"]).expect(409);
  await call("patch", f.url + "/files/" + f.fileId)
    .send({ expectedRevision: 1, source: "new revision" })
    .expect(200);
  await submit(f).expect(409);

  // Reconcile an accepted row after an injected Redis connection failure.
  const disconnected = createRedis(redisUrl);
  const unavailable: typeof queue = new Queue("reviews", {
    prefix,
    connection: disconnected,
  });
  unavailable.on("error", () => {});
  await unavailable.close();
  disconnected.disconnect();
  await expect(dispatch(database, unavailable)).rejects.toThrow();
  expect(await queue.getJob(id)).toBeUndefined();
  await dispatch(database, queue);
  expect((await queue.getJob(id))?.data).toEqual({ reviewId: id });
  const client = aiClient({ url: endpoint, secret }, 3500);
  worker = startReviewWorker(connection, database, client, settings, prefix);
  const row = await terminal(id);
  expect(row.status).toBe("COMPLETED");
  expect(row.agentRuns).toHaveLength(2);
  expect(row.agentRuns[0]).toMatchObject({
    model: "deterministic-fixture",
    inputTokens: 120,
    outputTokens: 60,
  });
  expect(row.agentRuns[0].startedAt).toBeInstanceOf(Date);
  expect(row.findings).toHaveLength(1);
  expect(row.findings[0].provenance).toHaveLength(2);
  expect(row.findings[0].explanation).toContain("historical sample");
  const history = f.url + "/reviews/" + id;
  expect((await call("get", history).expect(200)).body.findings).toContainEqual(
    { severity: "MEDIUM", count: 1 },
  );
  expect(
    (
      await call("get", history + "/findings?agent=SECURITY_ANALYSIS").expect(
        200,
      )
    ).body.items,
  ).toHaveLength(1);
  expect(
    (await call("get", history + "/files/" + f.fileId).expect(200)).body
      .revision.source,
  ).toBe("historical sample");

  await executeReview(
    database,
    id,
    async () => {
      throw new Error("terminal job reexecuted");
    },
    settings,
  );
  expect(await database.finding.count({ where: { reviewId: id } })).toBe(1);
}, 15000);

it("enforces membership, contributor writes, lifecycle, file ownership and size", async () => {
  const f = await fixture();
  const other = await fixture("x".repeat(600));
  await call("post", f.url + "/members")
    .send({ email: "viewer@example.invalid", role: "VIEWER" })
    .expect(201);
  const contributor = await call("post", f.url + "/members")
    .send({ email: "contributor@example.invalid", role: "REVIEWER" })
    .expect(201);
  await submit(f, randomUUID(), "anonymous").expect(401);
  await submit(f, randomUUID(), "outsider").expect(403);
  await submit(f, randomUUID(), "viewer").expect(403);
  await submit({ ...f, fileId: other.fileId }).expect(404);
  await submit(other).expect(409);
  await call("post", f.url + "/reviews")
    .set("Idempotency-Key", randomUUID())
    .send({ files: [{ fileId: f.fileId }, { fileId: f.fileId }] })
    .expect(400);
  const accepted = await submit(f, randomUUID(), "contributor").expect(202);
  await dispatch(database, queue);
  await terminal(accepted.body.reviewId);
  await call("delete", f.url + "/members/" + contributor.body.userId).expect(
    204,
  );
  await call(
    "get",
    f.url + "/reviews/" + accepted.body.reviewId,
    "contributor",
  ).expect(403);
  await call("post", f.url + "/archive").expect(200);
  await submit(f).expect(409);
});

it.each([
  ["partial", "PARTIAL", 1, 1],
  ["empty", "COMPLETED", 2, 0],
  ["all-fail", "FAILED", 0, 0],
])(
  "persists %s outcomes without whole-graph retries",
  async (source, status, completed, findings) => {
    const accepted = await submit(await fixture(source)).expect(202);
    const id: string = accepted.body.reviewId;
    await dispatch(database, queue);
    const row = await terminal(id);
    expect(row.status).toBe(status);
    expect(row.executionCount).toBe(1);
    expect(row.agentRuns).toHaveLength(2);
    expect(
      row.agentRuns.filter((run) => run.status === "COMPLETED"),
    ).toHaveLength(completed);
    expect(row.findings).toHaveLength(findings);
  },
);

it("fences stale attempts and coordinates the provider budget across contenders", async () => {
  const a = (await submit(await fixture()).expect(202)).body.reviewId as string;
  const b = (await submit(await fixture()).expect(202)).body.reviewId as string;
  const first = await Promise.all([
    claim(database, a, settings),
    claim(database, a, settings),
  ]);
  expect(first.filter(Boolean)).toHaveLength(1);
  const original = first.find(Boolean);
  assert.ok(original);
  expect(await claim(database, b, settings)).toBeUndefined();
  await database.aIReview.update({
    where: { id: a },
    data: { leaseUntil: new Date(0) },
  });
  const replacement = await claim(database, a, settings);
  assert.ok(replacement);
  const client = aiClient({ url: endpoint, secret }, 3500);
  const oldResult = await client(original.payload);
  expect(await persist(database, original.payload, oldResult)).toBe(false);
  expect(
    await persist(
      database,
      replacement.payload,
      await client(replacement.payload),
    ),
  ).toBe(true);

  const prior = await database.reviewBudgetReservation.aggregate({
    _sum: { tokens: true },
  });
  expect(
    await claim(database, b, {
      ...settings,
      tokensPerMinute: prior._sum.tokens!,
    }),
  ).toBeUndefined();
  expect(
    await database.aIReview.findUnique({ where: { id: b } }),
  ).toMatchObject({ progress: "BUDGET_DEFERRED", executionCount: 0 });
});

it("classifies internal authentication failures as terminal", async () => {
  const id = (
    await submit(
      await fixture("auth fixture", "contributor"),
      randomUUID(),
      "contributor",
    ).expect(202)
  ).body.reviewId as string;
  await executeReview(
    database,
    id,
    aiClient({ url: endpoint, secret: "wrong-synthetic-value" }, 3500),
    settings,
  );
  expect(await database.aIReview.findUnique({ where: { id } })).toMatchObject({
    status: "FAILED",
    failureCode: "AI_AUTHENTICATION",
    executionCount: 1,
  });
});

it("recovers after a claiming process is killed and safely handles BullMQ redelivery", async () => {
  const f = await fixture("interrupted", "outsider");
  const id = (await submit(f, randomUUID(), "outsider").expect(202)).body
    .reviewId as string;
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { createDatabase } from "./src/infra/database.ts";
    import { claim } from "./src/reviews/execution.ts";
    import { reviewSettings } from "./src/reviews/settings.ts";
    const db = createDatabase(process.env.DATABASE_URL);
    const ownership = await claim(db, process.argv[1], {...reviewSettings({}),
      lease: 1000, requestsPerMinute: 1000, tokensPerMinute: 100000, tokensPerDay: 100000});
    if (!ownership) process.exit(2);
    console.log("claimed");
    setInterval(() => {}, 1000);
  `,
      id,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const exited = once(child, "exit");
  const reader = createInterface({ input: child.stdout });
  try {
    const marker = await Promise.race([
      once(reader, "line").then(([line]) => line),
      exited.then(() => "exited early"),
    ]);
    expect(marker).toBe("claimed");
  } finally {
    reader.close();
    child.kill("SIGKILL");
    await exited;
  }
  expect(await database.aIReview.findUnique({ where: { id } })).toMatchObject({
    status: "RUNNING",
    executionCount: 1,
  });
  await waitUntil(async () => {
    await dispatch(database, queue);
    return queue.getJob(id);
  });
  const settled = await terminal(id);
  expect(settled).toMatchObject({ status: "COMPLETED", executionCount: 2 });
  const completedJob = await waitUntil(async () => {
    const queued = await queue.getJob(id);
    return queued && (await queued.getState()) === "completed"
      ? queued
      : undefined;
  });
  await completedJob.remove();
  await queue.add("review", { reviewId: id }, { jobId: id });
  await waitUntil(
    async () => (await (await queue.getJob(id))?.getState()) === "completed",
  );
  expect((await terminal(id)).agentRuns).toHaveLength(2);
});

it("rolls back attempt inserts on a result transaction failure", async () => {
  const f = await fixture("rollback");
  const id = (await submit(f).expect(202)).body.reviewId as string;
  const owner = await claim(database, id, settings);
  assert.ok(owner);
  const response = await aiClient(
    { url: endpoint, secret },
    3500,
  )(owner.payload);
  assert.ok(response.findings.length);
  await expect(
    persist(database, owner.payload, {
      ...response,
      findings: [...response.findings, response.findings[0]],
    }),
  ).rejects.toThrow();
  expect(await database.agentRun.count({ where: { reviewId: id } })).toBe(0);
  expect(await database.finding.count({ where: { reviewId: id } })).toBe(0);
  expect(await database.aIReview.findUnique({ where: { id } })).toMatchObject({
    status: "RUNNING",
  });
  expect(await persist(database, owner.payload, response)).toBe(true);
});

it("backs off a connection failure and respects the bounded attempt count", async () => {
  const f = await fixture("network failure", "outsider");
  const id = (await submit(f, randomUUID(), "outsider").expect(202)).body
    .reviewId as string;
  const client = aiClient({ url: new URL("http://127.0.0.1:1"), secret }, 1000);
  await executeReview(database, id, client, settings);
  const queued = await database.aIReview.findUniqueOrThrow({ where: { id } });
  expect(queued).toMatchObject({
    status: "QUEUED",
    progress: "RETRY_WAIT",
    executionCount: 1,
  });
  expect(queued.nextExecutionAt!.getTime()).toBeGreaterThan(Date.now());
  expect(await claim(database, id, settings)).toBeUndefined();
  await database.aIReview.update({
    where: { id },
    data: { nextExecutionAt: new Date(0) },
  });
  await executeReview(database, id, client, settings);
  expect(await database.aIReview.findUnique({ where: { id } })).toMatchObject({
    status: "FAILED",
    failureCode: "AI_UNAVAILABLE",
    executionCount: 2,
  });
});

it("rejects malformed responses and fabricated provenance without exposing the body", async () => {
  const f = await fixture("malformed response", "viewer");
  const id = (await submit(f, randomUUID(), "viewer").expect(202)).body
    .reviewId as string;
  const execution = await claim(database, id, settings);
  assert.ok(execution);
  const client = aiClient({ url: endpoint, secret }, 3500);
  const response = await client(execution.payload);
  const corrupted = structuredClone(response);
  corrupted.findings[0].provenance[0].runId = randomUUID();
  expect(() => validateResult(corrupted, execution.payload)).toThrow(
    "AI_INVALID_RESPONSE",
  );
  const malformed = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"invalid": "synthetic-private-response"}');
  });
  malformed.listen(0, "127.0.0.1");
  await once(malformed, "listening");
  try {
    const address = malformed.address();
    assert.ok(address && typeof address === "object");
    const broken = aiClient(
      { url: new URL(`http://127.0.0.1:${address.port}`), secret },
      3500,
    );
    await expect(broken(execution.payload)).rejects.toThrow(
      /^AI_INVALID_RESPONSE$/,
    );
    expect(await database.finding.count({ where: { reviewId: id } })).toBe(0);
    expect(await persist(database, execution.payload, response)).toBe(true);
  } finally {
    malformed.close();
    await once(malformed, "close");
  }
});

it.runIf(live)(
  "opt-in synthetic live Groq review",
  async () => {
    const f = await fixture(
      "export function sum(a: number, b: number) { return a - b; }",
    );
    const id = (
      await submit(f, randomUUID(), "owner", ["BUG_DETECTION"]).expect(202)
    ).body.reviewId as string;
    await dispatch(database, queue);
    worker = startReviewWorker(
      connection,
      database,
      aiClient({ url: endpoint, secret }, settings.timeout),
      { ...settings, attempts: 1 },
      prefix,
    );
    const row = await waitUntil(
      () =>
        database.aIReview.findFirst({
          where: { id, status: { in: ["COMPLETED", "PARTIAL", "FAILED"] } },
          include: { agentRuns: true },
        }),
      settings.timeout + 3000,
    );
    expect(row.status).toBe("COMPLETED");
    expect(row.agentRuns).toHaveLength(1);
    expect(row.agentRuns[0]).toMatchObject({
      provider: "groq",
      status: "COMPLETED",
    });
    const findings = await database.finding.count({ where: { reviewId: id } });
    console.log(
      JSON.stringify({
        status: row.status,
        provider: "groq",
        model: row.agentRuns[0].model,
        findings,
      }),
    );
  },
  65000,
);

it("honors a bounded Retry-After response without allowing an early second claim", async () => {
  const f = await fixture("retry-after", "viewer");
  const accepted = await submit(f, randomUUID(), "viewer", [
    "BUG_DETECTION",
  ]).expect(202);
  const id = accepted.body.reviewId as string;
  const source = createServer((_req, res) => {
    res.writeHead(429, { "Retry-After": "30" });
    res.end();
  });
  source.listen(0, "127.0.0.1");
  await once(source, "listening");
  try {
    const address = source.address();
    assert.ok(address && typeof address === "object");
    const before = Date.now();
    await executeReview(
      database,
      id,
      aiClient(
        { url: new URL(`http://127.0.0.1:${address.port}`), secret },
        3500,
      ),
      settings,
    );
    const state = await database.aIReview.findUniqueOrThrow({ where: { id } });
    expect(state).toMatchObject({
      status: "QUEUED",
      failureCode: "AI_RATE_LIMIT",
      executionCount: 1,
    });
    expect(state.nextExecutionAt!.getTime()).toBeGreaterThanOrEqual(
      before + 30000,
    );
    expect(await claim(database, id, settings)).toBeUndefined();
  } finally {
    source.close();
    await once(source, "close");
  }
});

it.runIf(process.env.DEVCOLAB_REVIEW_TEST_MODE === "performance")(
  "deterministic review performance sample",
  async () => {
    type WorkerTiming = {
      event: string;
      reviewId: string;
      durationMs?: number;
      queueWaitMs?: number;
    };
    const entries: WorkerTiming[] = [];
    const original = console.info.bind(console);
    const spy = vi
      .spyOn(console, "info")
      .mockImplementation((message: unknown) => {
        if (typeof message === "string" && message.startsWith("{")) {
          const event = JSON.parse(message);
          if (event.service === "collab-server")
            entries.push(event as WorkerTiming);
        }
      });
    vi.stubEnv("AI_REVIEW_LOG_JSON", "1");
    worker = startReviewWorker(
      connection,
      database,
      aiClient({ url: endpoint, secret }, settings.timeout),
      { ...settings, concurrency: 2 },
      prefix,
    );
    let current: Promise<void> | undefined;
    const tick = setInterval(() => {
      if (!current)
        current = dispatch(database, queue).finally(() => {
          current = undefined;
        });
    }, 25);
    const users = ["owner", "contributor"];
    async function sample(index: number) {
      const user = users[index % users.length];
      const f = await fixture("synthetic benchmark source", user);
      const started = performance.now();
      const accepted = await submit(f, randomUUID(), user, [
        "BUG_DETECTION",
      ]).expect(202);
      const submitMs = performance.now() - started;
      const id = accepted.body.reviewId as string;
      const row = await terminal(id);
      const retrieved = performance.now();
      const review = await call("get", f.url + "/reviews/" + id, user).expect(
        200,
      );
      expect(review.body.status).toBe(row.status);
      const claim = entries.find(
        (item) => item.reviewId === id && item.event === "review_claimed",
      );
      const http = entries.find(
        (item) => item.reviewId === id && item.event === "review_http_finished",
      );
      const persistence = entries.find(
        (item) =>
          item.reviewId === id && item.event === "review_result_persisted",
      );
      assert.ok(
        claim?.queueWaitMs !== undefined &&
          http?.durationMs !== undefined &&
          persistence?.durationMs !== undefined,
      );
      expect(row.agentRuns).toHaveLength(1);
      return {
        completed: row.status === "COMPLETED",
        submitMs,
        queueMs: claim.queueWaitMs,
        workerMs: row.completedAt!.getTime() - row.startedAt!.getTime(),
        httpMs: http.durationMs,
        persistenceMs: persistence.durationMs,
        resultGetMs: performance.now() - retrieved,
        endToEndMs: performance.now() - started,
      };
    }
    try {
      const warmup = await Promise.all([sample(0), sample(1)]);
      warmup.push(...(await Promise.all([sample(2), sample(3)])));
      const start = performance.now();
      const runs: Awaited<ReturnType<typeof sample>>[] = [];
      for (let index = 0; index < 24; index += 2)
        runs.push(...(await Promise.all([sample(index), sample(index + 1)])));
      const elapsedMs = performance.now() - start;
      const summarize = (values: number[]) => {
        values.sort((a, b) => a - b);
        const percentile = (p: number) =>
          Number(values[Math.ceil(values.length * p) - 1].toFixed(2));
        return {
          p50: percentile(0.5),
          p95: percentile(0.95),
          max: percentile(1),
        };
      };
      const completed = runs.filter((row) => row.completed).length;
      original(
        JSON.stringify({
          kind: "devcolab-deterministic-load",
          samples: runs.length,
          warmup: warmup.length,
          warmupEndToEndMs: summarize(warmup.map((row) => row.endToEndMs)),
          concurrency: 2,
          dispatchIntervalMs: 25,
          fixtureDelayMs: 120,
          agentCount: 1,
          host: {
            platform: platform(),
            release: release(),
            arch: arch(),
            logicalParallelism: availableParallelism(),
          },
          completed,
          failures: runs.length - completed,
          completedPerSecond: completed / (elapsedMs / 1000),
          latencyMs: Object.fromEntries(
            (
              [
                "submitMs",
                "queueMs",
                "workerMs",
                "httpMs",
                "persistenceMs",
                "resultGetMs",
                "endToEndMs",
              ] as const
            ).map((key) => [key, summarize(runs.map((row) => row[key]))]),
          ),
        }),
      );
      expect(completed).toBe(24);
    } finally {
      clearInterval(tick);
      await current;
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  },
  40000,
);
