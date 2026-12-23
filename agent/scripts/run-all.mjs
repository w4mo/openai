// `npm run test:all` (agent/): lint, typecheck, unit tests, and when Docker is up the
// Postgres suite (on a dedicated throwaway database) and the container suite. Continues
// past failures, prints one summary table, writes test-results/summary.json.
// Exit code: 0 only if every step that ran passed. Real-model drills (test:live) are
// never run here: they cost money and need credentials.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS = path.join(AGENT, "test-results");
const r = (p) => path.join(RESULTS, p);
// eslint-disable-next-line no-control-regex
const strip = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");

function run(cmd, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], cmd.slice(1), { cwd: AGENT, env: { ...process.env, FORCE_COLOR: "0", ...env } });
    let output = "";
    const tee = (stream) => (chunk) => {
      output += chunk;
      stream.write(chunk);
    };
    child.stdout.on("data", tee(process.stdout));
    child.stderr.on("data", tee(process.stderr));
    child.on("close", (code) => resolve({ code: code ?? 1, output: strip(output) }));
    child.on("error", (err) => resolve({ code: 1, output: String(err) }));
  });
}

const dockerUp = () => spawnSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 }).status === 0;

async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/* ------------------------------ parsers ------------------------------ */

function countTests(tests) {
  return {
    passed: tests.filter((t) => t.status === "passed").length,
    failed: tests.filter((t) => t.status === "failed").length,
    ...(tests.some((t) => t.status === "skipped") ? { skipped: tests.filter((t) => t.status === "skipped").length } : {}),
  };
}

function parseLint(out, code) {
  const m = out.match(/(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/);
  const tests = [];
  let file = "";
  for (const line of out.split("\n")) {
    if (/^\//.test(line)) file = path.relative(AGENT, line.trim());
    const e = line.match(/^\s+(\d+):(\d+)\s+(error|warning)\s+(.*?)\s{2,}(\S+)$/);
    if (e && e[3] === "error") tests.push({ name: `${file}:${e[1]} ${e[5]}`, status: "failed", message: e[4] });
  }
  if (!tests.length) tests.push({ name: "eslint", status: code === 0 ? "passed" : "failed", message: code === 0 ? undefined : out.slice(-2000) });
  return { counts: { errors: Number(m?.[2] ?? (code === 0 ? 0 : tests.length)), warnings: Number(m?.[3] ?? 0) }, tests };
}

function parseTsc(out, code) {
  const tests = out
    .split("\n")
    .filter((l) => /error TS\d+/.test(l))
    .map((l) => ({ name: l.split(": error")[0], status: "failed", message: l }));
  if (!tests.length) tests.push({ name: "typecheck", status: code === 0 ? "passed" : "failed", message: code === 0 ? undefined : out.slice(-2000) });
  return { counts: { errors: code === 0 ? 0 : tests.length }, tests };
}

function parseVitest(out, code, file) {
  if (!fs.existsSync(file)) return { counts: { error: "no results file" }, tests: [{ name: "vitest", status: "failed", message: out.slice(-2000) }] };
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const tests = json.testResults.flatMap((f) =>
    f.assertionResults.map((a) => ({
      name: `${path.relative(AGENT, f.name)} > ${a.fullName}`,
      status: a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped",
      message: a.failureMessages?.length ? strip(a.failureMessages.join("\n")).slice(0, 2000) : undefined,
    })),
  );
  if (json.numFailedTestSuites && !tests.some((t) => t.status === "failed")) {
    tests.push({ name: "test files", status: "failed", message: `${json.numFailedTestSuites} test file(s) failed to run` });
  }
  return { counts: countTests(tests), tests };
}

function parseContainer(out, code, file) {
  if (!fs.existsSync(file)) return { counts: { error: "no results file" }, tests: [{ name: "container suite", status: "failed", message: out.slice(-3000) }] };
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const tests = (json.checks ?? []).map((c) => ({ name: c.name, status: c.status, message: c.message }));
  return { counts: countTests(tests), tests };
}

const skipped = (step, why) => ({ step, command: "-", status: "skipped", exitCode: null, durationMs: 0, counts: {}, tests: [{ name: step, status: "skipped", message: why }] });

/* ------------------------------- steps -------------------------------- */

// Name of the database inside the throwaway container (TEST_DB_NAME or AGENT_TEST_PG_DB overrides, e.g. "t1_r2").
const DB_NAME = (process.env.TEST_DB_NAME ?? process.env.AGENT_TEST_PG_DB ?? "t1").replace(/[^A-Za-z0-9_]/g, "") || "t1";
const PG_FILES = ["test/store.postgres.test.ts", "test/sources.postgres.test.ts", "test/adversarial/budget.postgres.test.ts", "test/p4/topics.postgres.test.ts", "test/audit-store.postgres.test.ts", "test/p5/search-audit.postgres.test.ts"];

async function step(name, cmd, parse, results, env) {
  console.log(`\n${"=".repeat(78)}\n▶ ${name}: ${cmd.join(" ")}\n${"=".repeat(78)}`);
  if (results) fs.rmSync(results, { force: true });
  const t0 = Date.now();
  const { code, output } = await run(cmd, env);
  const durationMs = Date.now() - t0;
  let parsed;
  try {
    parsed = parse(output, code, results);
  } catch (err) {
    parsed = { counts: {}, tests: [{ name, status: "failed", message: `could not parse results: ${err.message}` }] };
  }
  const failed = parsed.tests.some((t) => t.status === "failed");
  return { step: name, command: cmd.join(" "), status: code === 0 && !failed ? "pass" : "fail", exitCode: code, durationMs, counts: parsed.counts, tests: parsed.tests };
}

fs.mkdirSync(RESULTS, { recursive: true });
const startedAt = new Date();
const steps = [];

steps.push(await step("lint", ["npx", "eslint", "."], parseLint));
steps.push(await step("tsc --noEmit", ["npx", "tsc", "--noEmit"], parseTsc));
steps.push(
  await step(
    "unit tests",
    ["npx", "vitest", "run", ...PG_FILES.flatMap((f) => ["--exclude", f]), "--reporter=default", "--reporter=json", `--outputFile=${r("unit/results.json")}`],
    parseVitest,
    r("unit/results.json"),
  ),
);

const docker = dockerUp();
if (!docker) {
  console.log("\n[test:all] Docker is not available: Postgres and container suites SKIPPED.");
  steps.push(skipped("postgres tests", "docker not available"));
  steps.push(skipped("container suite", "docker not available"));
} else {
  // A dedicated, throwaway Postgres on a free port (never the dev database).
  const name = `mlagent-t1-pg-${randomBytes(4).toString("hex")}`;
  const port = await freePort();
  const password = randomBytes(12).toString("hex");
  let pgStep;
  try {
    const started = spawnSync("docker", ["run", "-d", "--rm", "--name", name, "-e", "POSTGRES_USER=agent", "-e", `POSTGRES_PASSWORD=${password}`, "-e", `POSTGRES_DB=${DB_NAME}`, "-p", `127.0.0.1:${port}:5432`, "postgres:17-alpine"], { encoding: "utf8" });
    if (started.status !== 0) throw new Error(`could not start postgres: ${started.stderr}`);
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      ready = spawnSync("docker", ["exec", name, "pg_isready", "-U", "agent", "-d", DB_NAME, "-h", "127.0.0.1"], { stdio: "ignore" }).status === 0;
      if (!ready) await new Promise((res) => setTimeout(res, 1000));
    }
    if (!ready) throw new Error("postgres did not become ready in 60 s");
    pgStep = await step(
      "postgres tests",
      ["npx", "vitest", "run", ...PG_FILES, "--reporter=default", "--reporter=json", `--outputFile=${r("postgres/results.json")}`],
      parseVitest,
      r("postgres/results.json"),
      { TEST_DATABASE_URL: `postgres://agent:${password}@127.0.0.1:${port}/${DB_NAME}` },
    );
    if (pgStep.tests.every((t) => t.status === "skipped")) pgStep.status = "fail";
  } catch (e) {
    pgStep = { step: "postgres tests", command: "-", status: "fail", exitCode: 1, durationMs: 0, counts: {}, tests: [{ name: "postgres setup", status: "failed", message: String(e) }] };
  } finally {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  }
  steps.push(pgStep);
  steps.push(await step("container suite", ["node", "scripts/test-container.mjs"], parseContainer, r("container.json")));
}

/* ------------------------------ summary ------------------------------ */

const ok = steps.every((s) => s.status !== "fail");
const fmtCounts = (c) =>
  Object.entries(c)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
const fmtDur = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
const rows = steps.map((s) => [s.step, s.status.toUpperCase(), fmtCounts(s.counts) || "-", fmtDur(s.durationMs)]);
const head = ["Step", "Result", "Counts", "Duration"];
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
const line = (cells) => "| " + cells.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
const sep = "+-" + widths.map((w) => "-".repeat(w)).join("-+-") + "-+";
const total = Date.now() - startedAt.getTime();

console.log(`\n\nSUMMARY (agent test:all)\n${sep}\n${line(head)}\n${sep}`);
for (const row of rows) console.log(line(row));
console.log(sep);
console.log(`Overall: ${ok ? "PASS" : "FAIL"} in ${fmtDur(total)}   (real-model drills are separate: npm run test:live)`);

const failures = steps.flatMap((s) => s.tests.filter((t) => t.status === "failed").map((t) => ({ step: s.step, ...t })));
if (failures.length) {
  console.log(`\nFAILED (${failures.length}); tests named "FINDING" document known defects (see the T1 report):`);
  for (const f of failures) console.log(`  [${f.step}] ${f.name}\n      ${(f.message ?? "").split("\n").find((l) => l.trim()) ?? ""}`);
}

fs.writeFileSync(path.join(RESULTS, "summary.json"), JSON.stringify({ startedAt: startedAt.toISOString(), durationMs: total, status: ok ? "pass" : "fail", steps }, null, 2));
console.log(`\nWrote ${path.relative(AGENT, path.join(RESULTS, "summary.json"))}`);
process.exit(ok ? 0 : 1);
