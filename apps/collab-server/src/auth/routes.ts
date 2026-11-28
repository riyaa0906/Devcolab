import { notify, type Notifications } from "../realtime/events.js";
import express, { Router, type RequestHandler } from "express";
import type { Redis } from "ioredis";
import type { PrismaClient } from "../generated/prisma/client.js";
import {
  accessCookie,
  createCookies,
  readCookie,
  refreshCookie,
} from "./cookies.js";
import { unauthorized } from "./errors.js";
import { createLimiter } from "./limiter.js";
import { requireAuth, requireCsrf } from "./middleware.js";
import { createAuthService } from "./service.js";
import type { AuthSettings } from "./settings.js";
import { loginInput, parseInput, registerInput } from "./validation.js";

export function createAuthRouter(
  db: PrismaClient,
  redis: Redis,
  settings: AuthSettings,
  key: Uint8Array,
  namespace: string,
  notifications?: Notifications,
) {
  const router = Router();
  const service = createAuthService(db, settings, key);
  const cookies = createCookies(settings);
  const limit = createLimiter(redis, key, settings.windowSeconds, namespace);
  const csrf = requireCsrf(settings);
  const json = express.json({ limit: "8kb" });
  const authenticate = requireAuth(service);
  const sourceLimit =
    (scope: string, maximum: number): RequestHandler =>
    async (req, res, next) => {
      await limit(req, res, scope, maximum);
      next();
    };

  router.post(
    "/register",
    csrf,
    sourceLimit("register", settings.registerLimit),
    json,
    async (req, res) => {
      const user = await service.register(parseInput(registerInput, req.body));
      res.status(201).json({ user });
    },
  );

  router.post(
    "/login",
    csrf,
    sourceLimit("login", settings.loginLimit),
    json,
    async (req, res) => {
      const input = parseInput(loginInput, req.body);
      await limit(
        req,
        res,
        "login-account",
        settings.accountLimit,
        input.email,
      );
      const session = await service.login(input);
      cookies.set(res, session);
      res.json({ user: session.user });
    },
  );

  router.post(
    "/refresh",
    csrf,
    sourceLimit("refresh", settings.sessionLimit),
    json,
    async (req, res) => {
      const session = await service.refresh(readCookie(req, refreshCookie));
      cookies.set(res, session);
      res.json({ user: session.user });
    },
  );

  router.post(
    "/logout",
    csrf,
    sourceLimit("logout", settings.sessionLimit),
    json,
    async (req, res) => {
      const revoked = await service.logout(
        readCookie(req, accessCookie),
        readCookie(req, refreshCookie),
      );
      if (revoked.length && notifications)
        notify(() =>
          notifications.authentication({
            sessionIds: revoked.map((x) => x.id),
          }),
        );
      cookies.clear(res);
      res.sendStatus(204);
    },
  );

  router.post(
    "/logout-all",
    csrf,
    sourceLimit("logout-all", settings.sessionLimit),
    json,
    authenticate,
    async (req, res) => {
      if (!req.auth) throw unauthorized();
      const revoked = await service.revokeAll(req.auth.userId);
      if (revoked.length && notifications)
        notify(() =>
          notifications.authentication({
            sessionIds: revoked.map((x) => x.id),
          }),
        );
      cookies.clear(res);
      res.sendStatus(204);
    },
  );

  router.get("/me", authenticate, (req, res) => {
    if (!req.auth) throw unauthorized();
    res.json({ user: req.auth.user });
  });
  return router;
}
