/** Gate isolation (scrubbed environment, bubblewrap arguments, dependency reinstall) and the scheduler heartbeat. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pipelineJobs } from "../src/jobs.js";
import type { AuditPipeline } from "../src/audit/pipeline.js";
import type { ContentPipeline } from "../src/pipeline/content.js";
import { bwrapArgs, DEPS_MARKER, gateEnv, NpmGateRunner } from "../src/publish/gates.js";
import { Scheduler, SCHEDULER_HEARTBEAT } from "../src/scheduler.js";
import { MemoryStore } from "../src/store/memory.js";

let dir: string;
let savedPath: string | undefined;
let savedKey: string | undefined;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gates-")));
  savedPath = process.env.PATH;
  savedKey = process.env.ANTHROPIC_API_KEY;
});
afterEach(() => {
  process.env.PATH = savedPath;
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake `npm` that records its argv and environment, and fails on `run bad`. */
function fakeNpm(): string {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const log = path.join(dir, "npm.log");
  fs.writeFileSync(
    path.join(bin, "npm"),
    `#!/bin/sh\necho "ARGS $*" >> "${log}"\nenv | sort | sed 's/^/ENV /' >> "${log}"\necho "HOMEFILES $(ls -A "$HOME" | wc -l | tr -d " ")" >> "${log}"\n[ "$2" = "bad" ] && exit 1\nexit 0\n`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${savedPath}`;
  return log;
}

function repo(lock = "{}"): string {
  const r = path.join(dir, "repo");
  fs.mkdirSync(path.join(r, "web/node_modules"), { recursive: true });
  fs.writeFileSync(path.join(r, "web/package-lock.json"), lock);
  return r;
}

describe("gate isolation", () => {
  it("gate processes get only a fixed environment: no API key, database URL or key path, and an empty HOME", async () => {
    const log = fakeNpm();
    process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leak";
    process.env.DATABASE_URL = "postgres://agent:pw@db/x";
    process.env.AGENT_GIT_SSH_KEY_PATH = "/home/agent/.ssh/id_deploy";
    try {
      const runner = new NpmGateRunner(repo(), { isolation: "env", npmCache: path.join(dir, "cache"), log: () => undefined });
      expect(await runner.isolation()).toBe("env");
      expect(await runner.run([{ name: "good", npmArgs: ["run", "good"] }])).toMatchObject({ ok: true });
    } finally {
      delete process.env.DATABASE_URL;
      delete process.env.AGENT_GIT_SSH_KEY_PATH;
    }
    const text = fs.readFileSync(log, "utf8");
    expect(text).not.toMatch(/ANTHROPIC|DATABASE_URL|SSH_KEY|sk-ant/);
    const envKeys = text
      .split("\n")
      .filter((l) => l.startsWith("ENV "))
      .map((l) => l.slice(4).split("=")[0])
      .filter((k) => k !== "PWD" && k !== "SHLVL" && k !== "_" && k !== "OLDPWD");
    expect([...new Set(envKeys)].sort()).toEqual(Object.keys(gateEnv("/h", "/c", "/t")).sort());
    expect(text).toContain("HOMEFILES 0");
  });

  it("reinstalls web/ dependencies when package-lock.json changes, once", async () => {
    const log = fakeNpm();
    const r = repo('{"v":1}');
    const runner = new NpmGateRunner(r, { isolation: "env", npmCache: path.join(dir, "cache"), log: () => undefined });
    await runner.run([{ name: "a", npmArgs: ["run", "a"] }]);
    await runner.run([{ name: "a", npmArgs: ["run", "a"] }]);
    fs.writeFileSync(path.join(r, "web/package-lock.json"), '{"v":2}');
    await runner.run([{ name: "a", npmArgs: ["run", "a"] }]);
    const calls = fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("ARGS "));
    // npm ci downloads with network but runs no package script (--ignore-scripts); the install
    // scripts then run in `npm rebuild`, which gets no network (adversarial finding 15).
    const ci = "ARGS ci --ignore-scripts --include=dev --no-audit --no-fund --loglevel=error";
    const rebuild = "ARGS rebuild --no-audit --no-fund --loglevel=error";
    expect(calls).toEqual([ci, rebuild, "ARGS run a", "ARGS run a", ci, rebuild, "ARGS run a"]);
    expect(fs.readFileSync(path.join(r, "web/node_modules", DEPS_MARKER), "utf8")).toHaveLength(64);
  });

  it("a failing install fails the gate before any script runs", async () => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "npm"), "#!/bin/sh\n[ \"$1\" = ci ] && { echo 'E404' >&2; exit 1; }\nexit 0\n", { mode: 0o755 });
    process.env.PATH = `${bin}:${savedPath}`;
    const runner = new NpmGateRunner(repo('{"v":3}'), { isolation: "env", log: () => undefined });
    expect(await runner.run([{ name: "a", npmArgs: ["run", "a"] }])).toMatchObject({ ok: false, failedGate: "npm ci" });
  });

  it("bubblewrap hides HOME and /run/secrets, gives a fresh /proc and PID namespace, and only web/ and the cache are writable", () => {
    const r = repo();
    const home = path.join(dir, "home");
    fs.mkdirSync(home);
    const env = gateEnv("/tmp/home", path.join(dir, "cache"), "/tmp");
    const args = bwrapArgs({ repoDir: r, npmCache: path.join(dir, "cache"), hide: [home, "/nonexistent-secrets"], env, argv: ["npm", "run", "build"] });
    const joined = args.join(" ");
    expect(joined).toContain("--unshare-pid");
    expect(joined).toContain("--ro-bind / /");
    expect(joined).toContain("--proc /proc");
    expect(joined).toContain(`--tmpfs ${home}`);
    expect(joined).not.toContain("/nonexistent-secrets");
    expect(joined).toContain("--clearenv");
    const binds = args.flatMap((a, i) => (a === "--bind" ? [args[i + 1]] : []));
    expect(binds).toEqual([path.join(r, "web"), path.join(dir, "cache")]);
    expect(args.slice(args.indexOf("--") + 1)).toEqual(["npm", "run", "build"]);
    expect(joined).not.toMatch(/ANTHROPIC|DATABASE/);
  });

  it("fails closed when bubblewrap is required but missing", async () => {
    const runner = new NpmGateRunner(repo(), { isolation: "bwrap", bwrapPath: path.join(dir, "no-bwrap"), log: () => undefined });
    expect(await runner.isolation()).toBe("unavailable");
    const r = await runner.run([{ name: "build", npmArgs: ["run", "build"] }]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("required but unavailable");
  });
});

describe("scheduled pipelines", () => {
  it("the code pipeline (auditor) is only registered when enabled", () => {
    const content = {} as ContentPipeline;
    expect(pipelineJobs({ content, code: null }).map((j) => j.name)).toEqual(["pipeline:content"]);
    expect(pipelineJobs({ content, code: {} as AuditPipeline }).map((j) => j.name)).toEqual(["pipeline:content", "pipeline:code"]);
  });
});

describe("scheduler heartbeat", () => {
  it("writes a heartbeat on start and on every tick, and stops on stop()", async () => {
    const store = new MemoryStore();
    let now = new Date("2026-12-22T10:00:00Z");
    const s = new Scheduler({ store, notifier: { notify: async () => undefined }, owner: "me", timeZone: "UTC", clock: () => now, log: () => undefined, heartbeat: { name: SCHEDULER_HEARTBEAT, intervalMs: 20 } });
    s.register({ name: "x", schedule: { cron: "0 0 1 1 *" }, run: async () => undefined });
    s.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(await store.getHeartbeat(SCHEDULER_HEARTBEAT)).toMatchObject({ owner: "me", at: now, details: { jobs: ["x"], running: [] } });
    now = new Date("2026-12-22T10:01:00Z");
    await new Promise((r) => setTimeout(r, 60));
    expect((await store.getHeartbeat(SCHEDULER_HEARTBEAT))?.at).toEqual(now);
    await s.stop();
    now = new Date("2026-12-22T10:05:00Z");
    await new Promise((r) => setTimeout(r, 60));
    expect((await store.getHeartbeat(SCHEDULER_HEARTBEAT))?.at).toEqual(new Date("2026-12-22T10:01:00Z"));
  });

  it("a failing store does not crash the scheduler and the heartbeat goes stale", async () => {
    const store = new MemoryStore();
    const logs: string[] = [];
    store.recordHeartbeat = async () => {
      throw new Error("db down");
    };
    const s = new Scheduler({ store, notifier: { notify: async () => undefined }, owner: "me", timeZone: "UTC", log: (l) => logs.push(l), heartbeat: { name: SCHEDULER_HEARTBEAT, intervalMs: 10 } });
    s.start();
    await new Promise((r) => setTimeout(r, 40));
    await s.stop();
    expect(logs.filter((l) => l.includes("heartbeat failed"))).toHaveLength(1); // logged once, not every tick
    expect(await store.getHeartbeat(SCHEDULER_HEARTBEAT)).toBeNull();
  });
});
