import { createHash } from "node:crypto";
import type { Redis } from "ioredis";

const rateScript = `
local count=redis.call('INCR', KEYS[1])
if count==1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return count
`;
const leaseScript = `
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1])
if not redis.call('ZSCORE',KEYS[1],ARGV[4]) and redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[3]) then return 0 end
redis.call('ZADD',KEYS[1],ARGV[2],ARGV[4])
redis.call('PEXPIRE',KEYS[1],ARGV[5])
return 1
`;

export function realtimeLimits(redis: Redis, namespace: string) {
  const leaseKey = (user: string) => `${namespace}:leases:${user}`;
  return {
    async rate(scope: string, identity: string, max: number, windowMs: number) {
      const hash = createHash("sha256").update(identity).digest("hex");
      const result = await redis.eval(
        rateScript,
        1,
        `${namespace}:rate:${scope}:${hash}`,
        windowMs,
      );
      return typeof result === "number" && result <= max;
    },
    async lease(user: string, socket: string, max: number, ttl: number) {
      const now = Date.now();
      return (
        (await redis.eval(
          leaseScript,
          1,
          leaseKey(user),
          now,
          now + ttl,
          max,
          socket,
          ttl,
        )) === 1
      );
    },
    async release(user: string, socket: string) {
      await redis.zrem(leaseKey(user), socket);
    },
  };
}

export function realtimeSettings(env: NodeJS.ProcessEnv) {
  function number(
    name: string,
    defaultValue: number,
    min: number,
    max: number,
  ) {
    const value = env[name] ?? String(defaultValue);
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
      throw new Error(`Invalid ${name}`);
    return Number(value);
  }
  return {
    sockets: number("REALTIME_MAX_SOCKETS_PER_USER", 8, 1, 32),
    connectionRate: number("REALTIME_CONNECTIONS_PER_MINUTE", 60, 1, 1000),
    joinRate: number("REALTIME_JOINS_PER_MINUTE", 30, 1, 1000),
    activityRate: number("REALTIME_ACTIVITY_PER_SECOND", 8, 1, 20),
    validationMs: number("REALTIME_VALIDATION_MS", 5000, 1000, 15000),
  };
}
