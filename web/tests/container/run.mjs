// `npm run test:container`: builds the production image (web/Dockerfile, repo
// root as context), runs it, tests it, removes it. Prints one summary table
// and writes test-results/container/summary.json. Exit 0 only if every step passed.
//
// Steps
//   image build            docker build of the real site (must succeed)
//   run container          docker run (CANONICAL_HOST=openai.com.tr) on a free loopback port; /healthz up
//   run hardened           same image with --read-only, --cap-drop ALL, no-new-privileges
//                          (tmpfs /tmp, and /etc/nginx/conf.d owned by uid 101 where the entrypoint
//                          renders the config template); reported to the spec
//   container spec         tests/container/container.spec.ts (Playwright, HTTP-level)
//   smoke-container.sh     scripts/smoke-container.sh <base> openai.com.tr
//   browser-csp            tests/scripts/browser-csp.mjs <base> (real browser, CSP violations)
//   build blocks: invalid content     `docker build --target build` with a schema error must FAIL
//   build blocks: quality-gate error  `docker build --target build` with a content:check ERROR must FAIL
//
// Needs Docker. Ports are chosen free at run time (never fixed), images and
// containers are tagged with this process id and removed at the end, also on failure.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = path.resolve(WEB, "..");
const RESULTS = path.join(WEB, "test-results", "container");
const TAG = `model-ledger-web:container-test-${process.pid}`;
const cleanup = { containers: new Set(), images: new Set([TAG]), dirs: new Set() };

const strip = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd ?? WEB, env: { ...process.env, FORCE_COLOR: "0", ...(opts.env ?? {}) } });
    let output = "";
    const tee = (stream) => (c) => {
      output += c;
      if (!opts.quiet) stream.write(c);
    };
    child.stdout.on("data", tee(process.stdout));
    child.stderr.on("data", tee(process.stderr));
    child.on("close", (code) => resolve({ code: code ?? 1, output: strip(output) }));
    child.on("error", (e) => resolve({ code: 1, output: String(e) }));
  });
}
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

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

/** Polls /healthz through the event loop (bounded, not a fixed sleep). */
async function waitHealthy(base, id, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return null;
    } catch {
      /* not up yet */
    }
    try {
      if (docker("inspect", "-f", "{{.State.Running}}", id) !== "true") break;
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  let logs = "";
  try {
    logs = execFileSync("docker", ["logs", id], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    logs = String(e.stderr ?? e);
  }
  return `container ${id.slice(0, 12)} not healthy within ${ms / 1000}s; logs:\n${logs.slice(-2000)}`;
}

async function startContainer(extra = []) {
  const port = await freePort();
  const id = docker("run", "-d", ...extra, "-e", "CANONICAL_HOST=openai.com.tr", "-p", `127.0.0.1:${port}:8080`, TAG);
  cleanup.containers.add(id);
  const base = `http://127.0.0.1:${port}`;
  const err = await waitHealthy(base, id);
  return { id, base, err };
}

/** A copy of the build context (web/ without heavy dirs, deploy/, .dockerignore) with a given content tree. */
function contextWith(contentDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-ctx-"));
  cleanup.dirs.add(dir);
  const skip = new Set(["node_modules", ".next", "out", "build", "test-results", ".og-cache", "playwright-report"]);
  fs.cpSync(path.join(REPO, "web"), path.join(dir, "web"), { recursive: true, filter: (src) => !skip.has(path.basename(src)) || path.dirname(src) !== path.join(REPO, "web") });
  fs.cpSync(path.join(REPO, "deploy"), path.join(dir, "deploy"), { recursive: true });
  fs.copyFileSync(path.join(REPO, ".dockerignore"), path.join(dir, ".dockerignore"));
  fs.cpSync(contentDir, path.join(dir, "content"), { recursive: true });
  return dir;
}

/** quality-base + an edit, as a whole site's content. */
function qualityContent(edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-content-"));
  cleanup.dirs.add(dir);
  fs.cpSync(path.join(WEB, "tests/fixtures/content/quality-base"), dir, { recursive: true });
  edit(dir);
  return dir;
}

/* ------------------------------------------------------------- steps --- */

const steps = [];
async function step(name, fn) {
  console.log(`\n${"=".repeat(78)}\n▶ ${name}\n${"=".repeat(78)}`);
  const t0 = Date.now();
  let res;
  try {
    res = await fn();
  } catch (e) {
    res = { tests: [{ name, status: "failed", message: String(e?.stack ?? e).slice(0, 3000) }] };
  }
  const tests = res.tests ?? [];
  const failed = tests.some((t) => t.status === "failed");
  steps.push({ step: name, status: failed ? "fail" : "pass", durationMs: Date.now() - t0, counts: res.counts ?? countTests(tests), tests });
  return res;
}
function countTests(tests) {
  return { passed: tests.filter((t) => t.status === "passed").length, failed: tests.filter((t) => t.status === "failed").length };
}
const one = (name, ok, message) => ({ tests: [{ name, status: ok ? "passed" : "failed", ...(ok ? {} : { message }) }] });

function parsePlaywright(file, output) {
  if (!fs.existsSync(file)) return { tests: [{ name: "playwright", status: "failed", message: output.slice(-3000) }] };
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const tests = [];
  const walk = (suite, titles) => {
    for (const s of suite.suites ?? []) walk(s, s.title && !s.title.endsWith(".ts") ? [...titles, s.title] : titles);
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests) {
        const last = t.results.at(-1);
        tests.push({
          name: `${spec.file} › ${[...titles, spec.title].join(" › ")}`,
          status: t.status === "expected" ? "passed" : t.status === "skipped" ? "skipped" : "failed",
          message: last?.errors?.length ? strip(last.errors.map((e) => e.message ?? "").join("\n")).slice(0, 3000) : undefined,
        });
      }
  };
  for (const s of json.suites ?? []) walk(s, []);
  for (const e of json.errors ?? []) tests.push({ name: "playwright (global)", status: "failed", message: strip(e.message ?? "") });
  return { tests };
}

async function main() {
  fs.mkdirSync(RESULTS, { recursive: true });
  const started = Date.now();
  try {
    docker("version", "--format", "{{.Server.Version}}");
  } catch (e) {
    console.error(`test:container needs a running Docker daemon: ${e.message}`);
    process.exit(1);
  }

  const built = await step("image build", async () => {
    const r = await run("docker", ["build", "-f", "web/Dockerfile", "-t", TAG, "."], { cwd: REPO });
    return one("docker build -f web/Dockerfile . succeeds", r.code === 0, r.output.slice(-3000));
  });
  const imageOk = built.tests[0].status === "passed";

  let main = null;
  let hardened = { base: "", err: "image build failed" };
  if (imageOk) {
    await step("run container", async () => {
      main = await startContainer();
      return one(`container healthy on ${main.base}`, !main.err, main.err);
    });
    await step("run hardened", async () => {
      hardened = await startContainer(["--read-only", "--tmpfs", "/tmp", "--tmpfs", "/etc/nginx/conf.d:uid=101,gid=101,mode=0755", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"]);
      // Reported as a test in the spec; here only informational.
      return one(`hardened container ${hardened.err ? "did not start" : `healthy on ${hardened.base}`}`, true);
    });
  }

  if (main && !main.err) {
    await step("container spec", async () => {
      const file = path.join(RESULTS, "results.json");
      fs.rmSync(file, { force: true });
      const r = await run("npx", ["playwright", "test", "-c", "playwright.container.config.ts"], {
        env: { CONTAINER_BASE: main.base, CONTAINER_ID: main.id, HARDENED_BASE: hardened.err ? "" : hardened.base, HARDENED_ERROR: hardened.err ?? "" },
      });
      return parsePlaywright(file, r.output);
    });
    await step("smoke-container.sh", async () => {
      const r = await run("bash", [path.join(REPO, "scripts/smoke-container.sh"), main.base, "openai.com.tr"]);
      const tests = r.output
        .split("\n")
        .map((l) => l.match(/^\s+(ok|FAIL)\s+(.*)$/))
        .filter(Boolean)
        .map((m) => ({ name: m[2], status: m[1] === "ok" ? "passed" : "failed", ...(m[1] === "FAIL" ? { message: m[2] } : {}) }));
      if (r.code !== 0 && !tests.some((t) => t.status === "failed")) tests.push({ name: "smoke-container.sh exit code", status: "failed", message: r.output.slice(-2000) });
      return { tests };
    });
    await step("browser-csp", async () => {
      const r = await run(process.execPath, [path.join(WEB, "tests/scripts/browser-csp.mjs"), main.base]);
      const m = r.output.match(/browser-csp: (\d+) page\(s\), (\d+) response\(s\), (\d+) finding\(s\)/);
      return { counts: { pages: Number(m?.[1] ?? 0), findings: Number(m?.[3] ?? -1) }, ...one("no CSP violation, console error or failed request on any page (hover prefetches included)", r.code === 0, r.output.slice(-3000)) };
    });
  }

  // Which content problems actually block the image build (the Dockerfile runs only `npm run build`).
  await step("build blocks: invalid content", async () => {
    const content = qualityContent((d) => {
      const f = path.join(d, "posts/en/orbit-2-vs-mini-prices.mdx");
      fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("type: comparison", "type: opinion"));
    });
    const r = await run("docker", ["build", "--target", "build", "-f", "web/Dockerfile", "-t", `${TAG}-invalid`, "."], { cwd: contextWith(content), quiet: true });
    cleanup.images.add(`${TAG}-invalid`);
    // It must fail BECAUSE of the content (not, say, a type error elsewhere).
    const why = /Content validation failed/.test(r.output) && /\[type\]/.test(r.output);
    return one(
      "docker build fails on a frontmatter schema error (type: opinion), naming the content error",
      r.code !== 0 && why,
      r.code === 0 ? `the image built although the content is invalid:\n${r.output.slice(-1500)}` : `the build failed for another reason:\n${r.output.slice(-1500)}`,
    );
  });
  await step("build blocks: quality-gate error", async () => {
    const content = qualityContent((d) => fs.cpSync(path.join(WEB, "tests/fixtures/failures/quality-verdict-language"), d, { recursive: true }));
    const gate = await run(path.join(WEB, "node_modules/.bin/tsx"), ["src/lib/content/check-cli.ts", content], { quiet: true });
    const r = await run("docker", ["build", "--target", "build", "-f", "web/Dockerfile", "-t", `${TAG}-quality`, "."], { cwd: contextWith(content), quiet: true });
    cleanup.images.add(`${TAG}-quality`);
    return {
      tests: [
        { name: "precondition: `npm run content:check` reports the claims/winner-verdict ERROR (exit 1)", status: gate.code === 1 && /claims\/winner-verdict/.test(gate.output) ? "passed" : "failed", message: gate.output.slice(-1500) },
        {
          name: "docker build fails when content:check has an ERROR (quality-verdict-language)",
          status: r.code !== 0 && /winner-verdict|content:check|Content validation failed/.test(r.output) ? "passed" : "failed",
          message: r.code !== 0 ? `the build failed, but not because of the quality gate:\n${r.output.slice(-1500)}` :
            "FINDING: the image builds although `npm run content:check` exits 1. web/Dockerfile runs only `npm run build`, and `next build` validates schemas/references/links " +
            "(createContentStore) but never runs the quality gate (runQualityGate is only called by check-cli.ts and validateContent). Content that fails the gate ships. " +
            "Fix: run `npm run content:check` in the Dockerfile build stage before `npm run build` (or make `build`/`prebuild` run it).",
        },
      ],
    };
  });

  // Report.
  const total = Date.now() - started;
  const ok = steps.every((s) => s.status === "pass");
  const fmtDur = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
  const fmtCounts = (c) => Object.entries(c).map(([k, v]) => `${v} ${k}`).join(", ");
  const rows = steps.map((s) => [s.step, s.status === "pass" ? "PASS" : "FAIL", fmtCounts(s.counts), fmtDur(s.durationMs)]);
  const head = ["Step", "Result", "Counts", "Duration"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => "| " + cells.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
  const sep = "+-" + widths.map((w) => "-".repeat(w)).join("-+-") + "-+";
  console.log(`\n\nSUMMARY (test:container)\n${sep}\n${line(head)}\n${sep}`);
  for (const r of rows) console.log(line(r));
  console.log(sep);
  console.log(`Overall: ${ok ? "PASS" : "FAIL"} in ${fmtDur(total)}`);
  const failures = steps.flatMap((s) => s.tests.filter((t) => t.status === "failed").map((t) => ({ step: s.step, ...t })));
  if (failures.length) {
    console.log(`\nFAILED (${failures.length}):`);
    for (const f of failures) console.log(`  [${f.step}] ${f.name}\n      ${(f.message ?? "").split("\n").find((l) => l.trim()) ?? ""}`);
  }
  fs.writeFileSync(path.join(RESULTS, "summary.json"), JSON.stringify({ startedAt: new Date(started).toISOString(), durationMs: total, status: ok ? "pass" : "fail", image: TAG, steps }, null, 2));
  console.log(`\nWrote ${path.relative(WEB, path.join(RESULTS, "summary.json"))}`);
  return ok;
}

function doCleanup() {
  for (const id of cleanup.containers) {
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore" });
    } catch {}
  }
  for (const img of cleanup.images) {
    try {
      execFileSync("docker", ["rmi", "-f", img], { stdio: "ignore" });
    } catch {}
  }
  for (const d of cleanup.dirs) fs.rmSync(d, { recursive: true, force: true });
  cleanup.containers.clear();
  cleanup.images.clear();
  cleanup.dirs.clear();
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => (doCleanup(), process.exit(130)));

let ok = false;
try {
  ok = await main();
} finally {
  doCleanup();
}
process.exit(ok ? 0 : 1);
