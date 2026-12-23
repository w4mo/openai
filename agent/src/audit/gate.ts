/**
 * The code gate (task 5.3, hardened in 5.R1): what an auditor commit must pass before it can
 * reach main.
 *
 *   1. diff policy on the full diff base..head (audit/diff-policy.ts), git plumbing and the
 *      TypeScript parser only: paths, modes, sizes, the AST content rules, the judges' import
 *      closure;
 *   2. a clean checkout of the commit (`git archive`, no .git directory), in which every
 *      protected path (tests, checkers, quality rules, configs, manifests, lockfiles, deploy/,
 *      content/, and every file a judge imports: judges.ts) is deleted and re-extracted from
 *      the BASE commit: the change cannot edit its own judge even if step 1 had a hole;
 *   3. install from the base lockfile (`npm ci --ignore-scripts`, the only step with network;
 *      then `npm rebuild` offline), or a copy of the baseline checkout's installed tree when the
 *      lockfile is byte-identical (it must be: manifests are protected). This checkout is then
 *      the PRISTINE copy: judges verified against the base before every step and bound read-only in bwrap, dependencies read-only;
 *   4. lint, typecheck (next typegen + tsc), unit tests, the content-gate tests, content:check,
 *      production build, check:html (HTML, SEO files, links, JSON-LD, affiliation claims), the
 *      Playwright smoke, edge and SEO suites and the Lighthouse budgets, each in the sandbox
 *      (audit/sandbox.ts: no secrets in the environment, NO network at all, own timeout, the
 *      checkout at the production path /app, the judges and node_modules mounted read-only).
 *      Judges are immutable during the run: before every step the pristine checkout is
 *      verified against the base's hash manifest of the protected paths (git blob ids; a
 *      changed, missing or planted protected file fails the gate), and each step runs in a
 *      FRESH COPY of the pristine build inputs (plus the build step's out/ for the steps that
 *      judge it), so an earlier step's side effects cannot reach a later one;
 *   5. the before/after comparison of the two exports (audit/compare.ts, incl. affiliation
 *      claims anywhere in the rendered site);
 *   6. the browser check of the statements (visibility-check.mjs) on a sample covering every
 *      page type in both languages and every page whose HTML or CSS differs from the base.
 *
 * Retries: a step the gate's OWN TIMER killed (CommandResult.timedOut) is run once more in a
 * fresh copy; text in a step's output never earns a retry. A step that passes on that retry is
 * recorded as flaky (GateOutcome.flaky, a "(flaky ...)" step record); the same step flaky in two
 * gates in a row blocks (history in <workDir>/flaky-history.json).
 *
 * The baseline (the base commit, built the same way) also yields the checker outputs that the
 * audit's deterministic findings are made from.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { GitRunner } from "../publish/git.js";
import { redact } from "../util/redact.js";
import { compareScans, DEFAULT_COMPARE, type Comparison, type CompareOptions } from "./compare.js";
import { DEFAULT_DIFF_LIMITS, evaluateDiff, type DiffLimits, type DiffPolicyResult } from "./diff-policy.js";
import { closureMatcher, isJudgePath, judgeClosureAt } from "./judges.js";
import { isAuditorProtected } from "./policy.js";
import type { CommandRunner } from "./sandbox.js";
import { scanExport, type SiteScan } from "./site-scan.js";
import type { GateStepRecord } from "./store.js";

const execFileP = promisify(execFile);

export interface GateStepSpec {
  name: string;
  argv: string[];
  network?: boolean;
  timeoutMs: number;
  env?: Record<string, string>;
  /** Steps after a failed blocking step are skipped. */
  blocking?: boolean;
  /** Production-image environment names (the site build). */
  parity?: boolean;
  /** This step's out/ is the export the later steps and the comparison judge. */
  producesBuild?: boolean;
  /** The step reads the build's out/. */
  needsBuild?: boolean;
}

export interface GateConfig {
  /** Scratch directory for checkouts and logs (outside every clone). */
  workDir: string;
  siteOrigin: string;
  testPort: number;
  /** Second port (perf server). */
  perfPort: number;
  browserSuites: boolean;
  perf: boolean;
  /** Per-step timeouts, ms. */
  timeouts: { install: number; quick: number; tests: number; build: number; browser: number; perf: number };
  /** Hard cap for one evaluate() (all steps). */
  totalTimeoutMs: number;
  diffLimits: DiffLimits;
  compare: CompareOptions;
  /** Extra environment for browser steps (PLAYWRIGHT_BROWSERS_PATH, CHROME_PATH). */
  browserEnv: Record<string, string>;
  /** Directory of the agent's gate tools (serve-static.mjs, visibility-check.mjs), copied into each step. */
  toolsDir: string;
  /** Most pages the browser statement check loads (per viewport). */
  visibilitySampleMax: number;
}

const MIN = 60_000;
export const DEFAULT_GATE_TIMEOUTS: GateConfig["timeouts"] = { install: 15 * MIN, quick: 10 * MIN, tests: 15 * MIN, build: 20 * MIN, browser: 25 * MIN, perf: 25 * MIN };
const TOOLS = ["serve-static.mjs", "visibility-check.mjs"];

export function defaultGateConfig(over: Partial<GateConfig> & Pick<GateConfig, "workDir">): GateConfig {
  return {
    siteOrigin: "https://openai.com.tr",
    testPort: 4480,
    perfPort: 4481,
    browserSuites: true,
    perf: true,
    timeouts: DEFAULT_GATE_TIMEOUTS,
    totalTimeoutMs: 150 * MIN,
    diffLimits: DEFAULT_DIFF_LIMITS,
    compare: DEFAULT_COMPARE,
    browserEnv: {},
    toolsDir: path.dirname(new URL(import.meta.url).pathname),
    visibilitySampleMax: 300,
    ...over,
  };
}

export interface BaselineResult {
  ok: boolean;
  commit: string;
  checkout: string;
  steps: GateStepRecord[];
  failedStep: string | null;
  scan: SiteScan | null;
  /** Raw outputs of the checkers (for findings). */
  outputs: { contentCheckJson: string | null; checkHtml: string | null; linkReport: string | null };
  /** sha256 of every page's HTML and of the export's CSS (for the browser check's sample). */
  hashes?: { pages: Record<string, string>; css: string };
}

export interface GateOutcome {
  status: "passed" | "failed" | "error";
  failedStep: string | null;
  steps: GateStepRecord[];
  diff: DiffPolicyResult | null;
  comparison: Comparison | null;
  logDir: string;
  checkout: string | null;
  /** Short reason for the report and a repair round. */
  reason: string | null;
  /** True when the failure is in the code (lint, types, tests, build, checks), so a repair round makes sense. */
  repairable: boolean;
  /** Steps that failed on the gate's timer and passed on the retry. */
  flaky?: string[];
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const tail = (s: string, n = 3000) => {
  const t = s.replace(ANSI, "");
  return redact(t.length > n ? t.slice(-n) : t);
};

/** The quick and heavy steps, in order (web/ of the checkout is the working directory). */
export function gateSteps(cfg: GateConfig): GateStepSpec[] {
  const t = cfg.timeouts;
  const port = String(cfg.testPort);
  const browser = { ...cfg.browserEnv, TEST_PORT: port, NEXT_PUBLIC_SITE_URL: cfg.siteOrigin };
  const steps: GateStepSpec[] = [
    { name: "lint", argv: ["npm", "run", "lint"], timeoutMs: t.quick },
    { name: "typecheck", argv: ["sh", "-c", "npx next typegen && npx tsc --noEmit"], timeoutMs: t.quick },
    { name: "unit tests", argv: ["npx", "vitest", "run"], timeoutMs: t.tests },
    { name: "content gate tests", argv: ["npx", "vitest", "run", "-c", "vitest.gate.config.ts"], timeoutMs: t.tests },
    { name: "content:check", argv: ["npm", "run", "content:check"], timeoutMs: t.quick },
    { name: "build", argv: ["npm", "run", "build"], timeoutMs: t.build, env: { NEXT_PUBLIC_SITE_URL: cfg.siteOrigin }, parity: true, producesBuild: true },
    { name: "check:html", argv: ["npm", "run", "check:html"], timeoutMs: t.quick, needsBuild: true },
  ];
  if (cfg.browserSuites) {
    steps.push(
      { name: "test:smoke", argv: ["npm", "run", "test:smoke"], timeoutMs: t.browser, env: browser, needsBuild: true },
      { name: "test:edge", argv: ["npm", "run", "test:edge"], timeoutMs: t.browser, env: browser },
      { name: "test:seo", argv: ["npm", "run", "test:seo"], timeoutMs: t.browser, env: browser },
    );
  }
  if (cfg.perf) {
    const url = `http://127.0.0.1:${cfg.perfPort}`;
    // The agent's own static server (gzip, nginx path rules; copied into the step's checkout)
    // inside the same sandbox, then the judge's Lighthouse script from the base against it.
    const script = `node ../.gate-tools/serve-static.mjs out ${cfg.perfPort} & S=$!; sleep 1; node tests/scripts/perf.mjs ${url}; C=$?; kill $S 2>/dev/null; exit $C`;
    steps.push({ name: "test:perf", argv: ["sh", "-c", script], timeoutMs: t.perf, env: { ...cfg.browserEnv, PERF_RUNS: "1" }, needsBuild: true });
  }
  return steps.map((s) => ({ blocking: true, ...s }));
}

/** git's blob id of a file's bytes (what `git ls-tree` lists). */
const blobId = (buf: Buffer) => createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** Directories of a checkout that are build output or caches, never judged or copied. */
const SCRATCH = /^web\/(?:node_modules|out|\.next|build|test-results|playwright-report|blob-report)(?:\/|$)|^\.gate-tools(?:\/|$)/;

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rel ? path.join(root, rel) : root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (SCRATCH.test(r)) continue;
      if (e.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk("");
  return out.sort();
}

/** Paths covered by `paths` collapsed to whole directories where every file under them is in the set. */
function collapse(paths: readonly string[], all: readonly string[]): string[] {
  const set = new Set(paths);
  const dirAll = new Map<string, boolean>();
  for (const f of all) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      dirAll.set(d, (dirAll.get(d) ?? true) && set.has(f));
    }
  }
  const out: string[] = [];
  const covered = (p: string) => {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) if (dirAll.get(parts.slice(0, i).join("/"))) return parts.slice(0, i).join("/");
    return null;
  };
  for (const p of paths) out.push(covered(p) ?? p);
  return [...new Set(out)].sort();
}

/** Page types for the browser check's sample (first path of each type and language). */
function pageType(p: string): string {
  const lang = p.startsWith("/tr/") ? "tr" : "en";
  const q = lang === "tr" ? p.slice(3) : p;
  if (q === "/") return `${lang}:home`;
  if (/\/page\/\d+\/$/.test(q)) return `${lang}:pagination:${q.split("/")[1]}`;
  const top = q.split("/")[1] ?? "";
  const depth = q.split("/").filter(Boolean).length;
  return `${lang}:${top}:${depth}`;
}

export class CodeGate {
  constructor(
    private readonly deps: {
      /** Git in the audit workspace (has the base and head commits). */
      git: GitRunner;
      runner: CommandRunner;
      config: GateConfig;
      log?: (line: string) => void;
      now?: () => number;
    },
  ) {}

  private get cfg() {
    return this.deps.config;
  }

  /**
   * Files the auditor may not write for a change on `base` beyond the static deny list: the
   * judges' import closure of the base (judges.ts), for the tool guard and the tree check.
   */
  async protectedPaths(base: string): Promise<string[]> {
    return (await judgeClosureAt(this.deps.git, base, this.cfg.workDir)).added;
  }

  /** Predicate over repo paths: protected for a change on `base` (static list, judge paths, judges' imports). */
  private async protectedFor(base: string): Promise<(p: string) => boolean> {
    const judged = closureMatcher((await judgeClosureAt(this.deps.git, base, this.cfg.workDir)).files);
    return (p) => isAuditorProtected(p) || isJudgePath(p) || judged(p);
  }

  /** Extracts `commit` into a fresh directory; protected paths come from `judgesFrom`. */
  async checkout(commit: string, judgesFrom: string, label: string): Promise<string> {
    const dir = path.join(this.cfg.workDir, `${label}-${commit.slice(0, 12)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    fs.mkdirSync(dir, { recursive: true });
    const tar = `${dir}.tar`;
    try {
      await this.deps.git.run(["archive", "--format=tar", "-o", tar, commit]);
      await execFileP("tar", ["-xf", tar, "-C", dir]);
      if (commit !== judgesFrom) {
        const list = async (c: string) => (await this.deps.git.run(["ls-tree", "-r", "-z", "--name-only", c])).stdout.split("\0").filter(Boolean);
        const isProtected = await this.protectedFor(judgesFrom);
        const protectedIn = (paths: string[]) => paths.filter(isProtected);
        for (const p of protectedIn(await list(commit))) fs.rmSync(path.join(dir, p), { force: true, recursive: true });
        const fromBase = protectedIn(await list(judgesFrom));
        if (fromBase.length > 0) {
          const jt = `${dir}.judges.tar`;
          // Argument list in chunks (a long tree must not hit the command-line limit).
          for (let i = 0; i < fromBase.length; i += 500) {
            await this.deps.git.run(["archive", "--format=tar", "-o", jt, judgesFrom, "--", ...fromBase.slice(i, i + 500)]);
            await execFileP("tar", ["-xf", jt, "-C", dir]);
          }
          fs.rmSync(jt, { force: true });
        }
      }
    } finally {
      fs.rmSync(tar, { force: true });
    }
    return dir;
  }

  /** The hash manifest of the protected paths of `base`: path -> git blob id. */
  async judgeManifest(base: string): Promise<Map<string, string>> {
    const isProtected = await this.protectedFor(base);
    const out = new Map<string, string>();
    const raw = (await this.deps.git.run(["ls-tree", "-r", "-z", base])).stdout.split("\0").filter(Boolean);
    for (const line of raw) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
      if (!m || m[2] !== "blob") continue;
      if (isProtected(m[4]!) && !SCRATCH.test(m[4]!)) out.set(m[4]!, m[3]!);
    }
    return out;
  }

  /**
   * Problems of a checkout against the manifest: a protected file changed or missing, or a
   * file in a protected place that the base does not have (a planted judge).
   */
  async verifyJudges(dir: string, manifest: Map<string, string>, base: string): Promise<string[]> {
    const problems: string[] = [];
    for (const [rel, id] of manifest) {
      let buf: Buffer;
      try {
        buf = fs.readFileSync(path.join(dir, rel));
      } catch {
        problems.push(`${rel}: missing`);
        continue;
      }
      if (blobId(buf) !== id) problems.push(`${rel}: differs from the base`);
    }
    const isProtected = await this.protectedFor(base);
    for (const rel of listFiles(dir)) if (!manifest.has(rel) && isProtected(rel)) problems.push(`${rel}: not in the base`);
    return problems.slice(0, 20);
  }

  /** A fresh copy of the pristine checkout for one step (sources only; plus the build's out/ when needed). */
  private freshCopy(pristine: string, label: string, buildOut: string | null): string {
    const dir = path.join(this.cfg.workDir, `step-${label.replace(/[^a-z0-9]+/gi, "-")}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    fs.cpSync(pristine, dir, {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      filter: (src) => !SCRATCH.test(path.relative(pristine, src).split(path.sep).join("/")),
    });
    fs.mkdirSync(path.join(dir, ".gate-tools"), { recursive: true });
    for (const t of TOOLS) {
      const src = path.join(this.cfg.toolsDir, t);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, ".gate-tools", t));
    }
    if (buildOut && fs.existsSync(buildOut)) fs.cpSync(buildOut, path.join(dir, "web", "out"), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    return dir;
  }

  /** Judges and dependencies of the pristine checkout made read-only (chmod; bwrap also mounts them read-only). */
  private async lockPristine(root: string): Promise<void> {
    // The judges themselves are NOT chmod'ed: copies inherit the mode, and tests that copy their
    // fixtures and then edit the copy would fail. They are protected by the read-only binds
    // (bwrap) and the hash manifest checked before every step (both isolation modes).
    const nm = path.join(root, "web", "node_modules");
    if (fs.existsSync(nm)) {
      for (const c of [".vite", ".cache"]) fs.mkdirSync(path.join(nm, c), { recursive: true });
      // Files only: directories stay writable so the checkout can be deleted (bwrap mounts the whole tree read-only).
      await execFileP("find", [nm, "-type", "f", "-exec", "chmod", "a-w", "{}", "+"]).catch(() => undefined);
    }
  }

  private async step(root: string, spec: GateStepSpec, logDir: string, index: number, extra: { readOnly?: string[]; nodeModules?: string } = {}): Promise<GateStepRecord & { out: string; timedOut: boolean }> {
    this.deps.log?.(`[audit-gate] ${spec.name}`);
    const r = await this.deps.runner.exec({ root, argv: spec.argv, network: spec.network, timeoutMs: spec.timeoutMs, env: spec.env, parity: spec.parity, ...extra });
    const logPath = path.join(logDir, `${String(index).padStart(2, "0")}-${spec.name.replace(/[^a-z0-9]+/gi, "-")}.log`);
    fs.writeFileSync(logPath, redact(r.out));
    const status: GateStepRecord["status"] = r.timedOut ? "timeout" : r.code === 0 ? "passed" : "failed";
    return { name: spec.name, status, durationMs: r.durationMs, exitCode: r.code, logPath, tail: tail(r.out), out: r.out, timedOut: r.timedOut };
  }

  /** npm ci from the (base) lockfile, or a copy of an installed tree with the same lockfile. */
  private async install(root: string, logDir: string, index: number, reuseFrom: string | null): Promise<GateStepRecord> {
    const lock = (dir: string) => {
      try {
        return fs.readFileSync(path.join(dir, "web", "package-lock.json"));
      } catch {
        return null;
      }
    };
    const mine = lock(root);
    if (reuseFrom && mine && fs.existsSync(path.join(reuseFrom, "web", "node_modules"))) {
      const theirs = lock(reuseFrom);
      if (theirs && Buffer.compare(mine, theirs) === 0) {
        const t0 = Date.now();
        fs.cpSync(path.join(reuseFrom, "web", "node_modules"), path.join(root, "web", "node_modules"), { recursive: true, verbatimSymlinks: true });
        await execFileP("chmod", ["-R", "u+w", path.join(root, "web", "node_modules")]).catch(() => undefined);
        return { name: "install", status: "passed", durationMs: Date.now() - t0, exitCode: 0, logPath: null, tail: "node_modules copied from the baseline checkout (identical lockfile)" };
      }
    }
    const ci = await this.step(root, { name: "install (npm ci)", argv: ["npm", "ci", "--ignore-scripts", "--include=dev", "--no-audit", "--no-fund", "--loglevel=error"], network: true, timeoutMs: this.cfg.timeouts.install }, logDir, index);
    if (ci.status !== "passed") return { ...strip(ci), name: "install" };
    const rb = await this.step(root, { name: "install (npm rebuild)", argv: ["npm", "rebuild", "--no-audit", "--no-fund", "--loglevel=error"], timeoutMs: this.cfg.timeouts.install }, logDir, index);
    return { ...strip(rb), name: "install", durationMs: ci.durationMs + rb.durationMs };
  }

  /** The export's page and CSS hashes (for the browser check's sample). */
  private exportHashes(outDir: string): { pages: Record<string, string>; css: string } {
    const pages: Record<string, string> = {};
    const css: string[] = [];
    const walk = (rel: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(outDir, rel), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else if (e.name.endsWith(".css")) css.push(sha256(fs.readFileSync(path.join(outDir, r))));
        else if (e.name.endsWith(".html") && !r.startsWith("_next/")) pages[r === "index.html" ? "/" : r.endsWith("/index.html") ? `/${r.slice(0, -"index.html".length)}` : `/${r}`] = sha256(fs.readFileSync(path.join(outDir, r)));
      }
    };
    walk("");
    return { pages, css: sha256(css.sort().join("\n")) };
  }

  private nginxConf(root: string): string | null {
    try {
      return fs.readFileSync(path.join(root, "deploy", "nginx", "default.conf.template"), "utf8");
    } catch {
      return null;
    }
  }

  /** Builds the base commit and collects the checker outputs (the audit's evidence). */
  async baseline(base: string, opts: { reuseInstallFrom?: string | null } = {}): Promise<BaselineResult> {
    const logDir = path.join(this.cfg.workDir, `logs-baseline-${base.slice(0, 12)}`);
    fs.mkdirSync(logDir, { recursive: true });
    const root = await this.checkout(base, base, "base");
    const steps: GateStepRecord[] = [];
    const outputs: BaselineResult["outputs"] = { contentCheckJson: null, checkHtml: null, linkReport: null };
    const install = await this.install(root, logDir, 0, opts.reuseInstallFrom ?? null);
    steps.push(install);
    if (install.status !== "passed") return { ok: false, commit: base, checkout: root, steps, failedStep: "install", scan: null, outputs };
    const t = this.cfg.timeouts;
    const cc = await this.step(root, { name: "content:check --json", argv: ["npx", "tsx", "src/lib/content/check-cli.ts", "--json"], timeoutMs: t.quick }, logDir, 1);
    steps.push(strip(cc));
    outputs.contentCheckJson = cc.out;
    const build = await this.step(root, { name: "build", argv: ["npm", "run", "build"], timeoutMs: t.build, env: { NEXT_PUBLIC_SITE_URL: this.cfg.siteOrigin }, parity: true }, logDir, 2);
    steps.push(strip(build));
    if (build.status !== "passed") return { ok: false, commit: base, checkout: root, steps, failedStep: "build", scan: null, outputs };
    const html = await this.step(root, { name: "check:html", argv: ["npm", "run", "check:html"], timeoutMs: t.quick }, logDir, 3);
    steps.push(strip(html));
    outputs.checkHtml = html.out;
    const links = await this.step(root, { name: "content:links", argv: ["npm", "run", "content:links"], timeoutMs: t.quick }, logDir, 4);
    steps.push(strip(links));
    outputs.linkReport = links.out;
    const out = path.join(root, "web", "out");
    const scan = scanExport(out, this.cfg.siteOrigin, { nginxConf: this.nginxConf(root) });
    return { ok: true, commit: base, checkout: root, steps, failedStep: null, scan, outputs, hashes: this.exportHashes(out) };
  }

  private flakyHistory(): string[] {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.cfg.workDir, "flaky-history.json"), "utf8")) as { lastFlaky?: unknown };
      return Array.isArray(v.lastFlaky) ? v.lastFlaky.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  private saveFlaky(flaky: string[]): void {
    try {
      fs.writeFileSync(path.join(this.cfg.workDir, "flaky-history.json"), JSON.stringify({ lastFlaky: flaky, at: new Date().toISOString() }));
    } catch {
      // the history is best effort; the step records carry the flakiness too
    }
  }

  /** The browser check's sample: every page type in both languages, plus every page whose HTML (or, when the CSS changed, any page) differs from base. */
  visibilitySample(after: SiteScan, afterHashes: { pages: Record<string, string>; css: string }, baseHashes: BaselineResult["hashes"]): string[] {
    const err = new Set(after.errorDocuments ?? []);
    const paths = [...after.pages.keys()].filter((p) => !err.has(p) && p.endsWith("/")).sort();
    const byType = new Map<string, string>();
    for (const p of paths) if (!byType.has(pageType(p))) byType.set(pageType(p), p);
    const cssChanged = !baseHashes || baseHashes.css !== afterHashes.css;
    const changed = paths.filter((p) => cssChanged || !baseHashes || baseHashes.pages[p] !== afterHashes.pages[p]);
    return [...new Set([...byType.values(), ...changed])].slice(0, this.cfg.visibilitySampleMax);
  }

  /** The full gate for head (one commit on base). `baseline` is the base build (same base). */
  async evaluate(base: string, head: string, baseline: BaselineResult): Promise<GateOutcome> {
    const logDir = path.join(this.cfg.workDir, `logs-gate-${head.slice(0, 12)}`);
    fs.mkdirSync(logDir, { recursive: true });
    const started = Date.now();
    const steps: GateStepRecord[] = [];
    const flaky: string[] = [];
    const fail = (failedStep: string, reason: string, repairable: boolean, extra: Partial<GateOutcome> = {}): GateOutcome => ({
      status: "failed",
      failedStep,
      steps,
      diff: null,
      comparison: null,
      logDir,
      checkout: null,
      reason,
      repairable,
      flaky,
      ...extra,
    });
    if (baseline.commit !== base || !baseline.ok || !baseline.scan) return { ...fail("baseline", "karşılaştırma için taban derlemesi yok", false), status: "error" };

    let diff: DiffPolicyResult;
    try {
      diff = await evaluateDiff(this.deps.git, base, head, this.cfg.diffLimits);
    } catch (e) {
      return { ...fail("diff policy", `fark okunamadı: ${e instanceof Error ? e.message : String(e)}`, false), status: "error" };
    }
    steps.push({ name: "diff policy", status: diff.ok ? "passed" : "failed", durationMs: 0, exitCode: null, logPath: null, tail: diff.problems.join("\n").slice(0, 3000) });
    fs.writeFileSync(path.join(logDir, "00-diff-policy.json"), JSON.stringify({ problems: diff.problems, summary: diff.summary, entries: diff.entries }, null, 2));
    if (!diff.ok) return fail("diff policy", diff.problems.slice(0, 5).join("; "), false, { diff });

    const root = await this.checkout(head, base, "head");
    const install = await this.install(root, logDir, 1, baseline.checkout);
    steps.push(install);
    if (install.status !== "passed") return fail("install", install.tail.slice(-500), false, { diff, checkout: root });

    // The pristine checkout: judges verified against the base's manifest and made read-only.
    const manifest = await this.judgeManifest(base);
    await this.lockPristine(root);
    const allFiles = listFiles(root);
    const readOnly = collapse([...manifest.keys()].filter((p) => p.startsWith("web/")), allFiles.filter((p) => p.startsWith("web/")));
    const nodeModules = path.join(root, "web", "node_modules");
    const judgesIntact = async (where: string, stepName: string): Promise<GateOutcome | null> => {
      const problems = await this.verifyJudges(where, manifest, base);
      if (problems.length === 0) return null;
      steps.push({ name: `judges (${stepName})`, status: "failed", durationMs: 0, exitCode: null, logPath: null, tail: problems.join("\n") });
      return fail(stepName, `koruma altındaki dosyalar tabandan farklı: ${problems.slice(0, 5).join("; ")}`, false, { diff, checkout: root });
    };

    let buildDir: string | null = null;
    const runIsolated = async (spec: GateStepSpec, index: number) => {
      const dir = this.freshCopy(root, spec.name, spec.needsBuild && buildDir ? path.join(buildDir, "web", "out") : null);
      const broken = await judgesIntact(dir, spec.name);
      if (broken) return { dir, broken, r: null };
      const r = await this.step(dir, spec, logDir, index, { readOnly, nodeModules });
      return { dir, broken: null, r };
    };

    let i = 2;
    for (const spec of gateSteps(this.cfg)) {
      if (Date.now() - started > this.cfg.totalTimeoutMs) {
        steps.push({ name: spec.name, status: "timeout", durationMs: 0, exitCode: null, logPath: null, tail: "kapının süre bütçesi doldu" });
        return fail(spec.name, "kapının toplam süre bütçesi doldu", false, { diff, checkout: root });
      }
      const pristineBroken = await judgesIntact(root, spec.name);
      if (pristineBroken) return pristineBroken;
      let run = await runIsolated(spec, i++);
      if (run.broken) return run.broken;
      let r = run.r!;
      // Only the gate's own timer earns a retry (a loaded machine), never text in the output.
      if (r.timedOut) {
        this.deps.log?.(`[audit-gate] ${spec.name}: killed by the gate's timer; running it once more in a fresh copy`);
        steps.push({ ...strip(r), name: `${spec.name} (timed out, retried)` });
        fs.rmSync(run.dir, { recursive: true, force: true });
        run = await runIsolated(spec, i++);
        if (run.broken) return run.broken;
        r = run.r!;
        if (r.status === "passed") flaky.push(spec.name);
      }
      steps.push(strip(r.status === "passed" && flaky.includes(spec.name) ? { ...r, name: `${spec.name} (flaky: timed out, passed on retry)` } : r));
      if (spec.producesBuild && r.status === "passed") buildDir = run.dir;
      else fs.rmSync(run.dir, { recursive: true, force: true });
      if (r.status !== "passed") {
        this.saveFlaky(flaky);
        return fail(spec.name, `${spec.name} ${r.status}: ${lastLines(r.out)}`, r.status === "failed", { diff, checkout: root });
      }
    }
    const previous = this.flakyHistory();
    this.saveFlaky(flaky);
    const twice = flaky.filter((s) => previous.includes(s));
    if (twice.length) {
      steps.push({ name: "flaky steps", status: "failed", durationMs: 0, exitCode: null, logPath: null, tail: `iki kapıda üst üste kararsız: ${twice.join(", ")}` });
      return fail(twice[0]!, `iki kapıda üst üste kararsız adım (zaman aşımı, yeniden denemede geçti): ${twice.join(", ")}`, false, { diff, checkout: root });
    }

    if (!buildDir) return { ...fail("build", "derleme çıktısı yok", false, { diff, checkout: root }), status: "error" };
    const outDir = path.join(buildDir, "web", "out");
    const after = scanExport(outDir, this.cfg.siteOrigin, { nginxConf: this.nginxConf(root) });
    const comparison = compareScans(baseline.scan, after, this.cfg.compare);
    fs.writeFileSync(path.join(logDir, "99-comparison.json"), JSON.stringify(comparison, null, 2));
    steps.push({
      name: "before/after comparison",
      status: comparison.blocking.length === 0 ? "passed" : "failed",
      durationMs: 0,
      exitCode: null,
      logPath: path.join(logDir, "99-comparison.json"),
      tail: comparison.blocking.map((b) => `${b.rule} ${b.page ?? ""}: ${b.detail}`).join("\n").slice(0, 3000),
    });
    if (comparison.blocking.length > 0) {
      return fail("before/after comparison", comparison.blocking.slice(0, 5).map((b) => `${b.rule} ${b.page ?? ""}`).join("; "), true, { diff, comparison, checkout: root });
    }

    // The statements in a real browser, on a sample of the new build.
    if (this.cfg.browserSuites) {
      const sample = this.visibilitySample(after, this.exportHashes(outDir), baseline.hashes);
      const spec: GateStepSpec = { name: "statement visibility", argv: ["node", "../.gate-tools/visibility-check.mjs", "out", String(this.cfg.perfPort + 1), "../.gate-tools/sample.json"], timeoutMs: this.cfg.timeouts.browser, env: { ...this.cfg.browserEnv }, needsBuild: true };
      const dir = this.freshCopy(root, spec.name, outDir);
      fs.writeFileSync(path.join(dir, ".gate-tools", "sample.json"), JSON.stringify(sample));
      const broken = await judgesIntact(dir, spec.name);
      if (broken) return broken;
      const r = await this.step(dir, spec, logDir, i, { readOnly, nodeModules });
      fs.rmSync(dir, { recursive: true, force: true });
      steps.push({ ...strip(r), tail: `${sample.length} sayfa\n${r.tail}`.slice(0, 3000) });
      if (r.status !== "passed") return fail(spec.name, `${spec.name} ${r.status}: ${lastLines(r.out)}`, r.status === "failed", { diff, comparison, checkout: root });
    }
    return { status: "passed", failedStep: null, steps, diff, comparison, logDir, checkout: buildDir, reason: null, repairable: false, flaky };
  }
}

const strip = (r: GateStepRecord & { out?: string; timedOut?: boolean }): GateStepRecord => ({ name: r.name, status: r.status, durationMs: r.durationMs, exitCode: r.exitCode, logPath: r.logPath, tail: r.tail });
const lastLines = (s: string) =>
  redact(s.replace(ANSI, ""))
    .split("\n")
    .filter((l) => l.trim())
    .slice(-6)
    .join(" | ")
    .slice(0, 600);
