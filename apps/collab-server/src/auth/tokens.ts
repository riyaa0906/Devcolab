import { createHash, randomBytes } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import type { AuthSettings } from "./settings.js";

const uuid = z.uuid();
const accessClaims = z.object({ sub: uuid, sid: uuid });

export function createTokens(settings: AuthSettings, key: Uint8Array) {
  const { issuer, audience, accessSeconds } = settings;
  return {
    async sign(userId: string, sessionId: string, expiresAt: Date) {
      const now = Math.floor(Date.now() / 1000);
      const expiration = Math.min(
        now + accessSeconds,
        Math.floor(expiresAt.getTime() / 1000),
      );
      return new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(userId)
        .setIssuedAt(now)
        .setExpirationTime(expiration)
        .setIssuer(issuer)
        .setAudience(audience)
        .sign(key);
    },
    async verify(token: string) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"],
          issuer,
          audience,
          typ: "JWT",
          requiredClaims: ["iat", "exp", "sub", "sid"],
          maxTokenAge: accessSeconds,
        });
        const result = accessClaims.safeParse(payload);
        return result.success && payload.exp !== undefined
          ? {
              userId: result.data.sub,
              sessionId: result.data.sid,
              expiresAt: payload.exp * 1000,
            }
          : null;
      } catch (error) {
        if (error instanceof errors.JOSEError) return null;
        throw error;
      }
    },
  };
}

export function refreshHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function newRefreshToken(sessionId: string) {
  return `${sessionId}.${randomBytes(32).toString("base64url")}`;
}

export function parseRefreshToken(token?: string) {
  if (!token || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const sessionId = token.slice(0, 36);
  return uuid.safeParse(sessionId).success
    ? { sessionId, refreshHash: refreshHash(token) }
    : null;
}
