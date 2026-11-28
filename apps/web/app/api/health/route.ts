import type { HealthResponse } from "@devcolab/shared-types";

export function GET(): Response {
  const health: HealthResponse<"web"> = { status: "ok", service: "web" };
  return Response.json(health);
}
