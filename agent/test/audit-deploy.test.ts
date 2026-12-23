/**
 * Merge, deploy watch, health check and automatic revert (task 5.4) against a real bare git
 * remote and a scripted live site.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeployController } from "../src/audit/deploy.js";
import { FakeSiteHealth, healthy, unhealthy, type HealthReport } from "../src/audit/health.js";
import { checkAuditorPath } from "../src/audit/policy.js";
import { MemoryAuditStore } from "../src/audit/store.js";
import { AuditWorkspace } from "../src/audit/workspace.js";
import { MemoryNotifier } from "../src/notify.js";
import { MemoryStore } from "../src/store/memory.js";
import { git, makeAuditRepo, recordPassedGate, type AuditRepo } from "./audit-kit.js";

const repos: AuditRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.cleanup()));

async function setup() {
  const repo = makeAuditRepo();
  repos.push(repo);
  const ws = new AuditWorkspace({ dir: path.join(repo.root, "audit"), remoteUrl: repo.remote, branch: "main", author: { name: "Agent", email: "a@x.invalid" } });
  const base = await ws.prepare();
  fs.appendFileSync(path.join(ws.dir, "web/src/lib/routes.ts"), "export const FIX = 1;\n");
  const { sha: commit } = await ws.commitOnto(base, "audit: fix\n\nAgent-Run: run-1", (p) => checkAuditorPath(p).ok);
  let t = Date.parse("2026-12-28T03:00:00Z");
  const store = new MemoryStore();
  const audits = new MemoryAuditStore();
  await audits.createAudit({ id: "a1", dryRun: false, now: new Date(t) });
  await recordPassedGate(audits, "a1", base, commit);
  const notifier = new MemoryNotifier();
  const health = new FakeSiteHealth();
  // By default the live site follows main immediately.
  health.liveVersion = async () => repo.remoteHead();
  const make = () =>
    new DeployController({
      store,
      audits,
      notifier,
      git: ws,
      health,
      config: { deployTimeoutMs: 10 * 60_000, pollMs: 30_000, requireVersionMarker: true, lockName: "workspace:/content", lockTtlMs: 60_000, instanceId: "t" },
      clock: () => new Date(t),
      sleep: async (ms) => {
        t += ms;
      },
    });
  return { repo, ws, base, commit, store, audits, notifier, health, ctl: make(), make, advance: (ms: number) => (t += ms) };
}

const types = (n: MemoryNotifier) => n.events.map((e) => e.type);

describe("DeployController", () => {
  it("healthy: pushes exactly the gated commit as a fast-forward, waits for it to be live, checks, done", async () => {
    const h = await setup();
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out.status).toBe("healthy");
    expect(h.repo.remoteHead()).toBe(h.commit);
    expect(git(h.repo.remote, "rev-list", "--parents", "-n", "1", "main").split(" ")).toEqual([h.commit, h.base]); // fast-forward, no merge commit
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(false);
    const [d] = await h.audits.deploymentsFor("a1");
    expect(d).toMatchObject({ phase: "healthy", commit: h.commit, liveBefore: h.base });
    expect(h.health.calls.filter((c) => c.startsWith("check"))).toEqual(["check:0", "check:2"]); // pre-check, then with the pre-deploy sitemap
  });

  it("failed health check: halts code changes first, reverts with a new commit (no force), waits for the revert, re-checks, notifies", async () => {
    const h = await setup();
    h.health.reports = [healthy(), unhealthy("/openai/: canonical https://openai.com.tr/"), healthy()];
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "reverted", revertHealthy: true });
    const revert = h.repo.remoteHead();
    expect(git(h.repo.remote, "rev-parse", "main^")).toBe(h.commit); // history only grew
    expect(git(h.repo.remote, "log", "-1", "--format=%B", "main")).toContain(`Agent-Revert-Of: ${h.commit}`);
    expect(git(h.repo.remote, "show", "main:web/src/lib/routes.ts")).not.toContain("FIX");
    const state = await h.store.getSystemState();
    expect(state.codeChangesPaused).toBe(true);
    expect(state.codeChangesPausedReason).toContain("health check failed");
    expect(types(h.notifier)).toEqual(["code_changes_halted", "code_change_reverted"]);
    expect((await h.audits.deploymentsFor("a1"))[0]).toMatchObject({ phase: "revert_live_ok", revertCommit: revert });
  });

  it("a deploy that never shows up counts as a failure: revert + halt; the revert never shows up either: no loop, operator told", async () => {
    const h = await setup();
    h.health.liveVersion = async () => h.base; // the site never moves
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "reverted", revertHealthy: false });
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(true);
    const [d] = await h.audits.deploymentsFor("a1");
    expect(d!.phase).toBe("revert_live_unhealthy");
    expect(d!.error).toMatch(/did not go live in time/);
    expect(types(h.notifier)).toEqual(["code_changes_halted", "code_change_reverted", "site_unhealthy"]);
    // exactly one revert on main
    expect(git(h.repo.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("audit: revert"))).toHaveLength(1);
  });

  it("the site is already unhealthy before the merge: nothing merged, nothing reverted, no halt", async () => {
    const h = await setup();
    h.health.reports = [unhealthy("/: status 502")];
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "unhealthy_before" });
    expect(h.repo.remoteHead()).toBe(h.base);
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(false);
    expect(h.notifier.events).toEqual([expect.objectContaining({ type: "site_unhealthy", phase: "before_merge" })]);
  });

  it("the site is still unhealthy after the revert: no second revert", async () => {
    const h = await setup();
    h.health.reports = [healthy(), unhealthy("/: status 500"), unhealthy("/: status 500")];
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "reverted", revertHealthy: false });
    expect(git(h.repo.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("audit: revert"))).toHaveLength(1);
    expect(h.notifier.events.at(-1)).toMatchObject({ type: "site_unhealthy", phase: "after_revert" });
  });

  it("content commits that land between the merge and the revert are kept", async () => {
    const h = await setup();
    let content = "";
    h.health.reports = [healthy()];
    const check = h.health.check.bind(h.health);
    h.health.check = async (o) => {
      if (h.health.calls.filter((c) => c.startsWith("check")).length === 1) {
        content = h.repo.pushOther("content/posts/en/new.mdx", "---\ntitle: New\n---\nNew post\n");
        h.health.calls.push("check:after");
        return unhealthy("/: h1 missing");
      }
      return check(o);
    };
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out.status).toBe("reverted");
    expect(git(h.repo.remote, "rev-parse", "main^")).toBe(content);
    expect(git(h.repo.remote, "show", "main:content/posts/en/new.mdx")).toContain("New post");
    expect(git(h.repo.remote, "show", "main:web/src/lib/routes.ts")).not.toContain("FIX");
  });

  it("the revert itself fails (conflict with a later change): revert_failed, critical notification, code changes stay halted", async () => {
    const h = await setup();
    const check = h.health.check.bind(h.health);
    h.health.check = async (o) => {
      if (h.health.calls.filter((c) => c.startsWith("check")).length === 1) {
        h.repo.pushOther("web/src/lib/routes.ts", "export const SOMEONE_ELSE = true;\n", "human: rewrite routes");
        h.health.calls.push("check:after");
        return unhealthy("/: broken");
      }
      return check(o);
    };
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "revert_failed", reason: "revert_conflict" });
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(true);
    expect(types(h.notifier)).toEqual(["code_changes_halted", "audit_revert_failed"]);
    expect((await h.audits.deploymentsFor("a1"))[0]!.phase).toBe("revert_failed");
  });

  it("no version marker on the live site: refuses to merge", async () => {
    const h = await setup();
    h.health.liveVersion = async () => null;
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "no_version_marker" });
    expect(h.repo.remoteHead()).toBe(h.base);
  });

  it("main moved since the gate: refuses (the gated commit is no longer a fast-forward of main)", async () => {
    const h = await setup();
    h.repo.pushOther("content/posts/en/x.mdx", "x\n");
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "main_moved" });
    expect(git(h.repo.remote, "log", "--format=%H", "main")).not.toContain(h.commit);
  });

  it("refuses while code changes are halted (the flag only a person clears)", async () => {
    const h = await setup();
    await h.store.setCodeChangesPaused(true, "earlier revert", new Date());
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "code_changes_paused" });
    expect(h.repo.remoteHead()).toBe(h.base);
  });

  it("refuses when the content pipeline holds the workspace lock", async () => {
    const h = await setup();
    await h.store.tryAcquireLock("workspace:/content", "content-pipeline", 60_000, new Date(Date.parse("2026-12-28T03:00:00Z")));
    const out = await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "workspace_busy" });
  });

  it("restart after the push: resume() finishes the check from the persisted phase", async () => {
    const h = await setup();
    // Simulate a process that pushed and recorded "merged", then died.
    expect((await h.ws.push(h.commit)).ok).toBe(true);
    const d = await h.audits.createDeployment({ auditId: "a1", runId: "run-1", baseCommit: h.base, commit: h.commit, phase: "merged", liveBefore: h.base, preSitemap: ["https://openai.com.tr/"] }, new Date());
    h.health.reports = [unhealthy("/: 500"), healthy()];
    const fresh = h.make();
    const outs = await fresh.resume();
    expect(outs).toEqual([expect.objectContaining({ status: "reverted", deploymentId: d.id })]);
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(true);
    expect(await h.audits.activeDeployments()).toEqual([]);
  });

  it("restart after the revert was pushed but before it was recorded: the revert is found, not made twice", async () => {
    const h = await setup();
    expect((await h.ws.push(h.commit)).ok).toBe(true);
    const r = await h.ws.revert(h.commit, "health failed", { "Agent-Role": "auditor" });
    expect(r.ok).toBe(true);
    await h.audits.createDeployment({ auditId: "a1", runId: "run-1", baseCommit: h.base, commit: h.commit, phase: "reverting", liveBefore: h.base, preSitemap: [] }, new Date());
    await h.make().resume();
    expect(git(h.repo.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("audit: revert"))).toHaveLength(1);
    expect((await h.audits.deploymentsFor("a1"))[0]).toMatchObject({ phase: "revert_live_ok", revertCommit: r.ok ? r.sha : "" });
  });

  it("the health report given to the post-deploy check carries the pre-deploy sitemap", async () => {
    const h = await setup();
    const seen: Array<readonly string[] | undefined> = [];
    h.health.check = async (o): Promise<HealthReport> => {
      seen.push(o?.preSitemap);
      return { ...healthy(), sitemapUrls: ["https://openai.com.tr/", "https://openai.com.tr/openai/"] };
    };
    await h.ctl.deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(seen).toEqual([undefined, ["https://openai.com.tr/", "https://openai.com.tr/openai/"]]);
  });
});
