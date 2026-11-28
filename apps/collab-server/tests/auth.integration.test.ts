import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import { SignJWT } from "jose";
import request, { type Response } from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requireReviewPermission } from "../src/auth/authorization.js";
import { accessCookie, refreshCookie } from "../src/auth/cookies.js";
import { handleAuthError } from "../src/auth/errors.js";
import { requireAuth } from "../src/auth/middleware.js";
import { createAuthService } from "../src/auth/service.js";
import { readAuthSettings } from "../src/auth/settings.js";
import { parseRefreshToken, refreshHash } from "../src/auth/tokens.js";
import { createInfrastructure } from "../src/infra/index.js";

const slug = process.env.AUTH_TEST_RUN;
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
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
  throw new Error(
    "Use pnpm test:auth to provision isolated test infrastructure",
  );
}
const namespace = `devcolab:auth:test:${slug}`;
const infra = createInfrastructure({ databaseUrl, redisUrl });
const { database: db, redis } = infra;
assert.ok(db && redis);
const settings = readAuthSettings({
  AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
  AUTH_RATE_REGISTER_LIMIT: "100",
  AUTH_RATE_LOGIN_LIMIT: "100",
  AUTH_RATE_ACCOUNT_LIMIT: "100",
});
const key = settings.signingKey;
assert.ok(key);
const api = request(createApp(infra, settings, namespace));
const origin = "http://127.0.0.1:3002";
const password = "another test passphrase";
const credentials = { email: "owner@example.invalid", password };
const loginFailure = {
  error: { code: "UNAUTHORIZED", message: "Authentication required" },
};

function post(path: string, apiInstance = api) {
  return apiInstance
    .post(`/api/auth/${path}`)
    .set("Origin", origin)
    .set("X-DevColab-CSRF", "1");
}

function cookies(response: Response): string[] {
  const value: unknown = response.headers["set-cookie"];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function credential(response: Response, name: string): string {
  const raw = cookies(response)
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(";")[0];
  assert.ok(raw, "Expected authentication cookie");
  return raw;
}

async function login(email = credentials.email) {
  const response = await post("login").send({ email, password }).expect(200);
  return {
    response,
    access: credential(response, accessCookie),
    refresh: credential(response, refreshCookie),
  };
}

function sessionId(refresh: string): string {
  const parsed = parseRefreshToken(refresh.slice(refreshCookie.length + 1));
  assert.ok(parsed);
  return parsed.sessionId;
}

beforeAll(async () => {
  expect(await redis.ping()).toBe("PONG");
  for (const email of [
    credentials.email,
    "reviewer@example.invalid",
    "viewer@example.invalid",
    "outsider@example.invalid",
  ]) {
    await post("register")
      .send({ email, password, displayName: "Test User" })
      .expect(201);
  }
  await db.user.create({
    data: {
      email: "disabled@example.invalid",
      displayName: "Disabled Fixture",
      passwordHash: "!seed-login-disabled",
    },
  });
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

describe("registration and login", () => {
  it("normalizes registration, hashes the password, and issues no cookies", async () => {
    const result = await post("register")
      .send({
        email: "  NEW@Example.Invalid ",
        password,
        displayName: "  Local Name  ",
      })
      .expect(201);
    expect(result.body).toEqual({
      user: {
        id: expect.any(String),
        email: "new@example.invalid",
        displayName: "Local Name",
      },
    });
    expect(cookies(result)).toEqual([]);
    const stored = await db.user.findUniqueOrThrow({
      where: { email: "new@example.invalid" },
    });
    expect(
      stored.passwordHash.startsWith("$argon2id$") &&
        stored.passwordHash !== password,
    ).toBe(true);
  });

  it.each([
    ["invalid email", { email: "broken", displayName: "Local", password }],
    [
      "short password",
      {
        email: "short@example.invalid",
        displayName: "Local",
        password: "short",
      },
    ],
    [
      "large password",
      {
        email: "large@example.invalid",
        displayName: "Local",
        password: "é".repeat(513),
      },
    ],
    ["missing display name", { email: "missing@example.invalid", password }],
  ])("rejects registration with %s", async (_name, input) => {
    await post("register")
      .send(input)
      .expect(400, {
        error: { code: "INVALID_REQUEST", message: "Invalid request body" },
      });
  });

  it("handles normalized duplicate registration and concurrent inserts", async () => {
    await post("register")
      .send({
        ...credentials,
        email: " OWNER@Example.Invalid ",
        displayName: "Duplicate",
      })
      .expect(409);
    const body = {
      ...credentials,
      email: "race@example.invalid",
      displayName: "Race",
    };
    const results = await Promise.all([
      post("register").send(body),
      post("register").send(body),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await db.user.count({ where: { email: body.email } })).toBe(1);
  });

  it("returns the same failure for wrong password, unknown user, and disabled hash", async () => {
    await post("login")
      .send({ ...credentials, password: "a wrong password phrase" })
      .expect(401, loginFailure);
    await post("login")
      .send({ ...credentials, email: "unknown@example.invalid" })
      .expect(401, loginFailure);
    await post("login")
      .send({ ...credentials, email: "disabled@example.invalid" })
      .expect(401, loginFailure);
    await post("login").send({ email: credentials.email }).expect(400);
  });

  it("returns a public profile, sends host-only cookies, and persists only a refresh digest", async () => {
    const { response, access, refresh } = await login(
      " OWNER@EXAMPLE.INVALID ",
    );
    expect(response.body).toEqual({
      user: {
        id: expect.any(String),
        email: credentials.email,
        displayName: "Test User",
      },
    });
    const attributes = cookies(response).map((cookie) =>
      cookie.split("; ").slice(1),
    );
    expect(attributes[0]).toEqual(
      expect.arrayContaining([
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        "Max-Age=900",
      ]),
    );
    expect(attributes[1]).toEqual(
      expect.arrayContaining(["HttpOnly", "SameSite=Strict", "Path=/api/auth"]),
    );
    expect(
      attributes.flat().some((part) => /^Domain=|^Secure$/.test(part)),
    ).toBe(false);
    const row = await db.authSession.findUniqueOrThrow({
      where: { id: sessionId(refresh) },
    });
    expect(
      row.refreshHash === refreshHash(refresh.slice(refreshCookie.length + 1)),
    ).toBe(true);
    expect(row.revokedAt).toBeNull();
    await api
      .get("/api/auth/me")
      .set("Cookie", access)
      .expect(200, response.body);
    await api.get("/api/auth/me").expect(401, loginFailure);
    await api
      .get("/api/auth/me")
      .set("Cookie", `${accessCookie}=broken`)
      .expect(401, loginFailure);
  });
});

describe("refresh and revocation", () => {
  it("rotates once under concurrency, rejects replay without clearing the winner, and preserves expiry", async () => {
    const { refresh } = await login();
    const id = sessionId(refresh);
    const before = await db.authSession.findUniqueOrThrow({ where: { id } });
    const attempts = await Promise.all([
      post("refresh").set("Cookie", refresh),
      post("refresh").set("Cookie", refresh),
    ]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 401]);
    const winner = attempts.find((response) => response.status === 200);
    const loser = attempts.find((response) => response.status === 401);
    assert.ok(winner && loser);
    expect(cookies(loser)).toEqual([]);
    const next = credential(winner, refreshCookie);
    expect(next !== refresh).toBe(true);
    const after = await db.authSession.findUniqueOrThrow({ where: { id } });
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.rotatedAt).toBeInstanceOf(Date);
    expect(
      after.refreshHash === refreshHash(next.slice(refreshCookie.length + 1)),
    ).toBe(true);
    await post("refresh").set("Cookie", refresh).expect(401, loginFailure);
    await post("refresh").set("Cookie", next).expect(200);
  });

  it("rejects expired database sessions for both refresh and access", async () => {
    const { access, refresh } = await login();
    await db.authSession.update({
      where: { id: sessionId(refresh) },
      data: {
        createdAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    await post("refresh").set("Cookie", refresh).expect(401, loginFailure);
    await api
      .get("/api/auth/me")
      .set("Cookie", access)
      .expect(401, loginFailure);
  });

  it("logs out via refresh fallback, clears matching cookies, and is safe to retry", async () => {
    const { access, refresh } = await login();
    const user = await db.user.findUniqueOrThrow({
      where: { email: credentials.email },
    });
    const expired = await new SignJWT({ sid: sessionId(refresh) })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(user.id)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 10)
      .setExpirationTime("0 seconds")
      .setIssuer(settings.issuer)
      .setAudience(settings.audience)
      .sign(key!);
    await api
      .get("/api/auth/me")
      .set("Cookie", `${accessCookie}=${expired}`)
      .expect(401);
    const response = await post("logout")
      .set("Cookie", [`${accessCookie}=${expired}`, refresh])
      .expect(204);
    const attributes = cookies(response).map((cookie) =>
      cookie.split("; ").slice(1),
    );
    expect(attributes[0]).toEqual(
      expect.arrayContaining(["Path=/", "HttpOnly", "SameSite=Strict"]),
    );
    expect(attributes[1]).toEqual(
      expect.arrayContaining(["Path=/api/auth", "HttpOnly", "SameSite=Strict"]),
    );
    expect(
      attributes.every((items) =>
        items.some((item) => item.startsWith("Expires=Thu, 01 Jan 1970")),
      ),
    ).toBe(true);
    const row = await db.authSession.findUniqueOrThrow({
      where: { id: sessionId(refresh) },
    });
    expect(row.revokedAt).toBeInstanceOf(Date);
    await api
      .get("/api/auth/me")
      .set("Cookie", access)
      .expect(401, loginFailure);
    await post("refresh").set("Cookie", refresh).expect(401, loginFailure);
    await post("logout").set("Cookie", [access, refresh]).expect(204);
    await post("logout").expect(204);
  });

  it("revokes all of the authenticated user's sessions while leaving another user's session active", async () => {
    const first = await login();
    const second = await login();
    const other = await login("outsider@example.invalid");
    await post("logout-all").expect(401);
    await post("logout-all")
      .set("Cookie", [first.access, other.refresh])
      .expect(204);
    for (const session of [first, second]) {
      await api.get("/api/auth/me").set("Cookie", session.access).expect(401);
      await post("refresh").set("Cookie", session.refresh).expect(401);
    }
    await api.get("/api/auth/me").set("Cookie", other.access).expect(200);
    await post("refresh").set("Cookie", other.refresh).expect(200);
  });
});

describe("authorization", () => {
  it("checks owner, reviewer, viewer, non-member, and cross-session permissions in PostgreSQL", async () => {
    const users = await db.user.findMany({
      where: {
        email: {
          in: [
            credentials.email,
            "reviewer@example.invalid",
            "viewer@example.invalid",
            "outsider@example.invalid",
          ],
        },
      },
    });
    function userId(email: string) {
      const user = users.find((user) => user.email === email);
      assert.ok(user);
      return user.id;
    }
    const owner = userId(credentials.email);
    const reviewer = userId("reviewer@example.invalid");
    const viewer = userId("viewer@example.invalid");
    const foreignOwner = userId("outsider@example.invalid");
    const first = await db.reviewSession.create({
      data: {
        title: "First",
        ownerId: owner,
        members: {
          create: [
            { userId: owner },
            { userId: reviewer },
            { userId: viewer, role: "VIEWER" },
          ],
        },
      },
    });
    const second = await db.reviewSession.create({
      data: {
        title: "Second",
        ownerId: foreignOwner,
        members: { create: { userId: foreignOwner } },
      },
    });
    const testOnlyApp = express();
    testOnlyApp.use(cookieParser());
    for (const permission of ["read", "contribute", "manage"] as const) {
      testOnlyApp.get(
        `/:sessionId/${permission}`,
        requireAuth(createAuthService(db!, settings, key!)),
        requireReviewPermission(db!, permission),
        (_req, res) => {
          res.sendStatus(204);
        },
      );
    }
    testOnlyApp.use(handleAuthError);
    const authz = request(testOnlyApp);
    const member = await login("reviewer@example.invalid");
    const reader = await login("viewer@example.invalid");
    const sessionOwner = await login();
    const nonMember = await login("outsider@example.invalid");
    await authz.get(`/${first.id}/read`).expect(401);
    await authz
      .get(`/${first.id}/read`)
      .set("Cookie", member.access)
      .expect(204);
    await authz
      .get(`/${first.id}/contribute`)
      .set("Cookie", member.access)
      .expect(204);
    await authz
      .get(`/${first.id}/manage`)
      .set("Cookie", member.access)
      .expect(403);
    await authz
      .get(`/${first.id}/read`)
      .set("Cookie", reader.access)
      .expect(204);
    await authz
      .get(`/${first.id}/contribute`)
      .set("Cookie", reader.access)
      .expect(403);
    await authz
      .get(`/${first.id}/manage`)
      .set("Cookie", sessionOwner.access)
      .expect(204);
    await authz
      .get(`/${first.id}/read`)
      .set("Cookie", nonMember.access)
      .expect(403);
    await authz
      .get(`/${second.id}/read`)
      .set("Cookie", member.access)
      .expect(403);
  });
});

describe("HTTP security", () => {
  it("allows a credentialed trusted preflight and rejects an untrusted browser origin", async () => {
    await api
      .options("/api/auth/login")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,x-devcolab-csrf")
      .expect(204)
      .expect("Access-Control-Allow-Origin", origin)
      .expect("Access-Control-Allow-Credentials", "true");
    const blocked = await api
      .options("/api/auth/login")
      .set("Origin", "https://untrusted.invalid")
      .expect(403);
    expect(blocked.get("Access-Control-Allow-Origin")).toBeUndefined();
  });

  it("requires a trusted Origin and CSRF header for every state-changing endpoint", async () => {
    for (const path of [
      "register",
      "login",
      "refresh",
      "logout",
      "logout-all",
    ]) {
      await api.post(`/api/auth/${path}`).set("Origin", origin).expect(403);
      await api
        .post(`/api/auth/${path}`)
        .set("X-DevColab-CSRF", "1")
        .expect(403);
      await api
        .post(`/api/auth/${path}`)
        .set("Origin", "null")
        .set("X-DevColab-CSRF", "1")
        .expect(403);
    }
    await post("logout").expect(204);
  });

  it("sends secure HTTPS cookies under production settings", async () => {
    const production = readAuthSettings({
      NODE_ENV: "production",
      AUTH_JWT_SECRET: key!.toString("hex"),
      AUTH_ALLOWED_ORIGINS: "https://example.invalid",
    });
    const secureApi = request(
      createApp(infra, production, `${namespace}:secure`),
    );
    const response = await secureApi
      .post("/api/auth/login")
      .set("Origin", "https://example.invalid")
      .set("X-DevColab-CSRF", "1")
      .send(credentials)
      .expect(200);
    expect(cookies(response).length).toBe(2);
    expect(
      cookies(response).every((cookie) =>
        cookie.split("; ").includes("Secure"),
      ),
    ).toBe(true);
  });

  it("rejects oversized bodies and sanitizes malformed JSON", async () => {
    await post("login")
      .send({ payload: "x".repeat(9000) })
      .expect(413, {
        error: { code: "BODY_TOO_LARGE", message: "Request body too large" },
      });
    await post("login")
      .type("json")
      .send("{credential:synthetic")
      .expect(400, {
        error: { code: "INVALID_REQUEST", message: "Invalid request body" },
      });
    await api
      .get("/api/auth/me")
      .expect("X-Content-Type-Options", "nosniff")
      .expect("Cache-Control", "no-store");
  });

  it("uses shared Redis counters for source and normalized account limits and ignores forwarded IPs", async () => {
    const limited = {
      ...settings,
      registerLimit: 1,
      loginLimit: 5,
      accountLimit: 1,
      sessionLimit: 1,
    };
    const instance = request(createApp(infra, limited, `${namespace}:limit`));
    const peer = request(createApp(infra, limited, `${namespace}:limit`));
    await post("register", instance)
      .set("X-Forwarded-For", "192.0.2.1")
      .send({})
      .expect(400);
    await post("register", peer)
      .set("X-Forwarded-For", "192.0.2.2")
      .send({})
      .expect(429)
      .expect("Retry-After", /^\d+$/)
      .expect("Access-Control-Expose-Headers", "Retry-After");
    await post("login", instance)
      .send({ email: " unknown-rate@example.invalid ", password })
      .expect(401);
    await post("login", peer)
      .send({ email: "UNKNOWN-RATE@EXAMPLE.INVALID", password })
      .expect(429);
    await post("refresh", instance).expect(401);
    await post("refresh", peer).expect(429);
  });

  it("fails closed on Redis errors and returns a sanitized dependency error on database failure", async () => {
    const brokenRedis = new URL(redisUrl!);
    brokenRedis.port = "1";
    const brokenDb = new URL(databaseUrl!);
    brokenDb.port = "1";
    const redisFailure = createInfrastructure({
      databaseUrl,
      redisUrl: brokenRedis.href,
    });
    const dbFailure = createInfrastructure({
      databaseUrl: brokenDb.href,
      redisUrl,
    });
    const expected = {
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Authentication temporarily unavailable",
      },
    };
    try {
      await post(
        "login",
        request(createApp(redisFailure, settings, `${namespace}:redis-off`)),
      )
        .send(credentials)
        .expect(503, expected);
      const { access } = await login();
      await request(createApp(dbFailure, settings))
        .get("/api/auth/me")
        .set("Cookie", access)
        .expect(503, expected);
    } finally {
      await Promise.all([redisFailure.close(), dbFailure.close()]);
    }
  });
});
