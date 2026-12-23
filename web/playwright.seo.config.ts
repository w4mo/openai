// Suite S: SEO as a search engine sees it. `npm run test:seo` first runs
// tests/seo/build-fixtures.mjs (ensures out/ is current, builds the SEO
// fixtures into build/seo/out/<name>), then this config serves the real export
// and each fixture build with nginx semantics (tests/support/static-server.mjs)
// on ports derived from TEST_PORT (tests/support/ports.mjs) and runs tests/seo.
import { defineConfig, devices } from "@playwright/test";
import { originOf, SEO_PORT } from "./tests/support/ports.mjs";
import { outDirOf, SEO_FIXTURES } from "./tests/seo/fixtures.config.mjs";

const servers = [
  { dir: "out", port: SEO_PORT },
  ...SEO_FIXTURES.map((fx) => ({ dir: outDirOf(fx.name), port: fx.port })),
];

export default defineConfig({
  testDir: "tests/seo",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 8,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  outputDir: "test-results/seo/artifacts",
  reporter: [["dot"], ["json", { outputFile: "test-results/seo/results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    trace: "off",
  },
  webServer: servers.map((s) => ({
    command: `node tests/support/static-server.mjs ${s.dir} ${s.port}`,
    url: `${originOf(s.port)}/__static-server-health`,
    reuseExistingServer: false,
    stdout: "ignore" as const,
  })),
});
