import { Router } from "express";
import type { HealthResponse } from "@devcolab/shared-types";

export const healthRouter = Router();

healthRouter.get("/health", (_request, response) => {
  const health: HealthResponse<"collab-server"> = {
    status: "ok",
    service: "collab-server",
  };
  response.json(health);
});
