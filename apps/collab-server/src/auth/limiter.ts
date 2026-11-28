import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import type { Redis } from "ioredis";
import { AuthError, unavailable } from "./errors.js";

const increment = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('TTL', KEYS[1])}
`;

export function createLimiter(
  redis: Redis,
  key: Uint8Array,
  windowSeconds: number,
  namespace: string,
) {
  return async (
    request: Request,
    response: Response,
    scope: string,
    limit: number,
    account?: string,
  ) => {
    const identifier =
      account ?? request.ip ?? request.socket.remoteAddress ?? "unknown";
    const digest = createHmac("sha256", key)
      .update(`rate-limit:${scope}:${identifier}`)
      .digest("hex");
    let result: unknown;
    try {
      result = await redis.eval(
        increment,
        1,
        `${namespace}:${scope}:${digest}`,
        windowSeconds,
      );
    } catch {
      throw unavailable();
    }
    if (
      !Array.isArray(result) ||
      typeof result[0] !== "number" ||
      typeof result[1] !== "number"
    )
      throw unavailable();
    if (result[0] > limit) {
      response.set("Retry-After", String(Math.max(1, result[1])));
      throw new AuthError(429, "RATE_LIMITED", "Too many requests");
    }
  };
}
