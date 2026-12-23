// `npm run test:perf`: Lighthouse budgets (mobile, default simulated
// throttling) on the real export served by the production container.
//
//   npm run test:perf                         build web/Dockerfile, run it on a free port, measure, remove it
//   npm run test:perf -- http://127.0.0.1:8091   measure a site that is already running, e.g.
//       docker run --rm -e CANONICAL_HOST=127.0.0.1 -p 127.0.0.1:8091:8080 <image>
//     (CANONICAL_HOST must be the measured host, else nginx adds X-Robots-Tag: noindex
//     as it does for every non-production host, and SEO fails is-crawlable)
//   PERF_RUNS=5 npm run test:perf -- <url>    more runs per page (default 3; the median run is scored)
//   PERF_JSON=perf.json ...                   also write the per-page medians as JSON
//
// For each page, Lighthouse runs PERF_RUNS times in a fresh headless Chrome
// (desktop Chrome if installed, else Playwright's Chromium); the run with the
// median Performance score is kept (Lighthouse's own `computeMedianRun`), so a
// single noisy run neither passes nor fails the budget. Throttling is fixed:
// Lighthouse's mobile defaults (simulated Slow 4G, 150 ms RTT, 1.6 Mbps,
// 4x CPU slowdown, Moto G Power viewport).
//
// Volume case: when perf builds the image itself (no URL argument), it also
// builds the 60-posts-per-language volume fixture (tests/fixtures/content/volume
// + tests/fixtures/generators/volume.mjs) into build/perf/volume, prepares it
// exactly like the image build does (deploy/prepare-static.mjs: CSP hashes +
// .gz) and serves it with the SAME image (export and CSP map mounted read-only),
// then holds the heaviest realistic pages (the first page of a 60-post home
// feed, the /blog/ archive at its full page size) to the same floors and
// budgets. So growth of the feed or archive cannot silently break Lighthouse.
// With a URL argument only that site is measured (the volume case needs the image).
//
// Fails (exit 1) when any page drops below a category floor or exceeds a
// resource/metric budget (BUDGETS below, set from the optimised numbers with
// headroom). Not part of `test:all`: it needs Docker or a running server and
// takes a few minutes.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";
import { computeMedianRun } from "lighthouse/core/lib/median-run.js";
import { generateVolumePosts } from "../fixtures/generators/volume.mjs";
import { buildExport } from "../support/fixture-build.mjs";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = path.resolve(WEB, "..");
const RUNS = Number(process.env.PERF_RUNS ?? 3);

/** Pages measured: both home pages, an article per language, the OpenAI hub per language (its long-form overview), a model page, pricing, the archive, and the heaviest pages per type. */
const PAGES = [
  "/",
  "/tr/",
  "/blog/openai-current-api-models-explained/",
  "/tr/blog/openai-guncel-api-modelleri-aciklandi/",
  "/openai/",
  "/tr/openai/",
  "/models/gpt-6-3-astra/",
  "/pricing/",
  "/blog/",
  // The heaviest pages per type by gzipped HTML (`node scripts/check-budget.mjs out --report`): the
  // comparison tables, the other company hubs, the heaviest articles.
  "/compare/",
  "/tr/compare/",
  "/anthropic/",
  "/tr/anthropic/",
  "/blog/ai-labs-compared-2026/",
  "/tr/blog/yapay-zeka-sirketleri-karsilastirma-2026/",
];

/** Volume fixture pages (60 posts per language): first feed page (20 cards) and the archive (first 50 entries). */
const VOLUME_PAGES = ["/", "/blog/", "/tr/", "/tr/blog/"];

/** Category floors (0-100) on every page. */
const FLOORS = { performance: 95, seo: 100, accessibility: 95, "best-practices": 95 };

/**
 * Per-page budgets (median run), set from the optimised measurements
 * (2026-12-22, container) with headroom:
 *   JS 144 KB on every page (Next/React runtime; no client components)
 *   transfer 304-311 KB (en), 390-438 KB (tr: + latin-ext fonts on demand)
 *   fonts 99 KB (en), 104 KB (tr: the latin-ext files are replaced by 7 KB Ğ ğ İ Ş ş ₺ subsets;
 *     the full ones, 127 KB, once pushed /tr/openai/ to 529 KB); 27-29 requests incl. header prefetches
 *   (scripts/check-budget.mjs, part of check:html, guards the HTML and font part of this without Docker)
 *   LCP 0.75-0.90 s, CLS 0, TBT < 40 ms
 */
const BUDGETS = {
  /** Script bytes transferred (all JS requests until the page is quiet). */
  jsBytes: 165 * 1024,
  /** Everything transferred. */
  totalBytes: 500 * 1024,
  /** Web font bytes. */
  fontBytes: 250 * 1024,
  /** Requests (incl. the header links' prefetches). */
  requests: 35,
  lcpMs: 1500,
  cls: 0.02,
  tbtMs: 150,
};

/* ----------------------------------------------------------------- server */

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`perf: ${url} did not come up within ${ms / 1000}s`);
}

/** Builds the production image and runs it; returns { base, stop }. */
async function startContainer() {
  const tag = `model-ledger-web:perf-${process.pid}`;
  console.log(`perf: docker build -f web/Dockerfile -t ${tag} . (repo root)`);
  execFileSync("docker", ["build", "-q", "-f", "web/Dockerfile", "-t", tag, "."], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"] });
  const port = await freePort();
  // CANONICAL_HOST=127.0.0.1: the container then serves this host exactly as it
  // serves openai.com.tr in production (no `X-Robots-Tag: noindex`, HSTS header).
  const id = execFileSync("docker", ["run", "-d", "--rm", "-e", "CANONICAL_HOST=127.0.0.1", "-p", `127.0.0.1:${port}:8080`, tag], { encoding: "utf8" }).trim();
  const base = `http://127.0.0.1:${port}`;
  const stop = () => {
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore" });
      execFileSync("docker", ["rmi", "-f", tag], { stdio: "ignore" });
    } catch {
      /* already gone */
    }
  };
  process.on("exit", stop);
  await waitFor(`${base}/healthz`);
  return { base, stop, tag };
}

/**
 * Builds the volume fixture export, prepares it like the image build does and
 * serves it with the already built image; returns { base, stop }.
 */
async function startVolumeContainer(tag) {
  const root = path.join(WEB, "build", "perf");
  const content = path.join(root, "content");
  const out = path.join(root, "volume");
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(path.join(WEB, "tests/fixtures/content/volume"), content, { recursive: true });
  generateVolumePosts(content);
  console.log("perf: building the volume fixture (60 posts per language) into build/perf/volume");
  const b = buildExport({ contentDir: content, outDir: out, log: path.join(root, "volume-build.log") });
  if (b.exitCode !== 0) throw new Error(`perf: volume fixture build failed (exit ${b.exitCode}), see build/perf/volume-build.log`);
  const map = path.join(root, "csp-hashes.map");
  execFileSync(process.execPath, [path.join(REPO, "deploy/prepare-static.mjs"), out, map], { stdio: "inherit" });
  const port = await freePort();
  const id = execFileSync(
    "docker",
    ["run", "-d", "--rm", "-e", "CANONICAL_HOST=127.0.0.1", "-p", `127.0.0.1:${port}:8080`,
      "-v", `${out}:/usr/share/nginx/html:ro`, "-v", `${map}:/etc/nginx/csp-hashes.map:ro`, tag],
    { encoding: "utf8" },
  ).trim();
  const stop = () => {
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore" });
    } catch {
      /* already gone */
    }
  };
  process.on("exit", stop);
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/healthz`);
  return { base, stop };
}

/* ------------------------------------------------------------ lighthouse */

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return found;
  return undefined; // chrome-launcher searches itself; else Playwright's Chromium below
}

async function playwrightChromium() {
  try {
    const { chromium } = await import("@playwright/test");
    return chromium.executablePath();
  } catch {
    return undefined;
  }
}

async function runOnce(url, chromePathValue) {
  const chrome = await chromeLauncher.launch({
    chromePath: chromePathValue,
    chromeFlags: ["--headless=new", "--no-first-run", "--disable-extensions", "--disable-background-networking"],
  });
  try {
    const result = await lighthouse(url, { port: chrome.port, output: "json", logLevel: "error" }, {
      extends: "lighthouse:default",
      settings: {
        formFactor: "mobile",
        throttlingMethod: "simulate",
        onlyCategories: ["performance", "seo", "accessibility", "best-practices"],
        // Same-origin RSC prefetches after load are part of what users download.
        maxWaitForLoad: 45_000,
      },
    });
    return result.lhr;
  } finally {
    await chrome.kill();
  }
}

const score = (lhr, id) => Math.round((lhr.categories[id]?.score ?? 0) * 100);
const audit = (lhr, id) => lhr.audits[id]?.numericValue ?? NaN;

/** Metrics the report table and the budgets use. */
export function summarize(lhr) {
  const items = lhr.audits["network-requests"]?.details?.items ?? [];
  const sum = (pred) => items.filter(pred).reduce((n, r) => n + (r.transferSize ?? 0), 0);
  return {
    performance: score(lhr, "performance"),
    accessibility: score(lhr, "accessibility"),
    bestPractices: score(lhr, "best-practices"),
    seo: score(lhr, "seo"),
    lcpMs: audit(lhr, "largest-contentful-paint"),
    fcpMs: audit(lhr, "first-contentful-paint"),
    siMs: audit(lhr, "speed-index"),
    tbtMs: audit(lhr, "total-blocking-time"),
    cls: audit(lhr, "cumulative-layout-shift"),
    totalBytes: sum(() => true),
    jsBytes: sum((r) => r.resourceType === "Script"),
    fontBytes: sum((r) => r.resourceType === "Font"),
    cssBytes: sum((r) => r.resourceType === "Stylesheet"),
    htmlBytes: sum((r) => r.resourceType === "Document"),
    requests: items.length,
    failing: Object.values(lhr.audits)
      .filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== "informative" && a.scoreDisplayMode !== "manual" && a.scoreDisplayMode !== "notApplicable")
      .map((a) => a.id),
  };
}

const kb = (b) => `${(b / 1024).toFixed(0)} KB`;
const ms = (v) => `${(v / 1000).toFixed(2)} s`;

async function main() {
  const started = Date.now();
  let base = process.argv[2]?.replace(/\/+$/, "");
  let stop = () => {};
  let tag = null;
  if (!base) ({ base, stop, tag } = await startContainer());
  const robots = (await fetch(`${base}/`)).headers.get("x-robots-tag");
  if (robots) {
    console.warn(
      `perf: WARNING ${base}/ sends X-Robots-Tag: ${robots} (not the canonical host), so SEO will fail is-crawlable. ` +
        `Run the container with -e CANONICAL_HOST=<this host> to measure production behaviour.`,
    );
  }
  const chromePathValue = chromePath() ?? (await playwrightChromium());
  console.log(`perf: ${base}, ${RUNS} run(s) per page, Chrome ${chromePathValue ?? "(chrome-launcher default)"}`);

  const rows = [];
  const failures = [];
  const warnings = [];
  const measure = async (site, label, p) => {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      try {
        runs.push(await runOnce(site + p, chromePathValue));
      } catch (e) {
        // Lighthouse throws for some fatal errors (e.g. NO_NAVSTART under machine load).
        runs.push({ runtimeError: { code: e?.code ?? "THROWN", message: String(e?.message ?? e).split("\n")[0] }, audits: {}, categories: {} });
      }
    }
    // A sample Lighthouse could not complete (NO_FCP, NO_NAVSTART: Chrome starved of CPU while the machine
    // is busy) says nothing about the page. One failed sample per page is tolerated, with a visible warning,
    // and the median is taken over the remaining ones; two or more mean the measurement is not trustworthy
    // and fail the page. Budgets and floors are always checked on the completed samples, never relaxed.
    const broken = runs.filter((r) => r.runtimeError || !Number.isFinite(r.audits["first-contentful-paint"]?.numericValue));
    const why = (r) => `${r.runtimeError?.code ?? "no FCP"} ${r.runtimeError?.message ?? ""}`.trim();
    const done = runs.filter((r) => !broken.includes(r));
    if (broken.length >= 2 || !done.length) {
      for (const r of broken) failures.push(`${label}${p}: Lighthouse run failed: ${why(r)}`);
      if (!done.length) {
        console.log(`  ${label}${p}  no completed Lighthouse run`);
        return;
      }
    } else if (broken.length === 1) {
      const msg = `${label}${p}: 1 of ${RUNS} Lighthouse runs failed (${why(broken[0])}); median taken over the other ${done.length}`;
      warnings.push(msg);
      console.warn(`  WARNING ${msg}`);
    }
    const lhr = computeMedianRun(done);
    const m = summarize(lhr);
    rows.push({ page: label + p, ...m, perfRuns: done.map((r) => score(r, "performance")) });
    const fail = (msg) => failures.push(`${label}${p}: ${msg}`);
    for (const [cat, floor] of Object.entries(FLOORS)) if (score(lhr, cat) < floor) fail(`${cat} ${score(lhr, cat)} < ${floor}`);
    if (m.jsBytes > BUDGETS.jsBytes) fail(`JS ${kb(m.jsBytes)} > ${kb(BUDGETS.jsBytes)}`);
    if (m.totalBytes > BUDGETS.totalBytes) fail(`transfer ${kb(m.totalBytes)} > ${kb(BUDGETS.totalBytes)}`);
    if (m.fontBytes > BUDGETS.fontBytes) fail(`fonts ${kb(m.fontBytes)} > ${kb(BUDGETS.fontBytes)}`);
    if (m.requests > BUDGETS.requests) fail(`${m.requests} requests > ${BUDGETS.requests}`);
    if (m.lcpMs > BUDGETS.lcpMs) fail(`LCP ${ms(m.lcpMs)} > ${ms(BUDGETS.lcpMs)}`);
    if (m.cls > BUDGETS.cls) fail(`CLS ${m.cls.toFixed(3)} > ${BUDGETS.cls}`);
    if (m.tbtMs > BUDGETS.tbtMs) fail(`TBT ${m.tbtMs.toFixed(0)} ms > ${BUDGETS.tbtMs} ms`);
    console.log(
      `  ${label}${p}  P${m.performance} A${m.accessibility} BP${m.bestPractices} SEO${m.seo}  LCP ${ms(m.lcpMs)} FCP ${ms(m.fcpMs)} SI ${ms(m.siMs)} ` +
        `TBT ${m.tbtMs.toFixed(0)}ms CLS ${m.cls.toFixed(3)}  ${kb(m.totalBytes)} total, JS ${kb(m.jsBytes)}, fonts ${kb(m.fontBytes)}, ${m.requests} req` +
        `  (perf runs ${rows.at(-1).perfRuns.join("/")})${m.failing.length ? `  audits <0.9: ${m.failing.join(", ")}` : ""}`,
    );
  };
  for (const p of PAGES) await measure(base, "", p);
  let volumeStop = () => {};
  if (tag) {
    console.log(`\nperf: volume fixture (heaviest realistic lists), same image ${tag}`);
    const v = await startVolumeContainer(tag);
    volumeStop = v.stop;
    for (const p of VOLUME_PAGES) await measure(v.base, "volume ", p);
  } else {
    console.log("\nperf: volume fixture not measured (it needs the image; run `npm run test:perf` without a URL)");
  }
  volumeStop();
  stop();

  if (process.env.PERF_JSON) fs.writeFileSync(process.env.PERF_JSON, JSON.stringify({ base, runs: RUNS, rows }, null, 2));
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  if (warnings.length) {
    console.log(`\nperf: ${warnings.length} warning(s): a single failed Lighthouse run per page is tolerated`);
    for (const w of warnings) console.log(`  WARN  ${w}`);
  }
  if (failures.length) {
    console.log(`\nperf: ${failures.length} budget failure(s) in ${secs}s`);
    for (const f of failures) console.log(`  FAIL  ${f}`);
    process.exit(1);
  }
  console.log(`\nperf: ${rows.length} page(s) within budget in ${secs}s`);
}

await main();
