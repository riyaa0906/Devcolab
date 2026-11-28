import type { CookieOptions, Request, Response } from "express";
import type { AuthSettings } from "./settings.js";

export const accessCookie = "devcolab_access";
export const refreshCookie = "devcolab_refresh";

export function readCookie(request: Request, name: string): string | undefined {
  const value: unknown = request.cookies?.[name];
  return typeof value === "string" ? value : undefined;
}

export function createCookies(settings: AuthSettings) {
  const common = {
    httpOnly: true,
    secure: settings.secureCookie,
    sameSite: "strict",
  } satisfies CookieOptions;
  const access = { ...common, path: "/" };
  const refresh = { ...common, path: "/api/auth" };

  return {
    set(
      res: Response,
      tokens: { accessToken: string; refreshToken: string; expiresAt: Date },
    ) {
      const remaining = Math.max(0, tokens.expiresAt.getTime() - Date.now());
      res.cookie(accessCookie, tokens.accessToken, {
        ...access,
        maxAge: Math.min(remaining, settings.accessSeconds * 1000),
      });
      res.cookie(refreshCookie, tokens.refreshToken, {
        ...refresh,
        maxAge: remaining,
      });
    },
    clear(res: Response) {
      res.clearCookie(accessCookie, access);
      res.clearCookie(refreshCookie, refresh);
    },
  };
}
