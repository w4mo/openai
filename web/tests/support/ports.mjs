// The one place test ports come from. Set TEST_PORT to move every test server
// (e.g. when another process already listens on the default):
//
//   TEST_PORT=5310 npm run test:all
//
//   smoke suite (real export)       TEST_PORT        (default 4310)
//   edge suite, fixture i (0-based) TEST_PORT + 11 + i  (default 4321, 4322, 4323)
//   seo suite, real export          TEST_PORT + 21      (default 4331)
//   seo suite, fixture i (0-based)  TEST_PORT + 22 + i  (default 4332, 4333, 4334)
//
// Read by playwright.smoke.config.ts, playwright.edge.config.ts (via
// tests/edge/fixtures.config.mjs), the specs (tests/smoke/site.ts,
// tests/edge/site.ts) and, as its default, tests/support/static-server.mjs.
export const DEFAULT_TEST_PORT = 4310;

function readPort() {
  const raw = process.env.TEST_PORT?.trim();
  if (!raw) return DEFAULT_TEST_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535 - 20) {
    throw new Error(`TEST_PORT must be an integer between 1024 and ${65535 - 20}, got \`${raw}\``);
  }
  return n;
}

export const TEST_PORT = readPort();
export const TEST_HOST = "127.0.0.1";
export const originOf = (port) => `http://${TEST_HOST}:${port}`;

/** Port of the smoke suite's static server (the real export in out/). */
export const SMOKE_PORT = TEST_PORT;
export const SMOKE_ORIGIN = originOf(SMOKE_PORT);

/** Port of the edge suite's static server for the i-th fixture build. */
export const edgePort = (i) => TEST_PORT + 11 + i;

/** Port of the SEO suite's static server for the real export (out/). */
export const SEO_PORT = TEST_PORT + 21;
/** Port of the SEO suite's static server for its i-th fixture build. */
export const seoPort = (i) => TEST_PORT + 22 + i;
