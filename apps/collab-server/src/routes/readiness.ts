import type { ReadinessResponse } from "@devcolab/shared-types";
import { Router } from "express";
import type { createInfrastructure } from "../infra/index.js";

const timeoutMs = 1200;

async function check(probe: () => Promise<unknown>): Promise<"up" | "down"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"down">((resolve) => {
    timer = setTimeout(() => resolve("down"), timeoutMs);
  });
  try {
    const result = Promise.resolve()
      .then(probe)
      .then(
        () => "up" as const,
        () => "down" as const,
      );
    return await Promise.race([result, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createReadinessRouter(
  infrastructure: ReturnType<typeof createInfrastructure>,
) {
  const router = Router();
  const { database, redis } = infrastructure;
  router.get("/health/ready", async (_request, response) => {
    const [postgres, redisStatus] = await Promise.all([
      database ? check(() => database.$queryRaw`SELECT 1`) : "down",
      redis ? check(() => redis.ping()) : "down",
    ] as const);
    const ready = postgres === "up" && redisStatus === "up";
    const body: ReadinessResponse = {
      status: ready ? "ready" : "unavailable",
      service: "collab-server",
      checks: { postgres, redis: redisStatus },
    };
    response
      .set("Cache-Control", "no-store")
      .status(ready ? 200 : 503)
      .json(body);
  });
  return router;
}
