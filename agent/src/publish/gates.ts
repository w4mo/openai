/**
 * Gate runner (npm scripts in web/) and health checker (HTTP).
 *
 * Gates run code that came from the repository, including model-written files (MDX is
 * compiled by the build; the auditor edits web/ code), inside the agent container. So
 * they never run in the orchestrator's environment:
 *
 *  - always: a child process with a scrubbed environment: no ANTHROPIC_API_KEY, no
 *    DATABASE_URL, no deploy-key path, no inherited variables at all; HOME is a fresh
 *    empty directory; only PATH, CI flags and the npm cache location are passed;
 *  - "bwrap" isolation (Linux; required in production): the same command inside
 *    bubblewrap with new PID/IPC/UTS and NETWORK namespaces and a fresh /proc (the
 *    orchestrator process and its /proc/<pid>/environ are not visible; no network at
 *    all, only loopback), the root filesystem read-only, the agent's HOME (deploy key,
 *    known_hosts) and /run/secrets hidden under empty tmpfs, a private /tmp, and only
 *    web/ and a fresh per-command npm cache writable (deleted afterwards; the persistent
 *    NPM_CONFIG_CACHE is read-only to gates, so a gate cannot poison it). When bwrap's
 *    first process exits, the kernel kills everything left in its PID namespace, so a
 *    gate cannot leave a detached process behind.
 *
 * Only `npm ci` keeps network access (it needs the registry), and it runs with
 * --ignore-scripts; the dependencies' install scripts then run in `npm rebuild` without
 * network.
 *
 * What remains exposed even under bwrap (see deploy/agent/README.md): same kernel and
 * same uid as the orchestrator; the registry download in `npm ci` (packages named by a
 * lockfile the auditor may change); read access to the rest of the image and the clone
 * (no secrets there); CPU/memory of the container. A separate build container or microVM
 * is the next step.
 *
 * Before the gates, web/ dependencies are reinstalled (same isolation) when
 * web/package-lock.json changed since the last install (hash marker in node_modules).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactUrls } from "./git.js";
import type { GateResult, GateRunner, GateSpec, HealthChecker, HealthResult, HealthSpec } from "./types.js";

export type GateIsolation = "bwrap" | "env";

export const DEPS_MARKER = ".agent-lock-sha";

export interface NpmGateRunnerOptions {
  /** "auto": bwrap on Linux (fail closed if it does not work when required), env elsewhere. */
  isolation?: "auto" | GateIsolation;
  /** In production a missing bwrap fails the gate instead of falling back to env. */
  requireBwrap?: boolean;
  timeoutMs?: number;
  /** npm cache directory (not a secret); defaults to NPM_CONFIG_CACHE or ~/.npm. */
  npmCache?: string;
  /** Directories hidden from gate processes (the agent HOME holds the deploy key). */
  hide?: readonly string[];
  bwrapPath?: string;
  log?: (line: string) => void;
}

/** The complete environment a gate process gets. Nothing is inherited. */
export function gateEnv(home: string, npmCache: string, tmp: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NPM_CONFIG_CACHE: npmCache,
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
  };
}

/**
 * bubblewrap arguments for one gate command (exported for tests). `network: false` (every
 * gate except `npm ci`) adds --unshare-net: the command gets a network namespace with only
 * loopback, so no egress (registry, API, database, metadata endpoint) at all.
 */
export function bwrapArgs(opts: { repoDir: string; npmCache: string; hide: readonly string[]; env: Record<string, string>; argv: readonly string[]; network?: boolean }): string[] {
  const web = path.join(opts.repoDir, "web");
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    ...(opts.network ? [] : ["--unshare-net"]),
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ];
  for (const h of opts.hide) if (fs.existsSync(h)) args.push("--tmpfs", h);
  args.push("--bind", web, web);
  fs.mkdirSync(opts.npmCache, { recursive: true });
  args.push("--bind", opts.npmCache, opts.npmCache);
  args.push("--dir", opts.env.HOME!, "--chdir", web, "--clearenv");
  for (const [k, v] of Object.entries(opts.env)) args.push("--setenv", k, v);
  args.push("--", ...opts.argv);
  return args;
}

function run(cmd: string, args: readonly string[], opts: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, [...args], { cwd: opts.cwd, env: opts.env, timeout: opts.timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: `${stdout}\n${stderr}${error && !stdout && !stderr ? String(error.message) : ""}` }),
    );
  });
}

export class NpmGateRunner implements GateRunner {
  private readonly timeoutMs: number;
  private readonly npmCache: string;
  private readonly hide: readonly string[];
  private readonly bwrap: string;
  private readonly log: (line: string) => void;
  private resolved: GateIsolation | "unavailable" | null = null;

  constructor(
    private readonly repoDir: string,
    private readonly opts: NpmGateRunnerOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 20 * 60_000;
    this.npmCache = opts.npmCache ?? process.env.NPM_CONFIG_CACHE ?? path.join(os.homedir(), ".npm");
    this.hide = opts.hide ?? [os.homedir(), "/run/secrets"];
    this.bwrap = opts.bwrapPath ?? "bwrap";
    this.log = opts.log ?? ((l) => console.error(l));
  }

  /** Which isolation will be used; probes bwrap once. */
  async isolation(): Promise<GateIsolation | "unavailable"> {
    if (this.resolved) return this.resolved;
    const want = this.opts.isolation ?? "auto";
    if (want === "env" || (want === "auto" && process.platform !== "linux" && !this.opts.requireBwrap)) return (this.resolved = "env");
    const probe = await run(this.bwrap, ["--die-with-parent", "--unshare-pid", "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "--", "true"], {
      cwd: "/",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 30_000,
    });
    if (probe.ok) return (this.resolved = "bwrap");
    if (want === "bwrap" || this.opts.requireBwrap) {
      this.log(`[gates] bubblewrap is required but does not work here: ${probe.out.trim().slice(0, 300)}`);
      return (this.resolved = "unavailable");
    }
    this.log("[gates] bubblewrap unavailable; gates run with a scrubbed environment only");
    return (this.resolved = "env");
  }

  /**
   * Runs one command. The npm cache is a fresh directory per command, deleted afterwards
   * (never the persistent NPM_CONFIG_CACHE), so a hostile gate cannot poison what the next
   * gate or install reads. Only `npm ci` (network: true) keeps network access, because it
   * genuinely needs the registry; every other gate runs without any network.
   */
  private async exec(argv: readonly string[], opts: { network: boolean } = { network: false }): Promise<{ ok: boolean; out: string }> {
    const iso = await this.isolation();
    if (iso === "unavailable") return { ok: false, out: "gate isolation (bubblewrap) is required but unavailable; refusing to run repository code" };
    const web = path.join(this.repoDir, "web");
    const cacheParent = path.dirname(this.npmCache);
    fs.mkdirSync(cacheParent, { recursive: true });
    const cache = fs.mkdtempSync(path.join(cacheParent, "npm-cache-run-"));
    try {
      if (iso === "bwrap") {
        const env = gateEnv("/tmp/home", cache, "/tmp");
        return await run(this.bwrap, bwrapArgs({ repoDir: this.repoDir, npmCache: cache, hide: this.hide, env, argv, network: opts.network }), {
          cwd: web,
          env: { PATH: env.PATH! },
          timeoutMs: this.timeoutMs,
        });
      }
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-gate-home-"));
      try {
        return await run(argv[0]!, argv.slice(1), { cwd: web, env: gateEnv(home, cache, os.tmpdir()), timeoutMs: this.timeoutMs });
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  }

  /** npm ci in web/ when package-lock.json changed since the last successful install. */
  async ensureDeps(): Promise<GateResult> {
    const lock = path.join(this.repoDir, "web", "package-lock.json");
    if (!fs.existsSync(lock)) return { ok: true, output: "" };
    const want = createHash("sha256").update(fs.readFileSync(lock)).digest("hex");
    const markerPath = path.join(this.repoDir, "web", "node_modules", DEPS_MARKER);
    const have = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, "utf8").trim() : "";
    if (want === have) return { ok: true, output: "" };
    this.log("[gates] web/package-lock.json changed: reinstalling web/ dependencies (npm ci)");
    // Download with network but without running any package script; then run the
    // dependencies' install scripts with no network at all.
    const r = await this.exec(["npm", "ci", "--ignore-scripts", "--include=dev", "--no-audit", "--no-fund", "--loglevel=error"], { network: true });
    if (!r.ok) return { ok: false, failedGate: "npm ci", output: redactUrls(r.out).slice(-2000) };
    const rb = await this.exec(["npm", "rebuild", "--no-audit", "--no-fund", "--loglevel=error"], { network: false });
    if (!rb.ok) return { ok: false, failedGate: "npm rebuild", output: redactUrls(rb.out).slice(-2000) };
    fs.mkdirSync(path.dirname(markerPath), { recursive: true }); // npm ci of a lockfile without dependencies creates none
    fs.writeFileSync(markerPath, want);
    return { ok: true, output: "" };
  }

  /**
   * Runs one npm command in web/ with the same isolation as a gate (no network) and returns
   * its complete output (the content pipeline parses `content:check --json`). Not a gate:
   * a non-zero exit is reported in `ok`, never thrown.
   */
  async capture(npmArgs: readonly string[]): Promise<{ ok: boolean; out: string }> {
    const deps = await this.ensureDeps();
    if (!deps.ok) return { ok: false, out: `${deps.failedGate}: ${deps.output}` };
    const r = await this.exec(["npm", ...npmArgs]);
    return { ok: r.ok, out: redactUrls(r.out) };
  }

  async run(gates: readonly GateSpec[]): Promise<GateResult> {
    const deps = await this.ensureDeps();
    if (!deps.ok) return deps;
    for (const gate of gates) {
      const r = await this.exec(["npm", ...gate.npmArgs]);
      if (!r.ok) return { ok: false, failedGate: gate.name, output: redactUrls(r.out).slice(-2000) };
    }
    return { ok: true, output: "" };
  }
}

/** The production gate runner for a config. */
export function gateRunnerFor(config: { repoDir: string; gateIsolation: "auto" | "bwrap" | "env"; mode: "production" | "development" }): NpmGateRunner {
  return new NpmGateRunner(config.repoDir, {
    isolation: config.gateIsolation,
    requireBwrap: config.mode === "production" && config.gateIsolation !== "env",
  });
}

export interface HttpHealthDeps {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Checks every target; retries the whole set up to `retries` more times. */
export class HttpHealthChecker implements HealthChecker {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(deps: HttpHealthDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async check(spec: HealthSpec): Promise<HealthResult> {
    if (spec.initialDelayMs > 0) await this.sleep(spec.initialDelayMs);
    let failures: string[] = [];
    for (let attempt = 0; attempt <= spec.retries; attempt++) {
      failures = [];
      for (const t of spec.targets) {
        try {
          const res = await this.fetchFn(t.url, { redirect: "follow", signal: AbortSignal.timeout(spec.timeoutMs) });
          const body = t.marker ? await res.text() : "";
          if (res.status !== t.expectedStatus) failures.push(`${t.url}: status ${res.status}, expected ${t.expectedStatus}`);
          else if (t.marker && !body.includes(t.marker)) failures.push(`${t.url}: marker not found`);
        } catch (e) {
          failures.push(`${t.url}: ${redactUrls(e instanceof Error ? e.message : String(e))}`);
        }
      }
      if (failures.length === 0) return { ok: true, failures: [] };
      if (attempt < spec.retries) await this.sleep(spec.retryDelayMs);
    }
    return { ok: false, failures };
  }
}
