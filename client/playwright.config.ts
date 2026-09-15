import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/global-teardown.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.NEXUS_E2E_EXTERNAL_SERVERS ? undefined : [
    {
      command: "node ../server/node_modules/tsx/dist/cli.mjs ../server/tests/e2eServer.ts",
      url: "http://127.0.0.1:5001/ready",
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
    {
      command: "node node_modules/next/dist/bin/next dev --port 3000",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        NEXT_PUBLIC_API_URL: "http://localhost:5001/api",
        NEXT_PUBLIC_SOCKET_URL: "http://localhost:5001",
      },
    },
  ],
});
