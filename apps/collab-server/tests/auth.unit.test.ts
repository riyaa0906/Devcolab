import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/passwords.js";
import { readAuthSettings } from "../src/auth/settings.js";
import {
  createTokens,
  newRefreshToken,
  parseRefreshToken,
  refreshHash,
} from "../src/auth/tokens.js";

const key = randomBytes(32);
const settings = readAuthSettings({});
const userId = randomUUID();
const sessionId = randomUUID();
const tokens = createTokens(settings, key);

describe("passwords", () => {
  it("uses salted Argon2id with OWASP minimum parameters and verifies passwords", async () => {
    const password = "long test passphrase";
    const hash = await hashPassword(password);
    expect(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
    expect((await hashPassword(password)) !== hash).toBe(true);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword("incorrect test passphrase", hash)).toBe(false);
    expect(await verifyPassword(password, "!seed-login-disabled")).toBe(false);
    expect(await verifyPassword(password)).toBe(false);
  });
});

describe("tokens and configuration", () => {
  it("validates a signed token and rejects malformed data", async () => {
    const token = await tokens.sign(
      userId,
      sessionId,
      new Date(Date.now() + 60_000),
    );
    expect(await tokens.verify(token)).toMatchObject({
      userId,
      sessionId,
      expiresAt: expect.any(Number),
    });
    expect(await tokens.verify("invalid-token")).toBeNull();
  });

  it.each(["expired", "signature", "issuer", "audience", "algorithm"] as const)(
    "rejects a JWT with invalid %s",
    async (kind) => {
      const token = await new SignJWT({ sid: sessionId })
        .setProtectedHeader({
          alg: kind === "algorithm" ? "HS384" : "HS256",
          typ: "JWT",
        })
        .setSubject(userId)
        .setIssuedAt()
        .setExpirationTime(kind === "expired" ? "0 seconds" : "1 minute")
        .setIssuer(kind === "issuer" ? "invalid" : settings.issuer)
        .setAudience(kind === "audience" ? "invalid" : settings.audience)
        .sign(kind === "signature" ? randomBytes(32) : key);
      expect(await tokens.verify(token)).toBeNull();
    },
  );

  it("generates opaque refresh secrets and accepts only the expected credential format", () => {
    const token = newRefreshToken(sessionId);
    expect(token !== newRefreshToken(sessionId)).toBe(true);
    expect(parseRefreshToken(token)).toEqual({
      sessionId,
      refreshHash: refreshHash(token),
    });
    expect(parseRefreshToken("invalid")).toBeNull();
  });

  it("validates production signing, HTTPS origins, cookies, and bounds", () => {
    const env = {
      NODE_ENV: "production",
      AUTH_JWT_SECRET: key.toString("hex"),
      AUTH_ALLOWED_ORIGINS: "https://example.invalid",
    };
    expect(readAuthSettings(env).secureCookie).toBe(true);
    expect(() =>
      readAuthSettings({ ...env, AUTH_COOKIE_SECURE: "false" }),
    ).toThrow();
    expect(() =>
      readAuthSettings({ ...env, AUTH_JWT_SECRET: "invalid" }),
    ).toThrow();
    expect(() =>
      readAuthSettings({
        ...env,
        AUTH_ALLOWED_ORIGINS: "http://example.invalid",
      }),
    ).toThrow();
    expect(() => readAuthSettings({ AUTH_ACCESS_TTL_SECONDS: "0" })).toThrow();
  });
});
