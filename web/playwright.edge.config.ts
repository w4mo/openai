// Suite B: edge cases. `npm run test:edge` first runs tests/edge/build-fixtures.mjs
// (fixture content -> build/edge/out/<fixture>), then this config serves each
// fixture build on its own port (derived from TEST_PORT, see
// tests/support/ports.mjs) and runs the specs in tests/edge.
import { defineConfig, devices } from "@playwright/test";
import { outDirOf, SUCCESS_FIXTURES } from "./tests/edge/fixtures.config.mjs";
import { originOf } from "./tests/support/ports.mjs";

export default defineConfig({
  testDir: "tests/edge",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 8,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "test-results/edge/artifacts",
  reporter: [["dot"], ["json", { outputFile: "test-results/edge/results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    trace: "off",
  },
  webServer: SUCCESS_FIXTURES.map((fx) => ({
    command: `node tests/support/static-server.mjs ${outDirOf(fx.name)} ${fx.port}`,
    url: `${originOf(fx.port)}/__static-server-health`,
    reuseExistingServer: false,
    stdout: "ignore" as const,
  })),
});
