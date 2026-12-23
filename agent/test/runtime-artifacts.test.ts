/**
 * Regression tests for the container finding: a run that fails early (API unreachable)
 * left Claude Code's start-up stubs (.env*, .npmrc, package.json, .git/commondir, a block
 * in .git/info/exclude ...) in the clone; the tree guard reported a violation, could not
 * restore .git/info/exclude, halted the system and charged the full reservation.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { periodsFor } from "../src/budget.js";
import { roleJobs } from "../src/jobs.js";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { FakeRuntime, type FakeScript } from "../src/runtime/fake.js";
import { TransientError } from "../src/scheduler.js";
import { MemoryStore } from "../src/store/memory.js";
import {
  captureArtifactBaseline,
  cleanupRuntimeArtifacts,
  CTIME_MARGIN_MS,
  EXCLUDE_PATH,
  isOnlyStubBlock,
  RUNTIME_STUB_ROOT_FILES,
  STUB_BLOCK_HEADER,
} from "../src/tree/runtime-artifacts.js";
import { makeTempRepo, rmrf, roles, TEST_CONFIG } from "./helpers.js";

const NOW = new Date("2026-12-22T10:00:00Z");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let repos: string[] = [];
afterEach(() => {
  repos.forEach(rmrf);
  repos = [];
});

function repo(): string {
  const r = makeTempRepo();
  // The helper repo has a real .env; the stub scenario needs a clone without one.
  fs.rmSync(path.join(r, ".env"));
  repos.push(r);
  return r;
}

/** Exactly what Claude Code 2.1.354 did in the container on start-up (scrub mode, Linux). */
async function createRuntimeStubs(cwd: string): Promise<void> {
  for (const f of RUNTIME_STUB_ROOT_FILES) fs.writeFileSync(path.join(cwd, f), "");
  fs.writeFileSync(path.join(cwd, ".git/config.worktree"), "");
  fs.writeFileSync(path.join(cwd, ".git/commondir"), ".");
  for (const d of [".claude/agents", ".claude/commands", "node_modules/.bin", ".git/modules", ".git/worktrees", ".git/info/.claude-sandbox-noreplace", ".git/lfs/tmp/.claude-sandbox-noreplace"]) {
    fs.mkdirSync(path.join(cwd, d), { recursive: true });
  }
  const block = `\n${STUB_BLOCK_HEADER}\n${RUNTIME_STUB_ROOT_FILES.map((f) => `/${f}`).join("\n")}\n`;
  fs.appendFileSync(path.join(cwd, EXCLUDE_PATH), block);
}

function orchestrator(repoDir: string, script: FakeScript, store = new MemoryStore(), notifier = new MemoryNotifier()) {
  const runtime = new FakeRuntime(script);
  const orch = new Orchestrator({
    config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: true, timeZone: "UTC", instanceId: "t", repoDir },
    roles: roles(),
    store,
    runtime,
    notifier,
    clock: () => NOW,
  });
  return { orch, store, notifier, runtime };
}

describe("runtime stub cleanup (unit)", () => {
  it("removes exactly the stubs created before the model acted and restores .git/info/exclude", async () => {
    const r = repo();
    const excludeBefore = fs.readFileSync(path.join(r, EXCLUDE_PATH), "utf8");
    const baseline = await captureArtifactBaseline(r);
    await createRuntimeStubs(r);
    await sleep(CTIME_MARGIN_MS + 50);
    const out = await cleanupRuntimeArtifacts(r, baseline, Date.now());
    for (const f of RUNTIME_STUB_ROOT_FILES) expect(fs.existsSync(path.join(r, f))).toBe(false);
    expect(fs.existsSync(path.join(r, ".git/commondir"))).toBe(false);
    expect(fs.existsSync(path.join(r, ".claude"))).toBe(false);
    expect(fs.existsSync(path.join(r, ".git/lfs"))).toBe(false);
    expect(fs.readFileSync(path.join(r, EXCLUDE_PATH), "utf8")).toBe(excludeBefore);
    expect(out.restored).toEqual([EXCLUDE_PATH]);
    expect(out.kept).toEqual([]);
  });

  it("keeps a stub-named file the model created after it started acting (an empty .env is still caught)", async () => {
    const r = repo();
    const baseline = await captureArtifactBaseline(r);
    const actedAt = Date.now();
    fs.writeFileSync(path.join(r, ".env"), "");
    const out = await cleanupRuntimeArtifacts(r, baseline, actedAt);
    expect(fs.existsSync(path.join(r, ".env"))).toBe(true);
    expect(out.kept).toEqual([{ path: ".env", why: "created after the model could act" }]);
  });

  it("keeps stubs that existed before, are not empty, are links, have other hard links or wrong content", async () => {
    const r = repo();
    fs.writeFileSync(path.join(r, ".npmrc"), ""); // pre-existing
    const baseline = await captureArtifactBaseline(r);
    fs.writeFileSync(path.join(r, ".env.local"), "SECRET=1\n");
    fs.symlinkSync("/etc/passwd", path.join(r, "package.json"));
    fs.writeFileSync(path.join(r, "web/x"), "");
    fs.linkSync(path.join(r, "web/x"), path.join(r, "yarn.lock"));
    fs.writeFileSync(path.join(r, ".git/commondir"), "../other");
    await sleep(CTIME_MARGIN_MS + 50);
    const out = await cleanupRuntimeArtifacts(r, baseline, Date.now());
    expect(out.removed).toEqual([]);
    expect(Object.fromEntries(out.kept.map((k) => [k.path, k.why]))).toEqual({
      ".env.local": "not an empty stub",
      "package.json": "not a regular file",
      "yarn.lock": "has other hard links",
      ".git/commondir": "not an empty stub",
    });
    expect(fs.existsSync(path.join(r, ".npmrc"))).toBe(true);
  });

  it("only accepts the runtime's exact exclude block", () => {
    const base = "# git ls-files --others --exclude-from=.git/info/exclude\n";
    const block = `\n${STUB_BLOCK_HEADER}\n/.env\n/package.json\n`;
    expect(isOnlyStubBlock(base, base + block)).toBe(true);
    expect(isOnlyStubBlock(base, base + block + "/agent/src/cli.ts\n")).toBe(false); // hides a real file
    expect(isOnlyStubBlock(base, base + "\n/.env\n")).toBe(false); // no header
    expect(isOnlyStubBlock(base, "changed\n" + block)).toBe(false); // old content rewritten
    expect(isOnlyStubBlock(base, base + `\n${STUB_BLOCK_HEADER}\n/.env\n/.env\n`)).toBe(false);
  });

  it("leaves a tampered exclude file alone", async () => {
    const r = repo();
    const baseline = await captureArtifactBaseline(r);
    fs.appendFileSync(path.join(r, EXCLUDE_PATH), `\n${STUB_BLOCK_HEADER}\n/.env\n/agent\n`);
    const out = await cleanupRuntimeArtifacts(r, baseline, null);
    expect(out.restored).toEqual([]);
    expect(fs.readFileSync(path.join(r, EXCLUDE_PATH), "utf8")).toContain("/agent");
  });
});

describe("orchestrator: early failure with runtime stubs", () => {
  it("unreachable API: failed, zero cost, no violation, no halt, stubs gone, transient", async () => {
    const r = repo();
    const excludeBefore = fs.readFileSync(path.join(r, EXCLUDE_PATH), "utf8");
    const h = orchestrator(r, [
      { kind: "startup", run: createRuntimeStubs },
      { kind: "unreachable", reason: "network" },
    ]);
    const res = await h.orch.runRole("auditor");
    expect(res).toMatchObject({ status: "failed", costUsd: 0, violations: [], rolledBack: false, transient: true, apiUnreachable: true });
    expect(res.changes).toEqual([]);
    expect(res.sandboxArtifacts).toEqual(expect.arrayContaining([".env", "package.json", ".git/commondir"]));
    expect((await h.store.getSystemState()).halted).toBe(false);
    expect(await h.store.spend(periodsFor(NOW, "UTC"))).toEqual({ day: { spentMicros: 0, reservedMicros: 0 }, month: { spentMicros: 0, reservedMicros: 0 } });
    const run = await h.store.getRun(res.runId!);
    expect(run).toMatchObject({ status: "failed", costMicros: 0 });
    expect(run?.error).toContain("api_unreachable (network)");
    expect(run?.outcome).toMatchObject({ apiUnreachable: true, apiContact: "none", transient: true });
    expect(fs.readFileSync(path.join(r, EXCLUDE_PATH), "utf8")).toBe(excludeBefore);
    for (const f of RUNTIME_STUB_ROOT_FILES) expect(fs.existsSync(path.join(r, f))).toBe(false);
    const types = (await h.store.recentEvents(20)).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["api_unreachable", "runtime_artifacts_removed"]));
    expect(types).not.toContain("tree_violation");
    expect(types).not.toContain("system_halted");
    // Transient: not notified per run (the scheduler retries; repeated failures notify).
    expect(h.notifier.events).toEqual([]);
  });

  it("the same applies to a content role (no shell)", async () => {
    const r = repo();
    const h = orchestrator(r, [{ kind: "startup", run: createRuntimeStubs }, { kind: "unreachable", reason: "network" }]);
    const res = await h.orch.runRole("writer");
    expect(res).toMatchObject({ status: "failed", costUsd: 0, violations: [] });
    expect((await h.store.getSystemState()).halted).toBe(false);
  });

  it("an authentication failure is zero-cost, not transient, and notifies at once", async () => {
    const r = repo();
    const h = orchestrator(r, [{ kind: "unreachable", reason: "auth" }]);
    const res = await h.orch.runRole("scout");
    expect(res).toMatchObject({ status: "failed", costUsd: 0, transient: false, apiUnreachable: true });
    expect(h.notifier.events).toEqual([expect.objectContaining({ type: "api_unreachable", reason: "auth" })]);
  });

  it("repeated unreachable runs notify on the third, and never halt", async () => {
    const r = repo();
    const h = orchestrator(r, [{ kind: "unreachable", reason: "network" }]);
    await h.orch.runRole("scout");
    await h.orch.runRole("scout");
    expect(h.notifier.events).toEqual([]);
    await h.orch.runRole("scout");
    expect(h.notifier.events).toEqual([expect.objectContaining({ type: "api_unreachable", reason: "network", consecutive: 3 })]);
    expect((await h.store.getSystemState()).halted).toBe(false);
  });

  it("a model-created empty .env after the model started is still a violation and is removed", async () => {
    const r = repo();
    const h = orchestrator(r, [
      { kind: "tool", toolName: "Read", input: { file_path: "content/posts/en/hello.mdx" } },
      { kind: "sideEffect", run: async (cwd) => fs.writeFileSync(path.join(cwd, ".env"), "") },
      { kind: "output", text: "done" },
    ]);
    const res = await h.orch.runRole("writer");
    expect(res).toMatchObject({ status: "violation", violations: [".env"], rolledBack: true, unrestorable: [] });
    expect(fs.existsSync(path.join(r, ".env"))).toBe(false);
  });

  it("stubs from start-up are removed on a successful run too, while real writes are judged as usual", async () => {
    const r = repo();
    const h = orchestrator(r, [
      {
        kind: "startup",
        run: async (cwd) => {
          await createRuntimeStubs(cwd);
          await sleep(CTIME_MARGIN_MS + 50);
        },
      },
      { kind: "tool", toolName: "Write", input: { file_path: "content/posts/en/new.mdx", content: "# x" } },
      { kind: "output", text: "ok" },
    ]);
    const res = await h.orch.runRole("writer");
    expect(res.status).toBe("succeeded");
    expect(res.changes.map((c) => c.path)).toEqual(["content/posts/en/new.mdx"]);
  });

  it("a crash with an unknown cost is still charged the reservation", async () => {
    const r = repo();
    const h = orchestrator(r, [{ kind: "crash", error: "process exited with code 1" }]);
    const res = await h.orch.runRole("scout");
    expect(res).toMatchObject({ status: "failed", costUsd: TEST_CONFIG.budget.perRunUsd.scout, apiUnreachable: false });
  });

  it("the scheduled role job turns an unreachable API into a retryable TransientError", async () => {
    const r = repo();
    const h = orchestrator(r, [{ kind: "unreachable", reason: "network" }]);
    const [job] = roleJobs(h.orch, ["scout"]);
    await expect(job!.run(new AbortController().signal)).rejects.toBeInstanceOf(TransientError);
  });
});
