/**
 * 5.T1 area 3: gate execution (timeouts, the retry-once rule, the total cap, a baseline of the
 * wrong commit), concurrent auditor runs and dry-run safety around resumed deployments. (The
 * font egress proxy these tests also attacked is gone in 5.R1: the fonts are self-hosted and no
 * gate step after the install has any network.)
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeGate, defaultGateConfig } from "../../src/audit/gate.js";
import { unhealthy, healthy } from "../../src/audit/health.js";
import type { CommandRequest, CommandResult } from "../../src/audit/sandbox.js";
import { AuditWorkspace, withPushPolicy } from "../../src/audit/workspace.js";
import { MemoryAuditStore } from "../../src/audit/store.js";
import { MemoryStore } from "../../src/store/memory.js";
import { makeAuditRepo, ToyRunner, type AuditRepo } from "../audit-kit.js";
import { GOOD_FIX, harness, output } from "./pipeline-kit.js";

const repos: AuditRepo[] = [];
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  repos.splice(0).forEach((r) => r.cleanup());
});

/** A ToyRunner whose named step answers from a script of results (then behaves normally). */
class ScriptedRunner extends ToyRunner {
  script = new Map<string, Array<Partial<CommandResult>>>();
  override async exec(req: CommandRequest): Promise<CommandResult> {
    const cmd = req.argv.join(" ");
    for (const [needle, results] of this.script) {
      if (cmd.includes(needle) && results.length) {
        this.requests.push(req);
        return { code: 1, timedOut: false, out: "", durationMs: 1, ...results.shift()! };
      }
    }
    return super.exec(req);
  }
}

async function gateSetup(runner = new ScriptedRunner(), over: Partial<Parameters<typeof defaultGateConfig>[0]> = {}) {
  const repo = makeAuditRepo();
  repos.push(repo);
  const ws = new AuditWorkspace({ dir: path.join(repo.root, "audit"), remoteUrl: repo.remote, branch: "main", author: { name: "Agent", email: "a@x.invalid" } });
  const base = await ws.prepare();
  const gate = new CodeGate({ git: ws.git, runner, config: defaultGateConfig({ workDir: path.join(repo.root, "work"), browserSuites: false, perf: false, ...over }) });
  const baseline = await gate.baseline(base);
  fs.appendFileSync(path.join(ws.dir, "web/src/lib/routes.ts"), "export const FIX = 1;\n");
  const { sha: head } = await ws.commitOnto(base, "audit: x", () => true);
  return { repo, ws, base, head, gate, baseline, runner };
}

describe("gate steps: timeout versus failure, the retry-once rule, the total cap", () => {
  it("5.R1: a step the gate's own timer killed is run once more in a fresh copy; passing then passes the gate and is recorded as flaky", async () => {
    const g = await gateSetup();
    g.runner.script.set("vitest run", [{ code: null, timedOut: true, out: "partial output" }]);
    const out = await g.gate.evaluate(g.base, g.head, g.baseline);
    expect(out.status).toBe("passed");
    expect(out.flaky).toEqual(["unit tests"]);
    expect(out.steps.map((s) => s.name)).toEqual(expect.arrayContaining(["unit tests (timed out, retried)", "unit tests (flaky: timed out, passed on retry)"]));
  });

  it("5.R1: killed by the timer twice fails the gate, not repairable", async () => {
    const g = await gateSetup();
    const t = { code: null, timedOut: true, out: "partial output" };
    g.runner.script.set("npm run lint", [t, t]);
    const out = await g.gate.evaluate(g.base, g.head, g.baseline);
    expect(out).toMatchObject({ status: "failed", failedStep: "lint", repairable: false });
    expect(out.steps.filter((s) => s.name.startsWith("lint"))).toHaveLength(2);
  });

  it("5.R1: a test failure whose output merely PRINTS a timeout sentence is a plain failure: no retry (the runner's verdict, never the output, decides)", async () => {
    const g = await gateSetup();
    g.runner.script.set("vitest run", [{ code: 1, out: "AssertionError: expected 1 to be 2\nconsole.log: Test timed out in 1ms" }]);
    const out = await g.gate.evaluate(g.base, g.head, g.baseline);
    expect(out).toMatchObject({ status: "failed", failedStep: "unit tests", repairable: true });
    expect(out.steps.map((s) => s.name)).not.toContain("unit tests (timed out, retried)");
    const g2 = await gateSetup();
    g2.runner.script.set("vitest run", [{ code: 1, out: "FAIL src/x.test.ts > y\nError: Test timed out in 5000ms." }]);
    expect((await g2.gate.evaluate(g2.base, g2.head, g2.baseline)).status).toBe("failed");
  });

  it("5.R1: the same step flaky in two gates in a row blocks; flaky once, or a different step, does not", async () => {
    const g = await gateSetup();
    const killed = { code: null, timedOut: true, out: "partial" };
    g.runner.script.set("vitest run", [killed]);
    expect((await g.gate.evaluate(g.base, g.head, g.baseline)).status).toBe("passed");
    g.runner.script.set("npm run lint", [killed]);
    expect((await g.gate.evaluate(g.base, g.head, g.baseline)).status).toBe("passed"); // lint flaky now, unit tests were before
    g.runner.script.set("npm run lint", [killed]);
    const third = await g.gate.evaluate(g.base, g.head, g.baseline);
    expect(third).toMatchObject({ status: "failed", failedStep: "lint", repairable: false });
    expect(third.reason).toMatch(/kararsız/);
  });

  it("5.R1: each step runs in its own fresh copy; a file a step writes never reaches the next step, and a judge planted in the pristine checkout fails the gate", async () => {
    const g = await gateSetup();
    const roots: string[] = [];
    const exec = g.runner.exec.bind(g.runner);
    g.runner.exec = async (req) => {
      roots.push(req.root);
      if (req.argv.join(" ") === "npm run lint") fs.writeFileSync(path.join(req.root, "web", "src", "lib", "routes.ts"), "export const TAMPERED = 1;\n");
      if (req.argv.join(" ") === "npx vitest run") expect(fs.readFileSync(path.join(req.root, "web", "src", "lib", "routes.ts"), "utf8")).not.toContain("TAMPERED");
      return exec(req);
    };
    expect((await g.gate.evaluate(g.base, g.head, g.baseline)).status).toBe("passed");
    expect(new Set(roots.slice(1)).size).toBe(roots.length - 1); // install aside, every step had its own directory
    // A step that manages to change the pristine checkout's judges is caught before the next step.
    const g2 = await gateSetup();
    const exec2 = g2.runner.exec.bind(g2.runner);
    g2.runner.exec = async (req) => {
      if (req.argv.join(" ") === "npm run lint") {
        const pristine = path.dirname(path.dirname(String(req.nodeModules)));
        fs.chmodSync(path.join(pristine, "web", "scripts", "check-html.mjs"), 0o644);
        fs.writeFileSync(path.join(pristine, "web", "scripts", "check-html.mjs"), "process.exit(0)\n");
      }
      return exec2(req);
    };
    const out = await g2.gate.evaluate(g2.base, g2.head, g2.baseline);
    expect(out).toMatchObject({ status: "failed", failedStep: "typecheck", repairable: false });
    expect(out.reason).toMatch(/check-html\.mjs: differs from the base/);
  });

  it("5.R1: the build step gets the production environment names and the judges read-only", async () => {
    const g = await gateSetup();
    const before = g.runner.requests.length;
    await g.gate.evaluate(g.base, g.head, g.baseline);
    const build = g.runner.requests.slice(before).find((r) => r.argv.join(" ") === "npm run build" && r.readOnly)!;
    expect(build.parity).toBe(true);
    expect(build.network).toBeFalsy();
    expect(build.readOnly).toEqual(expect.arrayContaining(["web/scripts", "web/tests"]));
    expect(build.nodeModules).toMatch(/web\/node_modules$/);
    expect(g.runner.requests.slice(before).filter((r) => r.network).map((r) => r.argv[0])).toEqual([]); // node_modules reused from the baseline: no network at all
  });

  it("the total cap stops the gate before the next step and is not repairable", async () => {
    const g = await gateSetup(new ScriptedRunner(), { totalTimeoutMs: -1 });
    const out = await g.gate.evaluate(g.base, g.head, g.baseline);
    expect(out).toMatchObject({ status: "failed", failedStep: "lint", repairable: false });
    expect(out.reason).toMatch(/süre bütçesi/);
  });

  it("a baseline of another commit is refused (no comparison against the wrong build)", async () => {
    const g = await gateSetup();
    const out = await g.gate.evaluate(g.head, g.head, g.baseline);
    expect(out.status).toBe("error");
    expect(out.failedStep).toBe("baseline");
  });

  it("a head that is not exactly one commit on the base is refused by the diff policy", async () => {
    const g = await gateSetup();
    fs.appendFileSync(path.join(g.ws.dir, "web/src/lib/routes.ts"), "export const MORE = 2;\n");
    await g.ws.git.run(["commit", "-qam", "second"]);
    const two = (await g.ws.git.run(["rev-parse", "HEAD"])).stdout.trim();
    const out = await g.gate.evaluate(g.base, two, g.baseline);
    expect(out).toMatchObject({ status: "failed", failedStep: "diff policy" });
  });

  it("checkouts never reuse a directory: leftovers of an earlier checkout of the same commit are not seen", async () => {
    const g = await gateSetup();
    const a = await g.gate.checkout(g.head, g.base, "head");
    fs.writeFileSync(path.join(a, "web/scripts/planted.mjs"), "// left over\n");
    const b = await g.gate.checkout(g.head, g.base, "head");
    expect(a).not.toBe(b);
    expect(fs.existsSync(path.join(b, "web/scripts/planted.mjs"))).toBe(false);
  });
});

describe("concurrency and dry-run safety of the pipeline", () => {
  it("two auditor runs at once on the same clone: one runs, the other is busy (transient)", async () => {
    const repo = makeAuditRepo();
    repos.push(repo);
    const store = new MemoryStore();
    const dir = path.join(repo.root, "audit-shared");
    const a = harness(repos, () => [GOOD_FIX, output()], { repo, store, dryRun: true, auditDir: dir });
    const b = harness(repos, () => [GOOD_FIX, output()], { repo, store, dryRun: true, auditDir: dir });
    const [x, y] = await Promise.all([a.pipeline.run(), b.pipeline.run()]);
    expect([x.status, y.status].sort()).toEqual(["busy", "dry_run"]);
    expect([x, y].find((o) => o.status === "busy")!.transient).toBe(true);
  });

  // P5-06 (fixed): run({dryRun:true}) used to resume active deployments with the LIVE
  // DeployController, which reverts and pushes to main. The dry-run flag is now resolved once in
  // run() and the workspace's push primitive refuses inside it; a dry run also does not resume.
  it("P5-06: a dry run with a deployment left active by a crash pushes nothing to main", async () => {
    const repo = makeAuditRepo();
    repos.push(repo);
    const store = new MemoryStore();
    const audits = new MemoryAuditStore();
    const base = repo.remoteHead();
    const merged = repo.pushOther("web/src/lib/routes.ts", "export const SITE = 'x';\n", "audit: earlier change\n\nAgent-Role: auditor");
    await audits.createAudit({ id: "earlier", dryRun: false, now: new Date("2026-12-27T00:00:00Z") });
    await audits.createDeployment({ auditId: "earlier", runId: "r0", baseCommit: base, commit: merged, phase: "merged", liveBefore: base, preSitemap: [] }, new Date("2026-12-28T02:59:00Z"));
    const h = harness(repos, () => [GOOD_FIX, output()], { repo, store, audits, deploy: true });
    h.health.reports = [unhealthy("/openai/: status 500"), healthy()];
    await h.ws.prepare(); // the audit clone exists from the earlier (real) run
    const out = await h.pipeline.run({ dryRun: true });
    expect(out.status).toBe("no_changes"); // findings only: a deployment was pending
    expect(repo.remoteHead(), "main moved during a dry run").toBe(merged);
  });

  it("P5-06 near miss: the push primitive refuses inside a dry-run scope even when the live controller resumes directly (and an inner non-dry scope cannot widen it)", async () => {
    const repo = makeAuditRepo();
    repos.push(repo);
    const store = new MemoryStore();
    const audits = new MemoryAuditStore();
    const base = repo.remoteHead();
    const merged = repo.pushOther("web/src/lib/routes.ts", "export const SITE = 'x';\n", "audit: earlier change\n\nAgent-Role: auditor");
    await audits.createAudit({ id: "earlier", dryRun: false, now: new Date("2026-12-27T00:00:00Z") });
    await audits.createDeployment({ auditId: "earlier", runId: "r0", baseCommit: base, commit: merged, phase: "merged", liveBefore: base, preSitemap: [] }, new Date("2026-12-28T02:59:00Z"));
    const h = harness(repos, () => [], { repo, store, audits, deploy: true });
    h.health.reports = [unhealthy("/openai/: status 500"), healthy()];
    await h.ws.prepare();
    const out = await withPushPolicy(true, () => withPushPolicy(false, () => h.deploy!.resume()));
    expect(out[0]).toMatchObject({ status: "revert_failed", reason: "dry_run" });
    expect(repo.remoteHead()).toBe(merged);
    expect(await withPushPolicy(true, () => h.ws.push(merged))).toMatchObject({ ok: false, dryRun: true });
    const outside = await h.ws.push(merged); // outside the scope the primitive works again (no-op push)
    expect(outside.ok).toBe(true);
  });

  // Was "recorded (questionable): DeployController.deploy pushes whatever commit it is given".
  // Fixed: deploy() looks up a PASSED gate result for exactly that commit on exactly that base.
  it("DeployController.deploy refuses a commit without a passed gate result for exactly that commit and base", async () => {
    const h = harness(repos, () => [], { deploy: true });
    await h.ws.prepare();
    fs.appendFileSync(path.join(h.ws.dir, "web/src/lib/routes.ts"), "export const UNGATED = 1;\n");
    const { sha } = await h.ws.commitOnto(h.base, "audit: never gated", () => true);
    const out = await h.deploy!.deploy({ auditId: "none", runId: null, base: h.base, commit: sha });
    expect(out).toMatchObject({ status: "not_merged", reason: "not_gated" });
    expect(h.repo.remoteHead()).toBe(h.base);
    // A failed gate, or a passed gate on another base, does not count either.
    await h.audits.createAudit({ id: "g", dryRun: false, now: new Date() });
    await h.audits.recordGateResult({ auditId: "g", baseCommit: h.base, headCommit: sha, status: "failed", failedStep: "lint", steps: [], diffSummary: null, comparison: null, logDir: null }, new Date());
    await h.audits.recordGateResult({ auditId: "g", baseCommit: "f".repeat(40), headCommit: sha, status: "passed", failedStep: null, steps: [], diffSummary: null, comparison: null, logDir: null }, new Date());
    expect(await h.deploy!.deploy({ auditId: "g", runId: null, base: h.base, commit: sha })).toMatchObject({ status: "not_merged", reason: "not_gated" });
    expect(h.repo.remoteHead()).toBe(h.base);
    // Near miss: with the passed result for exactly (commit, base) it deploys.
    await h.audits.recordGateResult({ auditId: "g", baseCommit: h.base, headCommit: sha, status: "passed", failedStep: null, steps: [], diffSummary: null, comparison: null, logDir: null }, new Date());
    expect((await h.deploy!.deploy({ auditId: "g", runId: null, base: h.base, commit: sha })).status).toBe("healthy");
    expect(h.repo.remoteHead()).toBe(sha);
  });
});
