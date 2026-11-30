import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type {
  ClientEvents,
  ServerEvents,
  SocketAck,
  WorkspaceEvent,
} from "@devcolab/shared-types";
import { SignJWT } from "jose";
import { io, type Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readAuthSettings } from "../src/auth/settings.js";
import { createInfrastructure } from "../src/infra/index.js";
import { createCollaborationServer } from "../src/realtime/server.js";

const slug = process.env.AUTH_TEST_RUN;
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
if (
  !slug ||
  !/^devcolab_auth_test_[a-f0-9]{16}$/.test(slug) ||
  !databaseUrl ||
  !redisUrl ||
  new URL(databaseUrl).hostname !== "127.0.0.1" ||
  new URL(databaseUrl).port !== "5433" ||
  new URL(databaseUrl).pathname !== `/${slug}` ||
  new URL(redisUrl).hostname !== "127.0.0.1" ||
  new URL(redisUrl).port !== "6380"
)
  throw new Error("Use pnpm test:realtime");
const namespace = `devcolab:rt-test:${slug}`;
const secret = randomBytes(32).toString("hex");
const auth = readAuthSettings({
  AUTH_JWT_SECRET: secret,
  AUTH_RATE_REGISTER_LIMIT: "100",
});
const infra = createInfrastructure({ databaseUrl, redisUrl });
const db = infra.database!;
const redis = infra.redis!;
const second = createInfrastructure({ databaseUrl, redisUrl });
const a = createCollaborationServer(infra, auth, namespace);
const b = createCollaborationServer(second, auth, namespace);
const origin = "http://127.0.0.1:3002";
type Client = Socket<ServerEvents, ClientEvents>;
type Account = { id: string; cookie: string; refresh: string; email: string };
const sockets: Client[] = [];
const password = "disposable browser test phrase";
let owner: Account, reviewer: Account, viewer: Account;
let sessionId: string, foreignId: string;
let base: string;
const fileSource = "const line = 1;\nconst second = 2;";

function url(instance: typeof a) {
  return `http://127.0.0.1:${(instance.server.address() as AddressInfo).port}`;
}
function http(
  instance: typeof a,
  method: "get" | "post" | "patch" | "delete",
  path: string,
  cookie = "",
) {
  return request(instance.server)
    [method](`/api${path}`)
    .set("Origin", origin)
    .set("Cookie", cookie)
    .set("X-DevColab-CSRF", "1");
}
function extract(cookies: string[], name: string) {
  return cookies.find((c) => c.startsWith(name + "="))?.split(";")[0] ?? "";
}
async function account(name: string) {
  const email = `${name}@example.invalid`;
  const result = await http(a, "post", "/auth/register")
    .send({ email, password, displayName: name })
    .expect(201);
  return login(email, result.body.user.id);
}
async function login(email: string, id: string) {
  const result = await http(a, "post", "/auth/login")
    .send({ email, password })
    .expect(200);
  const cookies = result.headers["set-cookie"] as unknown as string[];
  return {
    id,
    email,
    cookie: extract(cookies, "devcolab_access"),
    refresh: extract(cookies, "devcolab_refresh"),
  };
}
function signal<K extends keyof ServerEvents>(
  socket: Client,
  event: K,
  select: (value: Parameters<ServerEvents[K]>[0]) => boolean = () => true,
) {
  return new Promise<Parameters<ServerEvents[K]>[0]>((resolve, reject) => {
    const fn = (value: Parameters<ServerEvents[K]>[0]) => {
      if (select(value)) {
        clearTimeout(timer);
        socket.off(event, fn as never);
        resolve(value);
      }
    };
    const timer = setTimeout(() => {
      socket.off(event, fn as never);
      reject(new Error(`Timed out waiting for ${event}`));
    }, 7000);
    socket.on(event, fn as never);
  });
}
function client(
  instance: typeof a,
  cookie: string,
  site = origin,
  transport: "websocket" | "polling" = "websocket",
) {
  const socket: Client = io(url(instance), {
    transports: [transport],
    extraHeaders: { Origin: site, Cookie: cookie },
    autoConnect: false,
    reconnection: false,
    forceNew: true,
    timeout: 4000,
  });
  sockets.push(socket);
  return socket;
}
async function connect(instance: typeof a, cookie: string) {
  const socket = client(instance, cookie);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
    socket.connect();
  });
  return socket;
}
function rejection(socket: Client) {
  return new Promise<string>((resolve) => {
    socket.once("connect_error", (error) => resolve(error.message));
    socket.connect();
  });
}
async function join(socket: Client, id = sessionId) {
  return socket.timeout(4000).emitWithAck("session:join", { sessionId: id });
}
async function addFile(path: string, id = sessionId) {
  return (
    await http(a, "post", `/sessions/${id}/files`, owner.cookie)
      .send({ path, language: "typescript", source: fileSource })
      .expect(201)
  ).body;
}

beforeAll(async () => {
  a.server.listen(0, "127.0.0.1");
  b.server.listen(0, "127.0.0.1");
  await Promise.all([once(a.server, "listening"), once(b.server, "listening")]);
  owner = await account("room-owner");
  reviewer = await account("room-reviewer");
  viewer = await account("room-viewer");
  sessionId = (
    await http(a, "post", "/sessions", owner.cookie)
      .send({ title: "Verified room" })
      .expect(201)
  ).body.id;
  foreignId = (
    await http(a, "post", "/sessions", owner.cookie)
      .send({ title: "Independent room" })
      .expect(201)
  ).body.id;
  base = `/sessions/${sessionId}`;
  for (const [user, role] of [
    [reviewer, "REVIEWER"],
    [viewer, "VIEWER"],
  ] as const)
    await http(a, "post", base + "/members", owner.cookie)
      .send({ email: user.email, role })
      .expect(201);
}, 15000);

afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  const cleaner = redis.duplicate({ lazyConnect: false });
  cleaner.on("error", () => {});
  try {
    await Promise.all([a.close(), b.close()]);
    let cursor = "0";
    do {
      const [next, keys] = await cleaner.scan(
        cursor,
        "MATCH",
        `${namespace}:*`,
        "COUNT",
        100,
      );
      if (keys.length) await cleaner.del(...keys);
      cursor = next;
    } while (cursor !== "0");
    expect(await cleaner.keys(`${namespace}:*`)).toEqual([]);
  } finally {
    cleaner.disconnect();
  }
});

it("authenticates only valid session cookies and denies untrusted WebSocket and polling origins", async () => {
  expect((await connect(a, owner.cookie)).connected).toBe(true);
  expect(await rejection(client(a, ""))).toBe("UNAUTHORIZED");
  expect(await rejection(client(a, "devcolab_access=invalid"))).toBe(
    "UNAUTHORIZED",
  );
  const claims = await db.authSession.findFirstOrThrow({
    where: { userId: owner.id },
    select: { id: true },
  });
  const expired = await new SignJWT({ sid: claims.id })
    .setSubject(owner.id)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
    .setIssuer(auth.issuer)
    .setAudience(auth.audience)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(Buffer.from(secret, "hex"));
  expect(await rejection(client(a, `devcolab_access=${expired}`))).toBe(
    "UNAUTHORIZED",
  );
  expect(
    await rejection(client(a, owner.cookie, "https://untrusted.invalid")),
  ).not.toBe("UNAUTHORIZED");
  expect(
    await rejection(
      client(a, owner.cookie, "https://untrusted.invalid", "polling"),
    ),
  ).not.toBe("UNAUTHORIZED");
});

it("joins isolated rooms across instances, counts duplicate users once, and removes stale presence", async () => {
  const first = await connect(a, owner.cookie),
    peer = await connect(b, reviewer.cookie),
    tab = await connect(a, reviewer.cookie);
  expect(await join(first)).toEqual({ ok: true });
  const present = signal(
    first,
    "presence:snapshot",
    (x) => x.participants.length === 2,
  );
  expect(await join(peer)).toEqual({ ok: true });
  expect(await join(tab)).toEqual({ ok: true });
  expect((await present).participants.map((x) => x.userId).sort()).toEqual(
    [owner.id, reviewer.id].sort(),
  );
  expect(await join(peer, foreignId)).toEqual({ ok: false, code: "FORBIDDEN" });
  const invalid = await peer
    .timeout(4000)
    .emitWithAck("session:join", { sessionId: "invalid" });
  expect(invalid).toEqual({ ok: false, code: "INVALID_EVENT" });
  peer.disconnect();
  const withTab = await signal(first, "presence:snapshot", (x) =>
    x.participants.some((p) => p.userId === reviewer.id),
  );
  expect(withTab.participants).toHaveLength(2);
  const left = signal(
    first,
    "presence:snapshot",
    (x) => x.participants.length === 1,
  );
  expect(await tab.timeout(4000).emitWithAck("session:leave")).toEqual({
    ok: true,
  });
  await left;
  first.disconnect();
  tab.disconnect();
}, 12000);

it("validates cursor ranges, rejects spoofing and cross-session files, and throttles viewer activity", async () => {
  const file = await addFile("cursor.ts"),
    foreign = await addFile("foreign.ts", foreignId);
  const socket = await connect(b, viewer.cookie),
    listener = await connect(a, owner.cookie);
  await join(socket);
  await join(listener);
  const input = {
    fileId: file.id,
    revision: 1,
    editing: false,
    cursor: { line: 1, column: 2 },
  };
  const spoof = await new Promise<Parameters<SocketAck>[0]>((resolve) =>
    socket.emit(
      "activity:update",
      { ...input, userId: owner.id } as typeof input,
      resolve,
    ),
  );
  expect(spoof).toEqual({ ok: false, code: "INVALID_EVENT" });
  const cursor = signal(listener, "presence:snapshot", (x) =>
    x.participants.some(
      (p) => p.userId === viewer.id && p.activity?.cursor.column === 2,
    ),
  );
  expect(
    await socket.timeout(4000).emitWithAck("activity:update", input),
  ).toEqual({ ok: true });
  await cursor;
  const replies = await Promise.all(
    Array.from({ length: 10 }, () =>
      socket.timeout(4000).emitWithAck("activity:update", input),
    ),
  );
  expect(replies.some((x) => !x.ok && x.code === "RATE_LIMITED")).toBe(true);
  for (const [payload, code] of [
    [{ ...input, fileId: foreign.id }, "FORBIDDEN"],
    [{ ...input, editing: true }, "FORBIDDEN"],
    [{ ...input, cursor: { line: 99, column: 1 } }, "INVALID_EVENT"],
  ] as const) {
    const fresh = await connect(b, viewer.cookie);
    await join(fresh);
    expect(
      await fresh.timeout(4000).emitWithAck("activity:update", payload),
    ).toEqual({ ok: false, code });
    fresh.disconnect();
  }
  socket.disconnect();
  listener.disconnect();
}, 12000);

it("publishes committed file, comment and lifecycle events across instances and keeps other rooms isolated", async () => {
  const peer = await connect(b, reviewer.cookie),
    foreign = await connect(b, owner.cookie);
  await join(peer);
  await join(foreign, foreignId);
  const received: WorkspaceEvent[] = [];
  foreign.on("workspace:changed", (event) => received.push(event));
  const created = signal(
    peer,
    "workspace:changed",
    (x) => x.kind === "file:created",
  );
  const file = await addFile("events.ts");
  expect(await created).toMatchObject({
    actorId: owner.id,
    fileId: file.id,
    revision: 1,
  });
  await http(a, "patch", `${base}/files/${file.id}`, owner.cookie)
    .send({ source: "Rejected", expectedRevision: 2 })
    .expect(409);
  const comments = signal(
    peer,
    "workspace:changed",
    (x) => x.kind === "comment:created",
  );
  const comment = (
    await http(a, "post", `${base}/files/${file.id}/comments`, owner.cookie)
      .send({ version: 1, startLine: 1, content: "Synthetic note" })
      .expect(201)
  ).body;
  expect(await comments).toMatchObject({ commentId: comment.id, revision: 1 });
  const update = signal(
    peer,
    "workspace:changed",
    (x) => x.kind === "comment:updated",
  );
  await http(
    a,
    "patch",
    `${base}/files/${file.id}/comments/${comment.id}`,
    owner.cookie,
  )
    .send({ resolved: true })
    .expect(200);
  await update;
  const revision = signal(
    peer,
    "workspace:changed",
    (x) => x.kind === "file:updated",
  );
  await http(a, "patch", `${base}/files/${file.id}`, owner.cookie)
    .send({ source: "const latest = true;", expectedRevision: 1 })
    .expect(200);
  expect(await revision).toMatchObject({ revision: 2 });
  for (const [endpoint, kind] of [
    ["archive", "session:archived"],
    ["restore", "session:restored"],
  ] as const) {
    const notified = signal(peer, "workspace:changed", (x) => x.kind === kind);
    await http(a, "post", base + "/" + endpoint, owner.cookie).expect(200);
    await notified;
  }
  expect(received).toEqual([]);
  peer.disconnect();
  foreign.disconnect();
}, 15000);

it("propagates role changes and revocation to both instances before later room notifications", async () => {
  const first = await connect(a, reviewer.cookie),
    second = await connect(b, reviewer.cookie);
  const file = await addFile("permissions.ts");
  await join(first);
  await join(second);
  const role = signal(
    second,
    "workspace:changed",
    (x) => x.kind === "member:updated",
  );
  await http(a, "patch", `${base}/members/${reviewer.id}`, owner.cookie)
    .send({ role: "VIEWER" })
    .expect(200);
  await role;
  expect(
    await first.timeout(4000).emitWithAck("activity:update", {
      fileId: file.id,
      revision: 1,
      editing: true,
      cursor: { line: 1, column: 1 },
    }),
  ).toEqual({ ok: false, code: "FORBIDDEN" });
  const revoked = [first, second].map((x) =>
    signal(x, "session:access-revoked"),
  );
  await http(
    b,
    "delete",
    `${base}/members/${reviewer.id}`,
    owner.cookie,
  ).expect(204);
  await Promise.all(revoked);
  expect(await join(first)).toEqual({ ok: false, code: "FORBIDDEN" });
  expect(await join(second)).toEqual({ ok: false, code: "FORBIDDEN" });
  first.disconnect();
  second.disconnect();
}, 12000);

it("invalidates logout and logout-all across instances without invalidating another user", async () => {
  const login1 = await login(owner.email, owner.id),
    login2 = await login(owner.email, owner.id);
  const first = await connect(b, login1.cookie),
    second = await connect(b, login2.cookie),
    other = await connect(a, viewer.cookie);
  const logout = signal(first, "auth:required");
  await http(a, "post", "/auth/logout", login1.cookie).expect(204);
  await logout;
  expect(await rejection(client(a, login1.cookie))).toBe("UNAUTHORIZED");
  expect(second.connected).toBe(true);
  const logoutAll = signal(second, "auth:required");
  await http(a, "post", "/auth/logout-all", login2.cookie).expect(204);
  await logoutAll;
  expect(other.connected).toBe(true);
  other.disconnect();
}, 12000);

it("serializes a room join behind an in-flight membership revocation", async () => {
  const user = await account("join-race");
  const activeOwner = await login(owner.email, owner.id);
  await http(a, "post", base + "/members", activeOwner.cookie)
    .send({ email: user.email, role: "REVIEWER" })
    .expect(201);
  const socket = await connect(b, user.cookie);
  let unlock: () => void = () => {},
    entered: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const locked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const revocation = db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "ReviewSession" WHERE id=${sessionId}::uuid FOR UPDATE`;
    await tx.sessionMember.update({
      where: { sessionId_userId: { sessionId, userId: user.id } },
      data: { revokedAt: new Date() },
    });
    entered();
    await hold;
  });
  await locked;
  const waiting = join(socket);
  try {
    await expect
      .poll(
        async () => {
          const [row] = await db.$queryRaw<
            { waiting: boolean }[]
          >`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%"ReviewSession"%FOR SHARE%') AS waiting`;
          return row.waiting;
        },
        { timeout: 2000 },
      )
      .toBe(true);
  } finally {
    unlock();
    await revocation;
  }
  expect(await waiting).toEqual({ ok: false, code: "FORBIDDEN" });
  socket.disconnect();
}, 12000);

it("publishes no notification for a database rollback or rejected revision", async () => {
  const activeOwner = await login(owner.email, owner.id);
  const listener = await connect(b, viewer.cookie);
  await join(listener);
  const created = signal(
    listener,
    "workspace:changed",
    (event) => event.kind === "file:created",
  );
  const file = (
    await http(a, "post", base + "/files", activeOwner.cookie)
      .send({ path: "rollback.ts", language: "typescript", source: fileSource })
      .expect(201)
  ).body;
  await created;
  const events: WorkspaceEvent[] = [];
  listener.on("workspace:changed", (event) => events.push(event));
  await http(a, "post", base + "/files", activeOwner.cookie)
    .send({ path: "rollback.ts", language: "typescript", source: fileSource })
    .expect(409);
  await http(a, "patch", base + "/files/" + file.id, activeOwner.cookie)
    .send({ expectedRevision: 2, source: "Not committed" })
    .expect(409);
  const changed = signal(
    listener,
    "workspace:changed",
    (event) => event.kind === "session:updated",
  );
  await http(a, "patch", base, activeOwner.cookie)
    .send({ title: "Committed metadata" })
    .expect(200);
  await changed;
  expect(events.map((event) => event.kind)).toEqual(["session:updated"]);
  expect(await db.fileRevision.count({ where: { fileId: file.id } })).toBe(1);
  listener.disconnect();
});

it("rejects oversized transport packets and disconnects expired or externally revoked authentication", async () => {
  const user = await account("bounded-session");
  const oversized = await connect(a, user.cookie);
  const close = new Promise<void>((resolve) =>
    oversized.once("disconnect", () => resolve()),
  );
  oversized.emit("activity:update", {
    fileId: "x".repeat(5000),
    revision: 1,
    editing: false,
    cursor: { line: 1, column: 1 },
  });
  await close;
  const session = await db.authSession.findFirstOrThrow({
    where: { userId: user.id },
    select: { id: true },
  });
  const short = await new SignJWT({ sid: session.id })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("3 seconds")
    .setIssuer(auth.issuer)
    .setAudience(auth.audience)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(Buffer.from(secret, "hex"));
  const expiring = await connect(a, `devcolab_access=${short}`);
  await signal(expiring, "auth:required");
  const verified = await connect(b, user.cookie);
  const required = signal(verified, "auth:required");
  await db.authSession.updateMany({
    where: { userId: user.id },
    data: { revokedAt: new Date() },
  });
  await required;
  expect(await rejection(client(a, user.cookie))).toBe("UNAUTHORIZED");
}, 15000);

it("fails closed with an unavailable Redis adapter", async () => {
  const broken = new URL(redisUrl);
  broken.port = "1";
  const instance = createCollaborationServer(
    createInfrastructure({ databaseUrl, redisUrl: broken.href }),
    auth,
    namespace + "-unavailable",
  );
  instance.server.listen(0, "127.0.0.1");
  await once(instance.server, "listening");
  try {
    expect(await rejection(client(instance, viewer.cookie))).toBe(
      "UNAVAILABLE",
    );
  } finally {
    await instance.close();
  }
});

it("delivers committed review hints across server instances only to current room members", async () => {
  const creator = await account("review-hint-owner");
  const reader = await account("review-hint-reader");
  const other = await account("review-hint-other");
  const makeSession = async (cookie: string) =>
    (
      await http(a, "post", "/sessions", cookie)
        .send({ title: "Review signal fixture" })
        .expect(201)
    ).body.id as string;
  const id = await makeSession(creator.cookie);
  const otherId = await makeSession(other.cookie);
  const scope = `/sessions/${id}`;
  await http(a, "post", scope + "/members", creator.cookie)
    .send({ email: reader.email, role: "VIEWER" })
    .expect(201);
  const file = (
    await http(a, "post", scope + "/files", creator.cookie)
      .send({ path: "signal.py", language: "python", source: "value = 1\n" })
      .expect(201)
  ).body.id;
  const sockets = [
    await connect(a, creator.cookie),
    await connect(b, reader.cookie),
    await connect(b, other.cookie),
  ];
  const [writer, member, outsider] = sockets;
  try {
    expect(await join(writer, id)).toEqual({ ok: true });
    expect(await join(member, id)).toEqual({ ok: true });
    expect(await join(outsider, id)).toMatchObject({ ok: false });
    expect(await join(outsider, otherId)).toEqual({ ok: true });
    const otherEvents: string[] = [];
    const memberEvents: string[] = [];
    const writerEvents: string[] = [];
    writer.on("review:changed", (event) => writerEvents.push(event.reviewId));
    outsider.on("review:changed", (event) => otherEvents.push(event.reviewId));
    member.on("review:changed", (event) => memberEvents.push(event.reviewId));
    const submit = async () =>
      (
        await http(a, "post", scope + "/reviews", creator.cookie)
          .set("Idempotency-Key", randomUUID())
          .send({
            files: [{ fileId: file, expectedRevision: 1 }],
            agents: ["BUG_DETECTION"],
          })
          .expect(202)
      ).body.reviewId as string;
    const first = await submit();
    await expect.poll(() => memberEvents, { timeout: 7000 }).toContain(first);
    const revoked = signal(member, "session:access-revoked");
    await http(
      a,
      "delete",
      scope + "/members/" + reader.id,
      creator.cookie,
    ).expect(204);
    await revoked;
    const next = await submit();
    await expect.poll(() => writerEvents, { timeout: 7000 }).toContain(next);
    expect(otherEvents).toEqual([]);
    expect(memberEvents).toEqual([first]);
    await http(b, "get", scope + "/reviews/" + next, reader.cookie).expect(403);
  } finally {
    sockets.forEach((socket) => socket.disconnect());
  }
}, 18000);
