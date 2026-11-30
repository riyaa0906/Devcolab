import type { Notifications } from "./realtime/events.js";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { createAuthRouter } from "./auth/routes.js";
import { handleAuthError, unavailable } from "./auth/errors.js";
import { verifyBrowserOrigin } from "./auth/middleware.js";
import { readAuthSettings, type AuthSettings } from "./auth/settings.js";
import { coreRoutes } from "./core/routes.js";
import { readCoreSettings } from "./core/settings.js";
import type { createInfrastructure } from "./infra/index.js";
import { healthRouter } from "./routes/health.js";
import { createReadinessRouter } from "./routes/readiness.js";

export function createApp(
  infrastructure: ReturnType<typeof createInfrastructure>,
  settings: AuthSettings = readAuthSettings(process.env),
  rateNamespace = "devcolab:auth:rate",
  coreSettings = readCoreSettings(process.env),
  notifications?: Notifications,
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(
    helmet({
      strictTransportSecurity: settings.secureCookie ? undefined : false,
      contentSecurityPolicy: {
        directives: {
          upgradeInsecureRequests: settings.secureCookie ? [] : null,
        },
      },
    }),
  );
  app.use(healthRouter);
  app.use(createReadinessRouter(infrastructure));

  const { database, redis } = infrastructure;
  const key = settings.signingKey;
  app.use(
    ["/api/auth", "/api/sessions", "/api/dashboard"],
    (_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    verifyBrowserOrigin(settings),
    cors({
      origin: (origin, callback) =>
        callback(null, origin !== undefined && settings.origins.has(origin)),
      credentials: true,
      exposedHeaders: ["Retry-After"],
      methods: ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Idempotency-Key", settings.csrfHeader],
    }),
    cookieParser(),
  );

  if (database && redis && key) {
    app.use(
      "/api/auth",
      createAuthRouter(
        database,
        redis,
        settings,
        key,
        rateNamespace,
        notifications,
      ),
    );
  } else {
    app.use("/api/auth", () => {
      throw unavailable();
    });
  }
  if (database && redis && key) {
    const core = coreRoutes(
      database,
      redis,
      settings,
      key,
      coreSettings,
      rateNamespace,
      notifications,
    );
    app.use("/api", (req, res, next) => {
      if (/^\/(?:sessions|dashboard)(?:\/|$)/.test(req.path))
        core(req, res, next);
      else next();
    });
  } else {
    app.use(["/api/sessions", "/api/dashboard"], () => {
      throw unavailable();
    });
  }
  app.use(handleAuthError);
  return app;
}
