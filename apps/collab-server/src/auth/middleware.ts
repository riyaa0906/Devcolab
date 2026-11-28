import type { RequestHandler } from "express";
import { accessCookie, readCookie } from "./cookies.js";
import { forbidden, unauthorized } from "./errors.js";
import type { AuthService } from "./service.js";
import type { AuthSettings } from "./settings.js";

export function requireAuth(service: AuthService): RequestHandler {
  return async (request, _response, next) => {
    const identity = await service.authenticate(
      readCookie(request, accessCookie),
    );
    if (!identity) throw unauthorized();
    request.auth = identity;
    next();
  };
}

export function verifyBrowserOrigin(settings: AuthSettings): RequestHandler {
  return (request, _response, next) => {
    const origin = request.get("Origin");
    if (origin !== undefined && !settings.origins.has(origin))
      throw forbidden();
    next();
  };
}

export function requireCsrf(settings: AuthSettings): RequestHandler {
  return (request, _response, next) => {
    const origin = request.get("Origin");
    if (
      !origin ||
      !settings.origins.has(origin) ||
      request.get(settings.csrfHeader) !== "1"
    ) {
      throw forbidden();
    }
    next();
  };
}
