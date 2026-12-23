/**
 * Runs one command of the code gate on a checkout, isolated like the publisher's gates
 * (publish/gates.ts) and with a hard timeout that kills the whole process tree:
 *
 *   - "bwrap" (Linux; required in production): new PID/IPC/UTS and network namespaces (no
 *     network at all except loopback, unless the step needs the registry: `npm ci` only; the
 *     site build has no network either, as in the production image build, which runs it with
 *     BuildKit `--network=none`), read-only root, the agent's HOME and /run/secrets (and any
 *     extra `hide` paths, e.g. the content clone and the audit workspace) under empty tmpfs.
 *     Environment parity with the production image (web/Dockerfile): the checkout is mounted
 *     at /app (web/ at /app/web, content/ read-only at /app/content; the agent's own /app is
 *     hidden under a tmpfs), so `process.cwd()` and absolute paths are the production ones.
 *     Only the checkout's web/ and a fresh per-command npm cache are writable; the judges
 *     (`readOnly`) and the installed dependencies (`nodeModules`: the pristine install as the
 *     lower layer of a throwaway overlay, so tool caches work and nothing persists) are not;
 *   - "env" (development only): the same fixed environment without namespaces (no /app
 *     mount, no read-only binds: the gate's chmod and hash manifest still apply).
 *
 * The environment is built from nothing (publish/gates.ts gateEnv): no ANTHROPIC_API_KEY, no
 * DATABASE_URL, no deploy key path. Only named extras are added (TEST_PORT, browser paths).
 * A `parity` step (the site build) gets the production image's variable NAMES instead
 * (NODE_ENV=production, HOME=/root, npm_config_*), not the gate's CI/TMPDIR/NPM_CONFIG_CACHE.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gateEnv, type GateIsolation } from "../publish/gates.js";
import { redactUrls } from "../publish/git.js";

export interface CommandRequest {
  /** Root of the checkout; the command runs in <root>/web. */
  root: string;
  argv: readonly string[];
  network?: boolean;
  timeoutMs: number;
  env?: Record<string, string>;
  /** Paths (relative to root) mounted read-only inside the sandbox: the judges. */
  readOnly?: readonly string[];
  /** Absolute path of an installed node_modules bound read-only at <root>/web/node_modules. */
  nodeModules?: string;
  /** Production-image environment names (the site build). */
  parity?: boolean;
}

export interface CommandResult {
  code: number | null;
  /** True only when the gate's own timer killed the step. */
  timedOut: boolean;
  out: string;
  durationMs: number;
}

export interface CommandRunner {
  exec(req: CommandRequest): Promise<CommandResult>;
  isolation(): Promise<GateIsolation | "unavailable">;
}

/** Variables a gate step may receive besides the fixed environment (no secrets by construction). */
export const GATE_EXTRA_ENV = ["TEST_PORT", "PLAYWRIGHT_BROWSERS_PATH", "CHROME_PATH", "PERF_RUNS", "NEXT_PUBLIC_SITE_URL"] as const;

/** Where the checkout is mounted in the bwrap sandbox (the production image's WORKDIR parent). */
export const PARITY_ROOT = "/app";

/** The production image build's environment names (web/Dockerfile deps + build stages, node image). */
export function parityEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: "/root",
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
  for (const k of ["NODE_VERSION", "YARN_VERSION"]) if (process.env[k]) env[k] = process.env[k]!;
  return { ...env, ...extra };
}

const MAX_OUT = 4 * 1024 * 1024;

function runTree(cmd: string, args: readonly string[], opts: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let out = "";
    let timedOut = false;
    const child = spawn(cmd, [...args], { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const add = (b: Buffer) => {
      if (out.length < MAX_OUT) out += b.toString("utf8");
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const killTree = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, opts.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, timedOut, out: `${out}\n${e.message}`, durationMs: Date.now() - started });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Nothing the step started may outlive it (a dev server, a browser).
      killTree();
      resolve({ code: timedOut ? null : code, timedOut, out, durationMs: Date.now() - started });
    });
  });
}

/** bubblewrap arguments for one gate command (exported for tests). */
export function gateBwrapArgs(opts: {
  root: string;
  npmCache: string;
  hide: readonly string[];
  env: Record<string, string>;
  argv: readonly string[];
  network?: boolean;
  readOnly?: readonly string[];
  nodeModules?: string;
  /** Mount the checkout at this path (production parity); default: its own path. */
  mountRoot?: string;
}): string[] {
  const mount = opts.mountRoot ?? opts.root;
  const web = path.join(mount, "web");
  const args = ["--die-with-parent", "--new-session", "--unshare-pid", "--unshare-ipc", "--unshare-uts", ...(opts.network ? [] : ["--unshare-net"]), "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
  for (const h of opts.hide) if (fs.existsSync(h)) args.push("--tmpfs", h);
  // The whole checkout read-only at the mount (it also hides the agent's own /app), web/ writable.
  if (mount !== opts.root) args.push("--ro-bind", opts.root, mount);
  args.push("--bind", path.join(opts.root, "web"), web);
  if (opts.nodeModules) {
    // The pristine install as the lower layer of a throwaway overlay: tools may write their
    // caches (vite's .vite-temp, vitest results, ...), nothing reaches the pristine tree or the
    // next step.
    args.push("--overlay-src", opts.nodeModules, "--tmp-overlay", path.join(web, "node_modules"));
  }
  for (const rel of opts.readOnly ?? []) {
    if (fs.existsSync(path.join(opts.root, rel))) args.push("--ro-bind", path.join(opts.root, rel), path.join(mount, rel));
  }
  fs.mkdirSync(opts.npmCache, { recursive: true });
  args.push("--bind", opts.npmCache, opts.npmCache);
  if (opts.env.HOME === "/root") args.push("--tmpfs", "/root");
  args.push("--dir", opts.env.HOME!, "--chdir", web, "--clearenv");
  for (const [k, v] of Object.entries(opts.env)) args.push("--setenv", k, v);
  args.push("--", ...opts.argv);
  return args;
}

export class SandboxRunner implements CommandRunner {
  private resolved: GateIsolation | "unavailable" | null = null;

  constructor(
    private readonly opts: {
      isolation: "auto" | GateIsolation;
      requireBwrap: boolean;
      /** Directories hidden from the command (agent HOME, /run/secrets, the clones). */
      hide?: readonly string[];
      npmCacheParent?: string;
      bwrapPath?: string;
      /** Mount the checkout at /app inside bwrap (production parity; default true). */
      parityMount?: boolean;
      log?: (line: string) => void;
    },
  ) {}

  async isolation(): Promise<GateIsolation | "unavailable"> {
    if (this.resolved) return this.resolved;
    const want = this.opts.isolation;
    if (want === "env" || (want === "auto" && process.platform !== "linux" && !this.opts.requireBwrap)) return (this.resolved = "env");
    const probe = await runTree(this.opts.bwrapPath ?? "bwrap", ["--die-with-parent", "--unshare-pid", "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "--", "true"], {
      cwd: "/",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 30_000,
    });
    if (probe.code === 0) return (this.resolved = "bwrap");
    if (want === "bwrap" || this.opts.requireBwrap) {
      this.opts.log?.(`[audit-gate] bubblewrap is required but does not work here: ${probe.out.trim().slice(0, 300)}`);
      return (this.resolved = "unavailable");
    }
    return (this.resolved = "env");
  }

  async exec(req: CommandRequest): Promise<CommandResult> {
    const iso = await this.isolation();
    if (iso === "unavailable") return { code: null, timedOut: false, out: "gate isolation (bubblewrap) is required but unavailable; refusing to run repository code", durationMs: 0 };
    const web = path.join(req.root, "web");
    const cacheParent = this.opts.npmCacheParent ?? os.tmpdir();
    fs.mkdirSync(cacheParent, { recursive: true });
    const cache = fs.mkdtempSync(path.join(cacheParent, "audit-npm-cache-"));
    const extra: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.env ?? {})) if ((GATE_EXTRA_ENV as readonly string[]).includes(k)) extra[k] = v;
    try {
      if (req.nodeModules) {
        // The step's copy has no dependencies of its own: an empty mount point (bwrap) or a
        // link to the pristine install (env).
        const nm = path.join(web, "node_modules");
        fs.rmSync(nm, { recursive: true, force: true });
        if (iso === "bwrap") fs.mkdirSync(nm, { recursive: true });
        else fs.symlinkSync(req.nodeModules, nm, "dir");
      }
      if (iso === "bwrap") {
        const parity = this.opts.parityMount !== false;
        const env = req.parity ? parityEnv(extra) : { ...gateEnv("/tmp/home", cache, "/tmp"), ...extra };
        const hide = [os.homedir(), "/run/secrets", ...(this.opts.hide ?? [])];
        const r = await runTree(
          this.opts.bwrapPath ?? "bwrap",
          gateBwrapArgs({ root: req.root, npmCache: cache, hide, env, argv: req.argv, network: req.network === true, readOnly: req.readOnly, nodeModules: req.nodeModules, mountRoot: parity ? PARITY_ROOT : undefined }),
          { cwd: web, env: { PATH: env.PATH! }, timeoutMs: req.timeoutMs },
        );
        return { ...r, out: redactUrls(r.out) };
      }
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "audit-gate-home-"));
      try {
        const env = req.parity ? { ...parityEnv(extra), HOME: home } : { ...gateEnv(home, cache, os.tmpdir()), ...extra };
        const r = await runTree(req.argv[0]!, req.argv.slice(1), { cwd: web, env, timeoutMs: req.timeoutMs });
        return { ...r, out: redactUrls(r.out) };
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  }
}
