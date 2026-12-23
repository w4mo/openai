// `npm run test:all`: runs every check in order, continues past failures,
// prints one summary table and writes test-results/summary.json.
// Exit code: 0 only if every step passed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RESULTS = path.join(WEB, "test-results");
const r = (p) => path.join(RESULTS, p);

const STEPS = [
  { step: "content:check", cmd: ["npm", "run", "content:check"], parse: parseContentCheck },
  { step: "lint", cmd: ["npm", "run", "lint"], parse: parseLint },
  // Route types (PageProps, LayoutProps) are generated into .next/types; on a clean
  // checkout they only exist after a build, so generate them first (Next's documented CI step).
  { step: "tsc --noEmit", cmd: ["sh", "-c", "npx next typegen && npx tsc --noEmit"], parse: parseTsc },
  {
    step: "unit tests",
    cmd: ["npx", "vitest", "run", "--reporter=default", "--reporter=json", `--outputFile=${r("unit/results.json")}`],
    results: r("unit/results.json"),
    parse: parseVitest,
  },
  {
    // The content gate through its real CLI: failing cases + near misses per ERROR rule, JSON shape (tests/gate).
    step: "test:gate",
    cmd: ["npx", "vitest", "run", "-c", "vitest.gate.config.ts", "--reporter=default", "--reporter=json", `--outputFile=${r("gate/results.json")}`],
    results: r("gate/results.json"),
    parse: parseVitest,
  },
  { step: "build", cmd: ["npm", "run", "build"], parse: parseBuild },
  { step: "check:html", cmd: ["npm", "run", "check:html"], parse: parseCheckHtml },
  { step: "test:smoke", cmd: ["npm", "run", "test:smoke"], results: r("smoke/results.json"), parse: parsePlaywright },
  { step: "test:edge", cmd: ["npm", "run", "test:edge"], results: r("edge/results.json"), parse: parsePlaywright },
  // Crawlability, hreflang, robots/sitemap/feeds, raw-vs-rendered parity, hostile metadata, auto-links (tests/seo).
  { step: "test:seo", cmd: ["npm", "run", "test:seo"], results: r("seo/results.json"), parse: parsePlaywright },
];
// Not here (need Docker, take minutes): `npm run test:container` (own summary in
// test-results/container/summary.json) and `npm run test:perf`.

const strip = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");

function run(cmd) {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], cmd.slice(1), { cwd: WEB, env: { ...process.env, FORCE_COLOR: "0" } });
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

/* ------------------------------ parsers ------------------------------ */
// Each returns { counts: {...}, tests: [{ name, status: "passed"|"failed"|"skipped", message? }] }

function parseContentCheck(out, code) {
  const m = out.match(/(\d+) error\(s\), (\d+) warning\(s\)/);
  const errors = out.split("\n").filter((l) => l.startsWith("ERROR "));
  const tests = errors.map((l) => ({ name: l.slice(6).split(": ")[0], status: "failed", message: l }));
  if (!tests.length) tests.push({ name: "content tree is valid", status: code === 0 ? "passed" : "failed", message: code === 0 ? undefined : out.slice(-2000) });
  return { counts: { errors: Number(m?.[1] ?? errors.length), warnings: Number(m?.[2] ?? 0) }, tests };
}

function parseLint(out, code) {
  const m = out.match(/(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/);
  const tests = [];
  let file = "";
  for (const line of out.split("\n")) {
    if (/^\//.test(line)) file = path.relative(WEB, line.trim());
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
      name: `${path.relative(WEB, f.name)} > ${a.fullName}`,
      status: a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped",
      message: a.failureMessages?.length ? strip(a.failureMessages.join("\n")).slice(0, 2000) : undefined,
    })),
  );
  if (json.numFailedTestSuites && !tests.some((t) => t.status === "failed")) {
    tests.push({ name: "test files", status: "failed", message: `${json.numFailedTestSuites} test file(s) failed to run` });
  }
  return { counts: countTests(tests), tests };
}

function parseBuild(out, code) {
  return {
    counts: {},
    tests: [{ name: "next build + postbuild", status: code === 0 ? "passed" : "failed", message: code === 0 ? undefined : out.slice(-3000) }],
  };
}

function parseCheckHtml(out, code) {
  const m = out.match(/check-html: (\d+) pages, (\d+) error\(s\), (\d+) warning\(s\)/);
  const tests = [];
  let current = null;
  for (const line of out.split("\n")) {
    const page = line.match(/^(\/\S*)\s+\(/);
    if (page) current = { name: page[1], errors: [], warnings: [] };
    const e = line.match(/^\s+ERROR\s+(.*)$/);
    const w = line.match(/^\s+warn\s+(.*)$/);
    if (current && e) current.errors.push(e[1]);
    if (current && w) current.warnings.push(w[1]);
    if (page) tests.push(current);
  }
  const failed = tests.filter((t) => t.errors.length).map((t) => ({ name: t.name, status: "failed", message: t.errors.join("\n") }));
  const pages = Number(m?.[1] ?? 0);
  return {
    counts: { pages, errors: Number(m?.[2] ?? failed.length), warnings: Number(m?.[3] ?? 0) },
    tests: failed.length ? failed : [{ name: `${pages} pages`, status: code === 0 ? "passed" : "failed", message: code === 0 ? undefined : out.slice(-2000) }],
  };
}

const extras = { axeModerate: [], volume: [] };

function parsePlaywright(out, code, file) {
  if (!fs.existsSync(file)) {
    return { counts: { error: "tests did not run" }, tests: [{ name: "playwright", status: "failed", message: out.slice(-3000) }] };
  }
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const tests = [];
  const walk = (suite, titles) => {
    for (const s of suite.suites ?? []) walk(s, s.title && !s.title.endsWith(".ts") ? [...titles, s.title] : titles);
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests) {
        const last = t.results.at(-1);
        const status = t.status === "expected" ? "passed" : t.status === "skipped" ? "skipped" : "failed";
        const message = last?.errors?.length ? strip(last.errors.map((e) => e.message ?? "").join("\n")).slice(0, 3000) : undefined;
        tests.push({ name: `${spec.file} › ${[...titles, spec.title].join(" › ")}`, status, message });
        for (const a of t.annotations ?? []) {
          if (a.type === "axe-moderate") extras.axeModerate.push(a.description);
          if (a.type === "volume") extras.volume.push(JSON.parse(a.description));
        }
      }
    }
  };
  for (const s of json.suites ?? []) walk(s, []);
  for (const e of json.errors ?? []) tests.push({ name: "playwright (global)", status: "failed", message: strip(e.message ?? "") });
  return { counts: countTests(tests), tests };
}

function countTests(tests) {
  return {
    passed: tests.filter((t) => t.status === "passed").length,
    failed: tests.filter((t) => t.status === "failed").length,
    ...(tests.some((t) => t.status === "skipped") ? { skipped: tests.filter((t) => t.status === "skipped").length } : {}),
  };
}

/* ------------------------------- main -------------------------------- */

fs.mkdirSync(RESULTS, { recursive: true });
const startedAt = new Date();
const steps = [];
for (const s of STEPS) {
  console.log(`\n${"=".repeat(78)}\n▶ ${s.step}: ${s.cmd.join(" ")}\n${"=".repeat(78)}`);
  if (s.results) fs.rmSync(s.results, { force: true });
  const t0 = Date.now();
  const { code, output } = await run(s.cmd);
  const durationMs = Date.now() - t0;
  let parsed;
  try {
    parsed = s.parse(output, code, s.results);
  } catch (err) {
    parsed = { counts: {}, tests: [{ name: s.step, status: "failed", message: `could not parse results: ${err.message}` }] };
  }
  const failedTests = parsed.tests.some((t) => t.status === "failed");
  steps.push({ step: s.step, command: s.cmd.join(" "), status: code === 0 && !failedTests ? "pass" : "fail", exitCode: code, durationMs, counts: parsed.counts, tests: parsed.tests });
}

const ok = steps.every((s) => s.status === "pass");
const fmtCounts = (c) =>
  Object.entries(c)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
const fmtDur = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
const rows = steps.map((s) => [s.step, s.status === "pass" ? "PASS" : "FAIL", fmtCounts(s.counts), fmtDur(s.durationMs)]);
const head = ["Step", "Result", "Counts", "Duration"];
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (cells) => "| " + cells.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
const sep = "+-" + widths.map((w) => "-".repeat(w)).join("-+-") + "-+";
const total = Date.now() - startedAt.getTime();

console.log(`\n\nSUMMARY (test:all)\n${sep}\n${line(head)}\n${sep}`);
for (const r of rows) console.log(line(r));
console.log(sep);
console.log(`Overall: ${ok ? "PASS" : "FAIL"} in ${fmtDur(total)}`);

const failures = steps.flatMap((s) => s.tests.filter((t) => t.status === "failed").map((t) => ({ step: s.step, ...t })));
if (failures.length) {
  console.log(`\nFAILED (${failures.length}):`);
  for (const f of failures) console.log(`  [${f.step}] ${f.name}\n      ${(f.message ?? "").split("\n").find((l) => l.trim()) ?? ""}`);
}
if (extras.axeModerate.length) console.log(`\nModerate/minor axe findings (reported, not failed): ${extras.axeModerate.length}; see test-results/summary.json`);
if (extras.volume.length) {
  console.log("\nVolume fixture (reported, not failed):");
  for (const v of extras.volume) console.log(`  ${v.page.padEnd(26)} ${String(v.cards).padStart(3)} cards  HTML ${v.htmlKB} KB (${v.htmlGzipKB} KB gzip)  total ${v.totalKB} KB  ${v.domNodes} DOM nodes  ${v.screensAt812px} screens tall at 375px`);
}

const summary = {
  startedAt: startedAt.toISOString(),
  durationMs: total,
  status: ok ? "pass" : "fail",
  steps,
  axeModerate: extras.axeModerate,
  volume: extras.volume,
};
fs.writeFileSync(path.join(RESULTS, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`\nWrote ${path.relative(WEB, path.join(RESULTS, "summary.json"))}`);
process.exit(ok ? 0 : 1);
