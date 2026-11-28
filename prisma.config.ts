import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "prisma/config";
import { connectionUrl } from "./apps/collab-server/src/infra/connection-url.js";

if (existsSync(".env")) loadEnvFile(".env");

const url = connectionUrl("DATABASE_URL");
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "pnpm --filter @devcolab/collab-server db:seed",
  },
  ...(url ? { datasource: { url } } : {}),
});
