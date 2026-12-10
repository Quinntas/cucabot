import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env["E2E_PORT"] ?? 3101);

/**
 * Smoke tests for the dashboard. They start the Vite dev server and mock the
 * API in the browser, so no database or GitHub App is needed:
 *   bun run test:e2e   (first run: bunx playwright install chromium)
 * Specs are `e2e/*.e2e.ts` so `bun test` doesn't pick them up.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: process.env["CI"] !== undefined,
  retries: process.env["CI"] === undefined ? 0 : 2,
  reporter: process.env["CI"] === undefined ? "list" : "github",
  // The dev server compiles each route on its first visit, which can take
  // several seconds while parallel workers share it.
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `bun x vite dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: process.env["CI"] === undefined,
    timeout: 120_000,
  },
});
