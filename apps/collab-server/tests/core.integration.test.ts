import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import request, { type Response } from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { readAuthSettings } from "../src/auth/settings.js";
import { readCoreSettings } from "../src/core/settings.js";
import { createInfrastructure } from "../src/infra/index.js";

const slug = process.env.AUTH_TEST_RUN;
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
if (
  !slug ||
  !/^devcolab_auth_test_[a-f0-9]{16}$/.test(slug) ||
  !databaseUrl ||
  !redisUrl
)
  throw new Error("Use pnpm test:core");
const pg = new URL(databaseUrl);
const cache = new URL(redisUrl);
if (
  pg.pathname !== `/${slug}` ||
  pg.hostname !== "127.0.0.1" ||
  pg.port !== "5433" ||
  cache.hostname !== "127.0.0.1" ||
  cache.port !== "6380"
)
  throw new Error("Unsafe test target");
const namespace = `devcolab:core:test:${slug}`;
const infra = createInfrastructure({ databaseUrl, redisUrl });
const database = infra.database;
const redis = infra.redis;
assert.ok(database && redis);
const db = database;
const settings = readAuthSettings({
  AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
  AUTH_RATE_REGISTER_LIMIT: "100",
  AUTH_RATE_LOGIN_LIMIT: "100",
});
const limits = readCoreSettings({});
const api = request(createApp(infra, settings, namespace, limits));
const origin = "http://127.0.0.1:3002";
const password = "a test-only passphrase";
const users: Record<string, { id: string; cookie: string }> = {};

function postAuth(path: string) {
  return api
    .post(`/api/auth/${path}`)
    .set("Origin", origin)
    .set("X-DevColab-CSRF", "1");
}

function call(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  user = "owner",
  client = api,
) {
  return client[method](`/api${path}`)
    .set("Origin", origin)
    .set("X-DevColab-CSRF", "1")
    .set("Cookie", users[user].cookie);
}

function code(response: Response, value: string) {
  expect(response.body.error.code).toBe(value);
}

async function create(title = "Workspace", user = "owner") {
  const result = await call("post", "/sessions", user)
    .send({ title })
    .expect(201);
  return `/sessions/${result.body.id}`;
}
async function addMember(session: string, who: string, role = "REVIEWER") {
  return call("post", session + "/members")
    .send({ email: `${who}@example.invalid`, role })
    .expect(201);
}
async function addFile(session: string, path = "src/main.ts", user = "owner") {
  const result = await call("post", session + "/files", user)
    .send({ path, language: "typescript", source: "one\ntwo\nthree" })
    .expect(201);
  return `${session}/files/${result.body.id}`;
}
function last(path: string) {
  return path.split("/").at(-1)!;
}

beforeAll(async () => {
  for (const name of [
    "owner",
    "reviewer",
    "viewer",
    "outsider",
    "dash",
    "empty",
  ]) {
    const body = { email: `${name}@example.invalid`, password };
    const registration = await postAuth("register")
      .send({ ...body, displayName: name })
      .expect(201);
    const login = await postAuth("login").send(body).expect(200);
    const cookies: unknown = login.headers["set-cookie"];
    assert.ok(Array.isArray(cookies));
    const cookie = cookies.find(
      (value: unknown) =>
        typeof value === "string" && value.startsWith("devcolab_access="),
    );
    assert.ok(typeof cookie === "string");
    users[name] = {
      id: registration.body.user.id,
      cookie: cookie.split(";")[0],
    };
  }
});

afterAll(async () => {
  try {
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(
        cursor,
        "MATCH",
        `${namespace}:*`,
        "COUNT",
        100,
      );
      if (keys.length) await redis.del(...keys);
      cursor = next;
    } while (cursor !== "0");
    expect(await redis.keys(`${namespace}:*`)).toEqual([]);
  } finally {
    await infra.close();
  }
});

describe("sessions", () => {
  it("creates an owner membership atomically and validates session fields", async () => {
    await call("post", "/sessions").send({ title: "  " }).expect(400);
    await call("post", "/sessions")
      .send({ title: "x".repeat(121) })
      .expect(400);
    const session = await create("  Session with owner  ");
    const row = await db.reviewSession.findUniqueOrThrow({
      where: { id: last(session) },
      include: { members: true },
    });
    expect(row.title).toBe("Session with owner");
    expect(row.members).toHaveLength(1);
    expect(row.members[0]).toMatchObject({
      userId: users.owner.id,
      revokedAt: null,
    });
  });

  it("rolls back session creation when the nested membership insert fails", async () => {
    await db.$executeRaw`CREATE FUNCTION core_test_reject_member() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM "ReviewSession" WHERE id = NEW."sessionId" AND title = 'Rollback fixture') THEN
          RAISE unique_violation USING MESSAGE = 'Synthetic rollback';
        END IF;
        RETURN NEW;
      END $$`;
    await db.$executeRaw`CREATE TRIGGER core_test_reject_member BEFORE INSERT ON "SessionMember"
      FOR EACH ROW EXECUTE FUNCTION core_test_reject_member()`;
    try {
      await call("post", "/sessions")
        .send({ title: "Rollback fixture" })
        .expect(409);
      expect(
        await db.reviewSession.count({ where: { title: "Rollback fixture" } }),
      ).toBe(0);
    } finally {
      await db.$executeRaw`DROP TRIGGER core_test_reject_member ON "SessionMember"`;
      await db.$executeRaw`DROP FUNCTION core_test_reject_member()`;
    }
  });

  it("filters, sorts and paginates accessible sessions only", async () => {
    const first = await create("Pagination Alpha");
    const other = await create("Pagination Beta");
    await addMember(first, "viewer", "VIEWER");
    await addMember(other, "viewer", "VIEWER");
    await create("Pagination Hidden");
    const result = await call(
      "get",
      "/sessions?search=pagination&status=ACTIVE&sort=title&limit=1",
      "viewer",
    ).expect(200);
    expect(result.body).toMatchObject({
      items: [{ id: last(first) }],
      page: { offset: 0, limit: 1, nextOffset: 1 },
    });
    const second = await call(
      "get",
      "/sessions?search=Pagination&sort=title&limit=1&offset=1",
      "viewer",
    ).expect(200);
    expect(second.body.items).toMatchObject([{ id: last(other) }]);
    await call("get", "/sessions?limit=101", "viewer").expect(400);
  });

  it("restricts session updates and archive/restore to owners and preserves reads", async () => {
    const session = await create();
    await addMember(session, "reviewer");
    await call("get", session, "outsider").expect(403);
    await call("patch", session, "reviewer")
      .send({ title: "Forbidden" })
      .expect(403);
    await call("post", session + "/archive", "reviewer").expect(403);
    const updated = await call("patch", session)
      .send({ title: "Updated", description: "A description" })
      .expect(200);
    expect(updated.body).toMatchObject({
      title: "Updated",
      description: "A description",
    });
    const file = await addFile(session);
    const archived = await call("post", session + "/archive").expect(200);
    expect(archived.body.status).toBe("ARCHIVED");
    await call("get", file, "reviewer").expect(200);
    code(
      await call("patch", file)
        .send({ expectedRevision: 1, source: "blocked" })
        .expect(409),
      "INVALID_LIFECYCLE",
    );
    await call("post", session + "/members")
      .send({ email: "viewer@example.invalid", role: "VIEWER" })
      .expect(409);
    await call("post", session + "/restore", "reviewer").expect(403);
    expect(
      (await call("post", session + "/restore").expect(200)).body.status,
    ).toBe("ACTIVE");
    await call("post", session + "/restore").expect(409);
  });
});

describe("membership", () => {
  it("adds exact users, blocks duplicate and unsafe role operations, revokes and reactivates membership", async () => {
    const session = await create();
    const result = await call("post", session + "/members")
      .send({ email: " REVIEWER@EXAMPLE.INVALID ", role: "REVIEWER" })
      .expect(201);
    expect(result.body).toMatchObject({
      userId: users.reviewer.id,
      role: "REVIEWER",
      user: { displayName: "reviewer" },
    });
    expect(result.body.user).toEqual({ displayName: "reviewer" });
    await call("post", session + "/members")
      .send({ email: "reviewer@example.invalid", role: "REVIEWER" })
      .expect(409);
    await call("post", session + "/members")
      .send({ email: "unknown@example.invalid", role: "VIEWER" })
      .expect(404);
    await call("post", session + "/members")
      .send({ email: "devcolab-owner@example.invalid", role: "VIEWER" })
      .expect(404);
    await call("post", session + "/members")
      .send({ email: "viewer@example.invalid", role: "OWNER" })
      .expect(400);
    await call("patch", session + `/members/${users.owner.id}`)
      .send({ role: "VIEWER" })
      .expect(403);
    await call("delete", session + `/members/${users.owner.id}`).expect(403);
    await call("patch", session + `/members/${users.reviewer.id}`, "reviewer")
      .send({ role: "VIEWER" })
      .expect(403);
    await call("patch", session + `/members/${users.reviewer.id}`)
      .send({ role: "VIEWER" })
      .expect(200);
    await call("delete", session + `/members/${users.reviewer.id}`).expect(204);
    await call("get", session, "reviewer").expect(403);
    expect(
      (await call("get", session + "/members").expect(200)).body.items,
    ).toHaveLength(1);
    await addMember(session, "reviewer");
    await call("get", session, "reviewer").expect(200);
  });

  it("rechecks membership after waiting for a concurrent revocation lock", async () => {
    const session = await create();
    await addMember(session, "reviewer");
    const file = await addFile(session);
    let finish: () => void = () => {};
    let signal: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const transaction = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ReviewSession" WHERE id=${last(session)}::uuid FOR UPDATE`;
      await tx.sessionMember.update({
        where: {
          sessionId_userId: {
            sessionId: last(session),
            userId: users.reviewer.id,
          },
        },
        data: { revokedAt: new Date() },
      });
      signal();
      await hold;
    });
    await locked;
    const writing = call("patch", file, "reviewer")
      .send({ expectedRevision: 1, source: "should not persist" })
      .then((res) => res);
    try {
      let waiting = false;
      for (let n = 0; n < 40; n++) {
        const [row] = await db.$queryRaw<
          { waiting: boolean }[]
        >`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%') AS waiting`;
        if (row.waiting) {
          waiting = true;
          break;
        }
        await delay(20);
      }
      expect(waiting).toBe(true);
    } finally {
      finish();
      await transaction;
    }
    expect((await writing).status).toBe(403);
    expect(await db.fileRevision.count({ where: { fileId: last(file) } })).toBe(
      1,
    );
  });
});

describe("files and revisions", () => {
  it("creates the initial revision, validates limits and paths, and enforces role permissions", async () => {
    const session = await create();
    await addMember(session, "reviewer");
    await addMember(session, "viewer", "VIEWER");
    const file = await addFile(session, "src/main.ts", "reviewer");
    const loaded = await call("get", file, "viewer").expect(200);
    expect(loaded.body.currentRevision).toMatchObject({
      version: 1,
      source: "one\ntwo\nthree",
    });
    await call("get", file, "outsider").expect(403);
    await call("post", session + "/files", "viewer")
      .send({ path: "v.ts", language: "typescript", source: "" })
      .expect(403);
    await call("post", session + "/files")
      .send({ path: "../unsafe", language: "typescript", source: "" })
      .expect(400);
    await call("post", session + "/files")
      .send({ path: "src/main.ts", language: "typescript", source: "" })
      .expect(409);
    await call("post", session + "/files")
      .send({
        path: "big.ts",
        language: "typescript",
        source: "é".repeat(65537),
      })
      .expect(413);
    expect(
      (await call("get", session + "/files").expect(200)).body.items,
    ).toHaveLength(1);
    expect(
      await db.fileRevision.count({ where: { sessionId: last(session) } }),
    ).toBe(1);
  });

  it("commits only one simultaneous update, preserves history and archives without deleting", async () => {
    const session = await create();
    const file = await addFile(session);
    const updates = await Promise.all([
      call("patch", file).send({
        expectedRevision: 1,
        path: "renamed.ts",
        language: "javascript",
        source: "first edit",
      }),
      call("patch", file).send({
        expectedRevision: 1,
        path: "renamed.ts",
        language: "javascript",
        source: "second edit",
      }),
    ]);
    expect(updates.map((res) => res.status).sort()).toEqual([200, 409]);
    code(
      updates.find((res) => res.status === 409)!,
      "REVISION_CONFLICT",
    );
    const current = await call("get", file + "/revisions/current").expect(200);
    expect(current.body).toMatchObject({
      version: 2,
      path: "renamed.ts",
      language: "javascript",
    });
    const historical = await call("get", file + "/revisions/1").expect(200);
    expect(historical.body).toMatchObject({
      version: 1,
      path: "src/main.ts",
      source: "one\ntwo\nthree",
    });
    await call("patch", file)
      .send({ expectedRevision: 1, source: "stale" })
      .expect(409);
    expect(
      (await call("get", file + "/revisions").expect(200)).body.items.map(
        (item: { version: number }) => item.version,
      ),
    ).toEqual([2, 1]);
    await call("delete", file).send({ expectedRevision: 2 }).expect(204);
    expect(
      (await call("get", session + "/files").expect(200)).body.items,
    ).toEqual([]);
    await call("get", file + "/revisions/1").expect(200);
    await call("patch", file)
      .send({ expectedRevision: 2, source: "archived" })
      .expect(409);
  });

  it("rolls back a rename conflict and rejects files from another accessible session", async () => {
    const one = await create();
    const two = await create();
    const file = await addFile(one);
    await addFile(one, "existing.ts");
    await call("patch", file)
      .send({
        expectedRevision: 1,
        path: "existing.ts",
        source: "not committed",
      })
      .expect(409);
    expect(await db.fileRevision.count({ where: { fileId: last(file) } })).toBe(
      1,
    );
    expect((await call("get", file).expect(200)).body.path).toBe("src/main.ts");
    await call("get", two + `/files/${last(file)}/revisions/1`).expect(404);
  });
});

describe("comments", () => {
  it("anchors line and range comments to exact revisions and preserves former attribution", async () => {
    const session = await create();
    await addMember(session, "reviewer");
    await addMember(session, "viewer", "VIEWER");
    const file = await addFile(session);
    const first = await call("post", file + "/comments", "reviewer")
      .send({ version: 1, startLine: 1, content: "<b>plain text</b>" })
      .expect(201);
    const path = file + `/comments/${first.body.id}`;
    expect(first.body).toMatchObject({
      version: 1,
      startLine: 1,
      endLine: 1,
      content: "<b>plain text</b>",
    });
    await call("post", file + "/comments", "reviewer")
      .send({ version: 1, startLine: 2, endLine: 3, content: "Range" })
      .expect(201);
    await call("post", file + "/comments", "viewer")
      .send({ version: 1, startLine: 1, content: "No" })
      .expect(403);
    await call("post", file + "/comments")
      .send({ version: 1, startLine: 4, content: "Beyond" })
      .expect(400);
    await call("post", file + "/comments")
      .send({ version: 2, startLine: 1, content: "No revision" })
      .expect(404);
    await call("patch", path).send({ content: "Cannot rewrite" }).expect(403);
    await call("patch", path, "reviewer")
      .send({ content: "Edited" })
      .expect(200);
    await call("patch", path).send({ resolved: true }).expect(200);
    expect(
      (
        await call("get", file + "/comments?resolved=true&version=1").expect(
          200,
        )
      ).body.items,
    ).toHaveLength(1);
    await call("patch", path, "reviewer").send({ resolved: false }).expect(200);
    await call("patch", file)
      .send({ expectedRevision: 1, source: "new text" })
      .expect(200);
    expect(
      (await call("get", file + "/comments?version=2").expect(200)).body.items,
    ).toEqual([]);
    const other = await create();
    const otherFile = await addFile(other);
    await call("patch", otherFile + `/comments/${first.body.id}`)
      .send({ resolved: true })
      .expect(404);
    await call("delete", session + `/members/${users.reviewer.id}`).expect(204);
    await call("get", file + "/comments", "reviewer").expect(403);
    expect(
      (await call("get", file + "/comments?version=1").expect(200)).body
        .items[0].authorId,
    ).toBe(users.reviewer.id);
    await call("delete", path).expect(204);
    expect(
      (await call("get", file + "/comments?version=1").expect(200)).body.items,
    ).toHaveLength(1);
    expect(
      (await db.comment.findUniqueOrThrow({ where: { id: first.body.id } }))
        .deletedAt,
    ).toBeInstanceOf(Date);
  });
});

describe("AI history and dashboard", () => {
  it("returns seeded history, filtered findings and exact source without internal fields", async () => {
    const seeded = await db.aIReview.findFirstOrThrow({
      where: { status: "COMPLETED" },
      include: { agentRuns: true, files: true },
    });
    const session = `/sessions/${seeded.sessionId}`;
    await db.sessionMember.create({
      data: {
        sessionId: seeded.sessionId,
        userId: users.viewer.id,
        role: "VIEWER",
      },
    });
    const history = session + `/reviews/${seeded.id}`;
    expect(
      (await call("get", session + "/reviews", "viewer").expect(200)).body
        .items,
    ).toMatchObject([{ id: seeded.id, status: "COMPLETED" }]);
    const detail = await call("get", history, "viewer").expect(200);
    expect(detail.body).not.toHaveProperty("failureCode");
    expect(detail.body).not.toHaveProperty("queueJobId");
    expect(detail.body.findings).toContainEqual({
      severity: "MEDIUM",
      count: 1,
    });
    expect(detail.body.executions).toContainEqual({
      status: "COMPLETED",
      count: 1,
    });
    const agents = await call("get", history + "/agents", "viewer").expect(200);
    expect(agents.body.items[0]).not.toHaveProperty("failureCode");
    await call(
      "get",
      history + `/agents/${seeded.agentRuns[0].id}`,
      "viewer",
    ).expect(200);
    const findings = await call(
      "get",
      history +
        `/findings?severity=MEDIUM&agent=BUG_DETECTION&fileId=${seeded.files[0].fileId}`,
      "viewer",
    ).expect(200);
    expect(findings.body.items).toMatchObject([
      { severity: "MEDIUM", reviewedFile: { version: 1 } },
    ]);
    expect(
      (
        await call("get", history + "/findings?severity=HIGH", "viewer").expect(
          200,
        )
      ).body.items,
    ).toEqual([]);
    await call("get", history + "/files", "viewer").expect(200);
    const source = await call(
      "get",
      history + `/files/${seeded.files[0].fileId}`,
      "viewer",
    ).expect(200);
    expect(source.body.revision).toMatchObject({
      version: 1,
      path: "src/example.ts",
    });
    expect(source.body.revision.source.length).toBeGreaterThan(1);
    await call("get", history, "outsider").expect(403);
    const other = await create();
    await call("get", other + `/reviews/${seeded.id}/findings`).expect(404);
  });

  it("aggregates owned, shared, and archived sessions while excluding inaccessible data", async () => {
    const empty = await call("get", "/dashboard", "empty").expect(200);
    expect(empty.body).toMatchObject({
      owned: 0,
      shared: 0,
      files: 0,
      reviews: 0,
      openComments: 0,
      recentSessions: [],
      recentReviews: [],
    });
    const owned = await create("Dashboard owned", "dash");
    const shared = await create("Dashboard shared");
    await addMember(shared, "dash", "VIEWER");
    const file = await addFile(shared);
    await call("post", file + "/comments")
      .send({ version: 1, startLine: 1, content: "Open" })
      .expect(201);
    await call("post", owned + "/archive", "dash").expect(200);
    const seeded = await db.aIReview.findFirstOrThrow({
      where: { status: "COMPLETED" },
    });
    await db.sessionMember.create({
      data: {
        sessionId: seeded.sessionId,
        userId: users.dash.id,
        role: "VIEWER",
      },
    });
    const result = await call("get", "/dashboard", "dash").expect(200);
    expect(result.body).toMatchObject({
      owned: 1,
      shared: 2,
      active: 2,
      archived: 1,
      closed: 0,
      files: 2,
      reviews: 1,
      openComments: 2,
    });
    expect(result.body.recentSessions).toHaveLength(3);
    expect(result.body.recentReviews).toMatchObject([{ id: seeded.id }]);
  });
});

describe("security and budgets", () => {
  it("enforces auth, CSRF, CORS, validation and concealed inaccessible sessions", async () => {
    await api.get("/api/sessions").expect(401);
    await api
      .post("/api/sessions")
      .set("Origin", origin)
      .set("Cookie", users.owner.cookie)
      .send({ title: "Missing CSRF" })
      .expect(403);
    await api
      .patch(`/api/sessions/${randomUUID()}`)
      .set("Origin", "https://untrusted.invalid")
      .set("X-DevColab-CSRF", "1")
      .set("Cookie", users.owner.cookie)
      .send({ title: "Denied" })
      .expect(403);
    await api
      .options("/api/sessions")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "PATCH")
      .expect(204)
      .expect("Access-Control-Allow-Origin", origin);
    await call("get", "/sessions/invalid").expect(403);
    await call("get", `/sessions/${randomUUID()}`).expect(403);
    await call("get", "/sessions?sort=invalid").expect(400);
  });

  it("enforces configured ownership budgets and Redis throttling", async () => {
    const limited = request(
      createApp(infra, settings, `${namespace}:limited`, {
        ...limits,
        sessions: 1,
        reads: 1,
      }),
    );
    await call("post", "/sessions", "empty", limited)
      .send({ title: "Within quota" })
      .expect(201);
    code(
      await call("post", "/sessions", "empty", limited)
        .send({ title: "Beyond quota" })
        .expect(409),
      "RESOURCE_LIMIT",
    );
    await call("get", "/sessions", "empty", limited).expect(200);
    await call("get", "/sessions", "empty", limited)
      .expect(429)
      .expect("Retry-After", /^\d+$/);
  });

  it("sanitizes database dependency failures and fails closed without Redis", async () => {
    const brokenPg = new URL(pg);
    const brokenRedis = new URL(cache);
    brokenPg.port = "1";
    brokenRedis.port = "1";
    const badDb = createInfrastructure({
      databaseUrl: brokenPg.href,
      redisUrl,
    });
    const badCache = createInfrastructure({
      databaseUrl,
      redisUrl: brokenRedis.href,
    });
    try {
      code(
        await call(
          "get",
          "/sessions",
          "owner",
          request(createApp(badDb, settings, namespace)),
        ).expect(503),
        "SERVICE_UNAVAILABLE",
      );
      code(
        await call(
          "post",
          "/sessions",
          "owner",
          request(createApp(badCache, settings, namespace)),
        )
          .send({ title: "Unavailable" })
          .expect(503),
        "SERVICE_UNAVAILABLE",
      );
    } finally {
      await Promise.all([badDb.close(), badCache.close()]);
    }
  });
});
