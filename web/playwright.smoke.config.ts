// Suite A: browser smoke tests against the exported real site in out/,
// served by a static file server with nginx semantics (no Next server).
// Run with `npm run test:smoke` (builds first if out/ is missing or stale).
// Port: TEST_PORT (default 4310), see tests/support/ports.mjs.
import { defineConfig, devices } from "@playwright/test";
import { SMOKE_ORIGIN, SMOKE_PORT } from "./tests/support/ports.mjs";

export default defineConfig({
  testDir: "tests/smoke",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 8,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "test-results/smoke/artifacts",
  reporter: [["dot"], ["json", { outputFile: "test-results/smoke/results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    baseURL: SMOKE_ORIGIN,
    screenshot: "only-on-failure",
    trace: "off",
  },
  webServer: {
    command: `node tests/support/static-server.mjs out ${SMOKE_PORT}`,
    url: `${SMOKE_ORIGIN}/__static-server-health`,
    reuseExistingServer: false,
    stdout: "ignore",
  },
});
