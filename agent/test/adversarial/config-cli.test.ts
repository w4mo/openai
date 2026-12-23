/**
 * F. Configuration and start-up: every variable empty, whitespace or garbage; the mode
 * and publish-mode matrix; secrets in validation errors; and the CLI's status, health
 * and report commands against an unreachable or silent database (real subprocesses).
 */
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigError, envSchema, loadConfig } from "../../src/config/env.js";
import { FAKE_API_KEY, FAKE_DB_PASSWORD } from "./kit.js";

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = { AGENT_MODE: "development", ANTHROPIC_API_KEY: FAKE_API_KEY };
const PROD = { AGENT_MODE: "production", ANTHROPIC_API_KEY: FAKE_API_KEY, DATABASE_URL: `postgres://agent:${FAKE_DB_PASSWORD}@db:5432/x` };

function attempt(env: Record<string, string | undefined>): { ok: true; config: ReturnType<typeof loadConfig> } | { ok: false; message: string } {
  try {
    return { ok: true, config: loadConfig(env) };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { ok: false, message: e.message };
  }
}

const KEYS = Object.keys(envSchema.shape ?? (envSchema as unknown as { _def: { schema: { shape: Record<string, unknown> } } })._def.schema.shape);

describe("every variable: whitespace and garbage", () => {
  it("the schema exposes its variables for the sweep", () => {
    expect(KEYS.length).toBeGreaterThan(30);
  });

  it("FINDING (low): whitespace-only values are rejected or mean 'unset'; AGENT_REPO_DIR and AGENT_INSTANCE_ID accept them as is", () => {
    const accepted: string[] = [];
    for (const key of KEYS) {
      for (const v of ["   ", "\t", " \n "]) {
        const r = attempt({ ...BASE, [key]: v });
        if (!r.ok) continue;
        const asString = JSON.stringify(r.config);
        if (asString.includes(JSON.stringify(v).slice(1, -1)) || /"(repoDir|instanceId)":"[^"]*\s"/.test(asString)) accepted.push(`${key}=${JSON.stringify(v)}`);
      }
    }
    expect(accepted, "variables that accept a whitespace value as is").toEqual([]);
  });

  it("garbage values are rejected with the variable's name and without echoing the value", () => {
    const silent: string[] = [];
    for (const key of KEYS) {
      if (["AGENT_REPO_DIR", "AGENT_INSTANCE_ID", "AGENT_HEALTH_URLS", "AGENT_HEALTH_MARKER", "AGENT_GIT_SSH_KEY_PATH", "AGENT_GIT_KNOWN_HOSTS_PATH", "AGENT_GIT_REMOTE", "AGENT_GIT_AUTHOR_NAME", "ANTHROPIC_API_KEY"].includes(key)) continue; // free-form by design
      const garbage = `zz${FAKE_DB_PASSWORD}\u0000<>`;
      const r = attempt({ ...BASE, [key]: garbage });
      if (r.ok) silent.push(key);
      else {
        expect(r.message, key).toContain(key);
        expect(r.message, key).not.toContain(FAKE_DB_PASSWORD);
      }
    }
    expect(silent).toEqual([]);
  });

  it("numbers: negative, zero, NaN, Infinity and exponent forms are rejected for budgets", () => {
    for (const v of ["-1", "0", "NaN", "Infinity", "1e309", "0x10", "", " 5 "]) {
      const r = attempt({ ...BASE, AGENT_BUDGET_DAILY_USD: v });
      if (v === "" || v === " 5 " || v === "0x10") continue; // "" means unset; " 5 " and "0x10" coerce (documented below)
      expect(r.ok, v).toBe(false);
    }
    // Number(" 5 ") === 5 and Number("0x10") === 16: accepted. Recorded, harmless.
    expect(attempt({ ...BASE, AGENT_BUDGET_DAILY_USD: "0x10" })).toMatchObject({ ok: true });
  });
});

describe("mode, authentication and publish-mode matrix", () => {
  const CASES: Array<[string, Record<string, string>, "error" | { mode?: string; publish?: string; dryRun?: boolean; auth?: string }]> = [
    ["dev, key", { ...BASE }, { mode: "development", publish: "local", dryRun: true, auth: "api-key" }],
    ["dev, no key, no local login", { AGENT_MODE: "development" }, "error"],
    ["dev, no key, local login", { AGENT_MODE: "development", AGENT_ALLOW_LOCAL_LOGIN: "true" }, { auth: "local-login", dryRun: true }],
    ["dev, local login 'yes' (not a boolean)", { AGENT_MODE: "development", AGENT_ALLOW_LOCAL_LOGIN: "yes" }, "error"],
    ["dev, AGENT_DRY_RUN=false is still a dry run", { ...BASE, AGENT_DRY_RUN: "false" }, { dryRun: true }],
    ["dev, remote mode without remote", { ...BASE, AGENT_PUBLISH_MODE: "remote" }, "error"],
    ["dev, remote mode, not dedicated", { ...BASE, AGENT_PUBLISH_MODE: "remote", AGENT_GIT_REMOTE: "git@github.com:x/y.git" }, "error"],
    ["dev, remote mode, dedicated", { ...BASE, AGENT_PUBLISH_MODE: "remote", AGENT_GIT_REMOTE: "git@github.com:x/y.git", AGENT_REPO_DEDICATED: "true" }, { publish: "remote", dryRun: true }],
    ["prod, no key", { ...PROD, ANTHROPIC_API_KEY: "" }, "error"],
    ["prod, whitespace key", { ...PROD, ANTHROPIC_API_KEY: "   " }, "error"],
    ["prod, local login", { ...PROD, AGENT_ALLOW_LOCAL_LOGIN: "true" }, "error"],
    ["prod, no database", { ...PROD, DATABASE_URL: "" }, "error"],
    ["prod, no remote -> off", { ...PROD }, { publish: "off", dryRun: false }],
    ["prod, local mode", { ...PROD, AGENT_PUBLISH_MODE: "local" }, "error"],
    ["prod, remote, not dedicated", { ...PROD, AGENT_GIT_REMOTE: "git@github.com:x/y.git" }, "error"],
    ["prod, remote, dedicated", { ...PROD, AGENT_GIT_REMOTE: "git@github.com:x/y.git", AGENT_REPO_DEDICATED: "true" }, { publish: "remote", dryRun: false }],
    ["prod, remote with credentials", { ...PROD, AGENT_GIT_REMOTE: "https://u:p@github.com/x/y.git", AGENT_REPO_DEDICATED: "true" }, "error"],
    // FINDING: the credentials rule only matches user:pass@; a bare token in the userinfo
    // (the common GitHub PAT form) passes and lands in the clone's .git/config, which the
    // auditor's sandboxed build and the bwrap gates can read.
    ["FINDING: prod, remote with token-only credentials", { ...PROD, AGENT_GIT_REMOTE: "https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/x/y.git", AGENT_REPO_DEDICATED: "true" }, "error"],
    ["prod, explicit off with remote", { ...PROD, AGENT_PUBLISH_MODE: "off", AGENT_GIT_REMOTE: "git@github.com:x/y.git" }, { publish: "off" }],
    ["prod, dry run", { ...PROD, AGENT_DRY_RUN: "true" }, { dryRun: true }],
    ["prod, auditor with env isolation", { ...PROD, AGENT_ENABLE_AUDITOR: "true", AGENT_GATE_ISOLATION: "env" }, "error"],
    ["prod, per-run budget above daily", { ...PROD, AGENT_BUDGET_RUN_WRITER_USD: "16" }, "error"],
    ["prod, daily above monthly", { ...PROD, AGENT_BUDGET_DAILY_USD: "300" }, "error"],
    ["mode typo", { ...PROD, AGENT_MODE: "Production" }, "error"],
    ["mode with spaces", { ...PROD, AGENT_MODE: " production" }, "error"],
    ["branch option injection", { ...PROD, AGENT_GIT_BRANCH: "--upload-pack=x" }, "error"],
    ["branch traversal", { ...PROD, AGENT_GIT_BRANCH: "main/../x" }, "error"],
  ];
  it.each(CASES)("%s", (_name, env, want) => {
    const r = attempt(env);
    if (want === "error") {
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).not.toContain(FAKE_API_KEY);
        expect(r.message).not.toContain(FAKE_DB_PASSWORD);
        expect(r.message).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
      }
      return;
    }
    expect(r.ok, r.ok ? "" : r.message).toBe(true);
    if (!r.ok) return;
    if (want.mode) expect(r.config.mode).toBe(want.mode);
    if (want.publish) expect(r.config.publish.mode).toBe(want.publish);
    if (want.dryRun !== undefined) expect(r.config.dryRun).toBe(want.dryRun);
    if (want.auth) expect(r.config.auth).toBe(want.auth);
  });

  it("documented: AGENT_MODE unset means development (dry run, local publish) - fail-safe, but the image sets production", () => {
    const r = attempt({ ANTHROPIC_API_KEY: FAKE_API_KEY });
    expect(r).toMatchObject({ ok: true, config: { mode: "development", dryRun: true } });
  });
});

// ------------------------------------------------------------------ CLI ----

function cli(args: string[], env: Record<string, string>, timeoutMs: number): Promise<{ code: number | null; out: string; timedOut: boolean; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(path.join(AGENT_DIR, "node_modules/.bin/tsx"), ["src/cli.ts", ...args], { cwd: AGENT_DIR, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, timedOut, ms: Date.now() - t0 });
    });
  });
}

describe("CLI with an unreachable or silent database", () => {
  let silent: net.Server;
  let silentPort = 0;
  const sockets: net.Socket[] = [];
  beforeAll(async () => {
    silent = net.createServer((s) => sockets.push(s)); // accepts, never answers
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    silentPort = (silent.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    sockets.forEach((s) => s.destroy());
    await new Promise((r) => silent.close(r));
  });

  const env = (port: number) => ({ AGENT_MODE: "development", ANTHROPIC_API_KEY: FAKE_API_KEY, DATABASE_URL: `postgres://agent:${FAKE_DB_PASSWORD}@127.0.0.1:${port}/x` });

  it.each([["status"], ["health"], ["report", "--date", "2026-12-21"], ["halt", "x"]])("`agent %s` against a refused port exits non-zero quickly, without secrets", async (...args) => {
    const r = await cli(args, env(1), 20_000);
    expect(r.timedOut).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.out).not.toContain(FAKE_DB_PASSWORD);
    expect(r.out).not.toContain(FAKE_API_KEY);
    expect(r.out).toMatch(/ECONNREFUSED|connect/i);
  });

  it("FINDING: `agent health` against a database that accepts but never answers hangs (no connect/query timeout)", async () => {
    // The container healthcheck has its own 20 s timeout, so Docker still marks it
    // unhealthy; but the scheduler's own store calls have no timeout either, so a silent
    // database stalls every job and the heartbeat with no error.
    const r = await cli(["health"], env(silentPort), 12_000);
    expect({ timedOut: r.timedOut, code: r.code }, r.out).toMatchObject({ timedOut: false });
    expect(r.code).not.toBe(0);
  }, 30_000);
});
