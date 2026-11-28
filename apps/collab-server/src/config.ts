import { connectionUrl } from "./infra/connection-url.js";

function readPort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error("COLLAB_PORT must be an integer from 1 to 65535");
  }
  return port;
}

const host = process.env.COLLAB_HOST ?? "127.0.0.1";
if (!host || /[\s/]/.test(host)) {
  throw new Error("COLLAB_HOST must be a hostname or IP address");
}

export const config = {
  host,
  databaseUrl: connectionUrl("DATABASE_URL"),
  redisUrl: connectionUrl("REDIS_URL"),
  port: readPort(process.env.COLLAB_PORT ?? "4000"),
};
