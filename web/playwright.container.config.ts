// Suite C (container): HTTP-level checks of the running production container.
// Started by tests/container/run.mjs (`npm run test:container`), which builds
// and runs the image and passes CONTAINER_BASE / CONTAINER_ID / HARDENED_BASE.
// No webServer: the container is the server.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/container",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 4,
  timeout: 120_000,
  outputDir: "test-results/container/artifacts",
  reporter: [["dot"], ["json", { outputFile: "test-results/container/results.json" }]],
  use: { ...devices["Desktop Chrome"], trace: "off" },
});
