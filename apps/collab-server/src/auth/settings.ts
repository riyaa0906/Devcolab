import { z } from "zod";

const defaultOrigin = "http://127.0.0.1:3002";

export function readAuthSettings(env: NodeJS.ProcessEnv) {
  const production = env.NODE_ENV === "production";
  function integer(key: string, fallback: number, min: number, max: number) {
    const result = z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().min(min).max(max))
      .safeParse(env[key] ?? String(fallback));
    if (!result.success) throw new Error(`Invalid ${key}`);
    return result.data;
  }

  const secret = env.AUTH_JWT_SECRET;
  if (
    (production || secret !== undefined) &&
    !/^[a-f0-9]{64}$/i.test(secret ?? "")
  ) {
    throw new Error(
      "AUTH_JWT_SECRET must contain 32 random bytes encoded as hex",
    );
  }

  const secureCookie =
    env.AUTH_COOKIE_SECURE ?? (production ? "true" : "false");
  if (
    !["true", "false"].includes(secureCookie) ||
    (production && secureCookie !== "true")
  ) {
    throw new Error("Invalid AUTH_COOKIE_SECURE");
  }

  const configuredOrigins =
    env.AUTH_ALLOWED_ORIGINS ?? (production ? "" : defaultOrigin);
  const origins = new Set(
    configuredOrigins.split(",").map((value) => value.trim()),
  );
  for (const value of origins) {
    const origin = URL.canParse(value) ? new URL(value) : null;
    if (
      !origin ||
      origin.origin !== value ||
      !["http:", "https:"].includes(origin.protocol) ||
      (production && origin.protocol !== "https:")
    ) {
      throw new Error("Invalid AUTH_ALLOWED_ORIGINS");
    }
  }

  function claim(key: string, fallback: string) {
    const value = env[key] ?? fallback;
    if (!/^[a-zA-Z0-9._:/-]{1,128}$/.test(value))
      throw new Error(`Invalid ${key}`);
    return value;
  }

  return {
    signingKey: secret ? Buffer.from(secret, "hex") : undefined,
    issuer: claim("AUTH_JWT_ISSUER", "devcolab"),
    audience: claim("AUTH_JWT_AUDIENCE", "devcolab-web"),
    accessSeconds: integer("AUTH_ACCESS_TTL_SECONDS", 900, 30, 3600),
    refreshSeconds: integer("AUTH_REFRESH_TTL_SECONDS", 604800, 3600, 2592000),
    secureCookie: secureCookie === "true",
    origins,
    windowSeconds: integer("AUTH_RATE_WINDOW_SECONDS", 900, 1, 3600),
    registerLimit: integer("AUTH_RATE_REGISTER_LIMIT", 8, 1, 10000),
    loginLimit: integer("AUTH_RATE_LOGIN_LIMIT", 30, 1, 10000),
    accountLimit: integer("AUTH_RATE_ACCOUNT_LIMIT", 10, 1, 10000),
    sessionLimit: integer("AUTH_RATE_SESSION_LIMIT", 60, 1, 10000),
    csrfHeader: "x-devcolab-csrf",
  };
}

export type AuthSettings = ReturnType<typeof readAuthSettings>;
