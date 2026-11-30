import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
  type Server as HttpServer,
} from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import type {
  ClientEvents,
  ParticipantPresence,
  ServerEvents,
  SocketAck,
  SocketFailure,
  WorkspaceEvent,
} from "@devcolab/shared-types";
import { parseCookie } from "cookie";
import { Server, type Socket } from "socket.io";
import { createApp } from "../app.js";
import { accessCookie } from "../auth/cookies.js";
import { AuthError } from "../auth/errors.js";
import { createSessionStore, type Identity } from "../auth/sessions.js";
import { readAuthSettings, type AuthSettings } from "../auth/settings.js";
import { createTokens } from "../auth/tokens.js";
import { lockReviewSession, workspace } from "../core/access.js";
import { readCoreSettings } from "../core/settings.js";
import { Prisma } from "../generated/prisma/client.js";
import type { createInfrastructure } from "../infra/index.js";
import type { Notifications } from "./events.js";
import { realtimeLimits, realtimeSettings } from "./limits.js";
import { activityFits, activityInput, joinInput } from "./validation.js";

type SocketState = Identity & {
  expiresAt: number;
  displayName: string;
  room?: string;
  activity?: ParticipantPresence["activity"];
};
type ClusterEvents = {
  "cluster:workspace": (event: WorkspaceEvent) => void;
  "cluster:presence": (sessionId: string) => void;
  "cluster:authentication": (target: { sessionIds: string[] }) => void;
};
type Client = Socket<ClientEvents, ServerEvents, ClusterEvents, SocketState>;
const roomName = (id: string) => `review:${id}`;
const activityLifetime = 12000;

export function createCollaborationServer(
  infra: ReturnType<typeof createInfrastructure>,
  settings = readAuthSettings(process.env),
  namespace = "devcolab:auth:rate",
) {
  const proxy: Notifications = {
    workspace: (event) => live?.notifications.workspace(event),
    authentication: (target) => live?.notifications.authentication(target),
  };
  const server = createServer(
    createApp(infra, settings, namespace, readCoreSettings(process.env), proxy),
  );
  const live = attachRealtime(server, infra, settings, namespace);
  let closing: Promise<void> | undefined;
  return {
    server,
    io: live?.io,
    close: () =>
      (closing ??= (async () => {
        try {
          if (live) await live.close();
          else if (server.listening)
            await new Promise<void>((resolve) => server.close(() => resolve()));
        } finally {
          await infra.close();
        }
      })()),
  };
}

function attachRealtime(
  server: HttpServer,
  infra: ReturnType<typeof createInfrastructure>,
  auth: AuthSettings,
  namespace: string,
) {
  const { database, redis } = infra;
  const key = auth.signingKey;
  if (!database || !redis || !key) return;
  const db = database;
  const config = realtimeSettings(process.env);
  const prefix = `${namespace}:realtime`;
  const limit = realtimeLimits(redis, prefix);
  const adapterCommands = new Set([
    "publish",
    "subscribe",
    "psubscribe",
    "unsubscribe",
    "punsubscribe",
  ]);
  const adapterConnection = () => {
    const connection = redis.duplicate({ lazyConnect: false });
    connection.on("error", () => {});
    const send = connection.sendCommand.bind(connection);
    connection.sendCommand = (command, stream) => {
      // The adapter does not await these Pub/Sub commands. Keep a handler on
      // their original promises so an outage or shutdown cannot crash the API.
      if (adapterCommands.has(command.name))
        void command.promise.catch(() => {});
      return send(command, stream);
    };
    return connection;
  };
  const pub = adapterConnection();
  const sub = adapterConnection();
  const online = () =>
    pub.status === "ready" &&
    sub.status === "ready" &&
    redis.status === "ready";
  // The ordinary connection is lazy and is also shared with REST.
  void redis.ping().catch(() => {});
  const io = new Server<ClientEvents, ServerEvents, ClusterEvents, SocketState>(
    server,
    {
      adapter: createAdapter(pub, sub, {
        key: prefix,
        requestsTimeout: 1500,
        publishOnSpecificResponseChannel: true,
      }),
      cors: { origin: [...auth.origins], credentials: true },
      allowRequest: (req, callback) =>
        callback(
          null,
          typeof req.headers.origin === "string" &&
            auth.origins.has(req.headers.origin),
        ),
      // Production clients use WebSocket; Engine.IO also checks Origin for initial polling.
      maxHttpBufferSize: 4096,
      pingInterval: 10000,
      pingTimeout: 5000,
    },
  );
  io.engine.use(
    (
      req: IncomingMessage,
      _res: ServerResponse,
      next: (error?: Error) => void,
    ) => {
      if (
        typeof req.headers.origin !== "string" ||
        !auth.origins.has(req.headers.origin)
      )
        next(new Error("Forbidden"));
      else next();
    },
  );
  const tokens = createTokens(auth, key);
  const sessions = createSessionStore(db, auth.refreshSeconds);
  const cleanup = new Set<Promise<unknown>>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let closing = false;

  function errorCode(error: unknown): SocketFailure {
    if (error instanceof AuthError) {
      if (error.status === 400) return "INVALID_EVENT";
      if (error.status === 403 || error.status === 409) return "FORBIDDEN";
      if (error.status === 429) return "RATE_LIMITED";
    }
    return "UNAVAILABLE";
  }
  function authRequired(socket: Client) {
    socket.emit("auth:required");
    socket.disconnect(true);
  }
  async function remove(socket: Client, id: string) {
    if (socket.data.room !== id) return;
    socket.data.room = undefined;
    socket.data.activity = undefined;
    await socket.leave(roomName(id));
  }
  async function validIdentities(
    tx: Prisma.TransactionClient,
    candidates: SocketState[],
  ) {
    const now = new Date();
    const ids = [
      ...new Set(
        candidates
          .filter((x) => x.expiresAt > now.getTime())
          .map((x) => x.sessionId),
      ),
    ];
    const rows = await tx.authSession.findMany({
      where: { id: { in: ids }, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true, userId: true },
    });
    return new Map(rows.map((x) => [x.id, x.userId]));
  }

  const reviewVersions = new WeakMap<Client, Map<string, string>>();
  async function deliver(
    id: string,
    event?: WorkspaceEvent,
    checkReviews = false,
  ) {
    if (closing || !online()) return;
    const local = [...io.sockets.sockets.values()].filter(
      (socket) => socket.data.room === id,
    );
    if (!local.length) return;
    const cluster =
      event || checkReviews ? [] : await io.in(roomName(id)).fetchSockets();
    await db.$transaction(
      async (tx) => {
        await lockReviewSession(tx, id, "read");
        const candidates = [
          ...local.map((x) => x.data),
          ...cluster.map((x) => x.data),
        ];
        const users = [...new Set(candidates.map((x) => x.userId))];
        const credentials = [
          ...new Set(candidates.map((x) => x.sessionId)),
        ].sort();
        if (credentials.length)
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM "AuthSession" WHERE id IN (${Prisma.join(credentials.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR SHARE`,
          );

        const [session, active] = await Promise.all([
          tx.reviewSession.findUniqueOrThrow({
            where: { id },
            select: {
              ownerId: true,
              status: true,
              members: {
                where: { revokedAt: null, userId: { in: users } },
                select: { userId: true, role: true },
              },
            },
          }),
          validIdentities(tx, candidates),
        ]);
        const roles = new Map<string, ParticipantPresence["role"]>(
          session.members.map((x) => [x.userId, x.role]),
        );
        roles.set(session.ownerId, "OWNER");
        const presence = new Map<string, ParticipantPresence>();
        const now = Date.now();
        if (!event && !checkReviews) {
          for (const { data } of cluster) {
            const role = roles.get(data.userId);
            if (
              !role ||
              active.get(data.sessionId) !== data.userId ||
              data.expiresAt <= now
            )
              continue;
            const existing = presence.get(data.userId);
            const activity =
              data.activity && data.activity.at + activityLifetime > now
                ? {
                    ...data.activity,
                    editing:
                      data.activity.editing &&
                      role !== "VIEWER" &&
                      session.status === "ACTIVE",
                  }
                : undefined;
            if (!existing || (activity?.at ?? 0) > (existing.activity?.at ?? 0))
              presence.set(data.userId, {
                userId: data.userId,
                displayName: data.displayName,
                role,
                activity,
              });
          }
        }
        // Read committed lifecycle state under the same membership lock as delivery.
        const reviews = checkReviews
          ? await tx.aIReview.findMany({
              where: { sessionId: id, submissionKey: { not: null } },
              orderBy: [{ createdAt: "desc" }, { id: "asc" }],
              take: 40,
              select: {
                id: true,
                status: true,
                progress: true,
                executionId: true,
              },
            })
          : undefined;
        for (const socket of local) {
          if (!socket.connected || socket.data.room !== id) continue;
          const { userId, sessionId, expiresAt } = socket.data;
          if (expiresAt <= Date.now() || active.get(sessionId) !== userId) {
            authRequired(socket);
            continue;
          }
          if (!roles.has(userId)) {
            await remove(socket, id);
            socket.emit("session:access-revoked", { sessionId: id });
            continue;
          }
          // Enqueue delivery while the shared session-row lock still excludes a membership write.
          if (reviews) {
            const previous = reviewVersions.get(socket);
            const current = new Map(
              reviews.map((review) => [
                review.id,
                JSON.stringify([
                  review.status,
                  review.progress,
                  review.executionId,
                ]),
              ]),
            );
            for (const review of reviews) {
              if (previous?.get(review.id) !== current.get(review.id))
                socket.emit("review:changed", {
                  id: randomUUID(),
                  sessionId: id,
                  reviewId: review.id,
                  status: review.status,
                });
            }
            reviewVersions.set(socket, current);
          }
          if (event) socket.emit("workspace:changed", event);
          else if (!checkReviews)
            socket.volatile.emit("presence:snapshot", {
              sessionId: id,
              participants: [...presence.values()],
            });
        }
      },
      { maxWait: 1500, timeout: 3000 },
    );
  }

  function run(promise: Promise<unknown>) {
    void promise.catch(() => {});
  }
  function schedule(id: string) {
    if (closing || pending.has(id)) return;
    pending.set(
      id,
      setTimeout(() => {
        pending.delete(id);
        run(deliver(id));
      }, 150),
    );
  }
  function presence(id: string) {
    if (!online() || closing) return;
    schedule(id);
    io.serverSideEmit("cluster:presence", id);
  }
  function invalidate(target: { sessionIds: string[] }) {
    const ids = new Set(target.sessionIds);
    for (const socket of io.sockets.sockets.values())
      if (ids.has(socket.data.sessionId)) authRequired(socket);
  }
  io.on("cluster:workspace", (event) => {
    run(deliver(event.sessionId, event));
    schedule(event.sessionId);
  });
  io.on("cluster:presence", schedule);
  io.on("cluster:authentication", invalidate);

  io.use(async (socket, next) => {
    try {
      if (!online()) return next(new Error("UNAVAILABLE"));
      if (
        !(await limit.rate(
          "connect",
          socket.handshake.address,
          config.connectionRate,
          60000,
        ))
      )
        return next(new Error("RATE_LIMITED"));
      const raw = parseCookie(socket.request.headers.cookie ?? "")[
        accessCookie
      ];
      const identity = raw ? await tokens.verify(raw) : null;
      const user = identity ? await sessions.profile(identity) : null;
      if (!identity || !user) return next(new Error("UNAUTHORIZED"));
      if (
        !(await limit.lease(
          identity.userId,
          socket.id,
          config.sockets,
          config.validationMs * 3,
        ))
      )
        return next(new Error("RATE_LIMITED"));
      socket.data = { ...identity, displayName: user.displayName };
      next();
    } catch {
      next(new Error("UNAVAILABLE"));
    }
  });

  io.on("connection", (socket) => {
    let busy = false;
    let lastActivity = 0;
    const expiry = setTimeout(
      () => authRequired(socket),
      Math.max(0, socket.data.expiresAt - Date.now()),
    );
    async function operation(
      ack: SocketAck | undefined,
      body: () => Promise<void>,
    ) {
      if (typeof ack !== "function") ack = undefined;
      if (busy) {
        ack?.({ ok: false, code: "RATE_LIMITED" });
        return;
      }
      busy = true;
      try {
        if (!online()) {
          ack?.({ ok: false, code: "UNAVAILABLE" });
          return;
        }
        if (
          socket.data.expiresAt <= Date.now() ||
          !(await sessions.profile(socket.data))
        ) {
          ack?.({ ok: false, code: "UNAUTHORIZED" });
          authRequired(socket);
          return;
        }
        await body();
        ack?.({ ok: true });
      } catch (error) {
        ack?.({ ok: false, code: errorCode(error) });
      } finally {
        busy = false;
      }
    }

    socket.on("session:join", (input, ack) => {
      if (typeof ack !== "function") return;
      const parsed = joinInput.safeParse(input);
      if (!parsed.success) {
        ack({ ok: false, code: "INVALID_EVENT" });
        return;
      }
      const { sessionId } = parsed.data;
      run(
        operation(ack, async () => {
          if (
            !(await limit.rate(
              "join",
              socket.data.userId,
              config.joinRate,
              60000,
            ))
          )
            throw new AuthError(429, "RATE_LIMITED", "Rate limited");
          const previous = socket.data.room;
          await workspace(
            db,
            sessionId,
            socket.data.userId,
            "read",
            "read",
            async () => {
              if (!socket.connected) return;
              if (previous && previous !== sessionId)
                await remove(socket, previous);
              await socket.join(roomName(sessionId));
              socket.data.room = sessionId;
            },
          );
          if (previous && previous !== sessionId) presence(previous);
          presence(sessionId);
        }),
      );
    });
    socket.on("session:leave", (ack) => {
      if (typeof ack !== "function") return;
      run(
        operation(ack, async () => {
          const id = socket.data.room;
          if (id) {
            await remove(socket, id);
            presence(id);
          }
        }),
      );
    });
    socket.on("activity:update", (input, ack) => {
      if (typeof ack !== "function") ack = undefined;
      const parsed = activityInput.safeParse(input);
      if (!parsed.success) {
        ack?.({ ok: false, code: "INVALID_EVENT" });
        return;
      }
      const now = Date.now();
      if (now - lastActivity < 1000 / config.activityRate) {
        ack?.({ ok: false, code: "RATE_LIMITED" });
        return;
      }
      lastActivity = now;
      const value = parsed.data;
      run(
        operation(ack, async () => {
          const id = socket.data.room;
          if (!id) throw new AuthError(403, "FORBIDDEN", "Forbidden");
          await workspace(
            db,
            id,
            socket.data.userId,
            value?.editing ? "contribute" : "read",
            value?.editing ? "lifecycle" : "read",
            async (scope) => {
              if (value?.editing && scope.status !== "ACTIVE")
                throw new AuthError(403, "FORBIDDEN", "Forbidden");
              if (value) {
                const file = await scope.tx.codeFile.findFirst({
                  where: { id: value.fileId, sessionId: id, archivedAt: null },
                  select: {
                    revisions: {
                      take: 1,
                      orderBy: { version: "desc" },
                      select: { version: true, source: true },
                    },
                  },
                });
                if (!file) throw new AuthError(403, "FORBIDDEN", "Forbidden");
                const latest = file.revisions[0];
                if (
                  !latest ||
                  latest.version !== value.revision ||
                  !activityFits(latest.source, value)
                )
                  throw new AuthError(
                    400,
                    "INVALID_REQUEST",
                    "Invalid activity",
                  );
              }
              if (socket.connected && socket.data.room === id)
                socket.data.activity = value
                  ? { ...value, at: Date.now() }
                  : undefined;
            },
          );
          presence(id);
        }),
      );
    });
    socket.on("disconnect", () => {
      clearTimeout(expiry);
      const id = socket.data.room;
      socket.data.room = undefined;
      if (id) presence(id);
      const released = limit
        .release(socket.data.userId, socket.id)
        .catch(() => {});
      cleanup.add(released);
      void released.finally(() => cleanup.delete(released));
    });
  });

  // Refresh leases and verify receivers even when there is no workspace traffic.
  let checking: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (checking || closing) return;
    checking = (async () => {
      try {
        const local = [...io.sockets.sockets.values()];
        if (!online()) {
          for (const socket of local) socket.disconnect(true);
          return;
        }
        const active = await validIdentities(
          db,
          local.map((x) => x.data),
        );
        const reviewRooms = new Set<string>();
        for (const socket of local) {
          if (
            active.get(socket.data.sessionId) !== socket.data.userId ||
            socket.data.expiresAt <= Date.now()
          ) {
            authRequired(socket);
          } else if (
            !(await limit.lease(
              socket.data.userId,
              socket.id,
              config.sockets,
              config.validationMs * 3,
            ))
          ) {
            socket.disconnect(true);
          } else if (socket.data.room) {
            schedule(socket.data.room);
            reviewRooms.add(socket.data.room);
          }
        }
        const rooms = [...reviewRooms];
        for (let offset = 0; offset < rooms.length; offset += 4) {
          await Promise.allSettled(
            rooms
              .slice(offset, offset + 4)
              .map((id) => deliver(id, undefined, true)),
          );
        }
      } catch {
        for (const socket of io.sockets.sockets.values())
          socket.disconnect(true);
      } finally {
        checking = undefined;
      }
    })();
  }, config.validationMs);

  return {
    io,
    notifications: {
      workspace(event) {
        if (!online() || closing) return;
        run(deliver(event.sessionId, event));
        schedule(event.sessionId);
        io.serverSideEmit("cluster:workspace", event);
      },
      authentication(target) {
        invalidate(target);
        if (online() && !closing)
          io.serverSideEmit("cluster:authentication", target);
      },
    } satisfies Notifications,
    async close() {
      closing = true;
      clearInterval(timer);
      for (const token of pending.values()) clearTimeout(token);
      pending.clear();
      await checking;
      await io.close();
      await Promise.allSettled([...cleanup]);
      // The Redis adapter queues unsubscribe commands when Socket.IO closes.
      // Drain them before disconnecting the underlying subscriber.
      if (sub.status === "ready") await sub.ping().catch(() => {});
      pub.disconnect();
      sub.disconnect();
    },
  };
}
