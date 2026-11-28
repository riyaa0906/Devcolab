import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { createAuthRouter } from "./auth/routes.js";
import { handleAuthError, unavailable } from "./auth/errors.js";
import { verifyBrowserOrigin } from "./auth/middleware.js";
import { readAuthSettings, type AuthSettings } from "./auth/settings.js";
import type { createInfrastructure } from "./infra/index.js";
import { healthRouter } from "./routes/health.js";
import { createReadinessRouter } from "./routes/readiness.js";

export function createApp(
  infrastructure: ReturnType<typeof createInfrastructure>,
  settings: AuthSettings = readAuthSettings(process.env),
  rateNamespace = "devcolab:auth:rate",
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
    "/api/auth",
    (_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    verifyBrowserOrigin(settings),
    cors({
      origin: (origin, callback) =>
        callback(null, origin !== undefined && settings.origins.has(origin)),
      credentials: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", settings.csrfHeader],
    }),
    cookieParser(),
  );

  if (database && redis && key) {
    app.use(
      "/api/auth",
      createAuthRouter(database, redis, settings, key, rateNamespace),
    );
  } else {
    app.use("/api/auth", () => {
      throw unavailable();
    });
  }
  app.use(handleAuthError);
  return app;
}
