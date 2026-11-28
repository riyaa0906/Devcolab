import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 60_000,
  outputDir: "test-results/phase5",
  use: {
    baseURL: "http://127.0.0.1:3002",
    browserName: "chromium",
    viewport: { width: 1440, height: 950 },
  },
  webServer: [
    {
      command:
        "pnpm --filter @devcolab/collab-server exec tsx tools/browser-test-server.ts",
      url: "http://127.0.0.1:4000/health/ready",
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 6000 },
      timeout: 30000,
    },
    {
      command:
        process.env.PLAYWRIGHT_PRODUCTION === "1"
          ? "pnpm --filter @devcolab/web start"
          : "pnpm dev:web",
      url: "http://127.0.0.1:3002/api/health",
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 6000 },
      timeout: 60000,
    },
  ],
});
