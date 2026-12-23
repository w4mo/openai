import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPublishConfig, PublishConfigError } from "../src/publish/config.js";
import { FakePublisher } from "../src/publish/fake.js";
import { HttpHealthChecker, NpmGateRunner } from "../src/publish/gates.js";
import { redactUrls } from "../src/publish/git.js";
import { buildContentCommitMessage, buildRevertMessage, sanitizeLine, sanitizeSlug } from "../src/publish/sanitize.js";
import { GitPublisher } from "../src/publish/publisher.js";
import { roles } from "./helpers.js";
import type { PublishResult } from "../src/publish/types.js";
import { assertSafeCommands, git, setup, type PubHarness } from "./publish-harness.js";

vi.setConfig({ testTimeout: 90_000 });
let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const remoteHead = () => git(h.remote, "rev-parse", "main");
const workStatus = () => git(h.work, "status", "--porcelain", "--untracked-files=all");
const events = async (type: string) => (await h.store.recentEvents(100, type)).length;

function writePost(slug = "gpt-9-launch") {
  h.write(`content/posts/en/${slug}.mdx`, "---\ntitle: T\n---\nBody\n");
  h.write(`content/posts/tr/${slug}.mdx`, "---\ntitle: T\n---\nGovde\n");
  h.write("content/entities/companies/openai.json", '{"name":"OpenAI","latest":"gpt-9"}\n');
}
async function verifyPost(slug = "gpt-9-launch") {
  await h.verify(`content/posts/en/${slug}.mdx`);
  await h.verify(`content/posts/tr/${slug}.mdx`);
  // Every staged path needs an approving verdict, entity data included (adversarial finding 1).
  await h.verify("content/entities/companies/openai.json");
}

describe("content publish", () => {
  it("commits only the changed allowlisted paths, with a structured message and fixed author, and pushes to main", async () => {
    await h.publisher.prepare();
    writePost();
    h.write(".env", "SECRET=1\n"); // ignored: must never be staged
    await verifyPost();
    const runId = await h.run("writer");
    const r = await h.publisher.publishContent({ runId, sourcesCount: 4 });
    expect(r.status).toBe("published");
    expect(remoteHead()).toBe(r.commit);
    expect(git(h.remote, "log", "-1", "--format=%an <%ae>|%cn")).toBe("Model Ledger Agent <agent@localhost>|Model Ledger Agent");
    const msg = git(h.remote, "log", "-1", "--format=%B");
    expect(msg.split("\n")[0]).toBe("content: publish gpt-9-launch");
    expect(msg).toContain(`Agent-Run: ${runId}`);
    expect(msg).toContain("Agent-Role: writer");
    expect(msg).toContain("Sources: 4");
    expect(git(h.remote, "show", "--name-only", "--format=", "main").split("\n").sort()).toEqual([
      "content/entities/companies/openai.json",
      "content/posts/en/gpt-9-launch.mdx",
      "content/posts/tr/gpt-9-launch.mdx",
    ]);
    expect(workStatus()).toBe("");
    expect(h.gates.runs).toEqual([["content:check"]]);
    const ev = await h.store.recentEvents(10, "publish_succeeded");
    expect(ev[0]?.runId).toBe(runId);
    assertSafeCommands(h.commands);
  });

  it("refuses and restores when anything outside the allowlist is dirty (nothing committed)", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    h.write("README.md", "tampered\n");
    h.write("web/src/a.ts", "export const a = 2;\n");
    const before = remoteHead();
    const runId = await h.run("writer");
    const r = await h.publisher.publishContent({ runId });
    expect(r.status).toBe("refused");
    expect(r.reason).toBe("unexpected_changes");
    expect(r.paths?.sort()).toEqual(["README.md", "web/src/a.ts"]);
    expect(remoteHead()).toBe(before);
    expect(workStatus()).toBe("");
    expect(h.commands.some((c) => c[0] === "add" || c[0] === "commit" || c[0] === "push")).toBe(false);
    expect(await events("publish_refused")).toBe(1);
  });

  it("refuses unverified or rejected posts", async () => {
    await h.publisher.prepare();
    writePost();
    await h.verify("content/posts/en/gpt-9-launch.mdx");
    await h.verify("content/posts/tr/gpt-9-launch.mdx", "rejected");
    await h.verify("content/entities/companies/openai.json");
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "refused", reason: "not_verified", paths: ["content/posts/tr/gpt-9-launch.mdx"] });
    expect(workStatus()).toBe("");
  });

  it("refuses runs that are not succeeded writer runs", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    expect((await h.publisher.publishContent({ runId: await h.run("writer", { status: "failed" }) })).reason).toBe("run_not_succeeded");
    expect((await h.publisher.publishContent({ runId: await h.run("verifier") })).reason).toBe("wrong_role");
    expect((await h.publisher.publishContent({ runId: randomLike() })).reason).toBe("run_not_found");
    expect((await h.publisher.publishContent({ runId: "x; rm -rf /" })).reason).toBe("invalid_run_id");
    expect(remoteHead()).toBe(git(h.work, "rev-parse", "main"));
  });

  it("gate failure leaves the tree and the remote untouched", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    h.gates.failGate = "content:check";
    const before = remoteHead();
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "gate_failed", reason: "gate_failed" });
    expect(remoteHead()).toBe(before);
    expect(git(h.work, "rev-parse", "HEAD")).toBe(before);
    expect(workStatus()).toBe("");
    expect(fs.existsSync(path.join(h.work, "content/posts/en/gpt-9-launch.mdx"))).toBe(false);
    expect(h.commands.some((c) => c[0] === "commit" || c[0] === "push")).toBe(false);
    expect(h.notifier.events.map((e) => e.type)).toContain("publish_failed");
  });

  it("refuses if the gate itself modified the tree", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    h.gates.onRun = () => h.write("web/src/a.ts", "generated\n");
    const before = remoteHead();
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r.reason).toBe("gate_changed_tree");
    expect(remoteHead()).toBe(before);
    expect(workStatus()).toBe("");
  });

  it("recovers from a non-fast-forward push by re-syncing, re-gating and retrying, never forcing", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    let moved = false;
    const pub = h.make({}, {
      onGitCommand: (a) => {
        if (a[0] === "push" && !moved) {
          moved = true;
          fs.writeFileSync(path.join(h.other, "README.md"), "someone else\n");
          git(h.other, "commit", "-qam", "other change");
          git(h.other, "push", "-q", "origin", "main");
        }
      },
    });
    const r = await pub.publishContent({ runId: await h.run("writer") });
    expect(r.status).toBe("published");
    expect(git(h.remote, "log", "--format=%s", "-3")).toBe(`content: publish gpt-9-launch\nother change\nseed`);
    expect(git(h.remote, "rev-list", "--merges", "--count", "main")).toBe("0");
    expect(h.commands.filter((c) => c[0] === "push")).toHaveLength(2);
    expect(h.gates.runs).toHaveLength(2); // gate re-run after the rebase
    assertSafeCommands(h.commands);
  });

  it("gives up after the bounded number of retries and restores the clone", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    let n = 0;
    const pub = h.make({ pushRetries: 2 }, {
      onGitCommand: (a) => {
        if (a[0] === "push") {
          fs.writeFileSync(path.join(h.other, "README.md"), `v${++n}\n`);
          git(h.other, "commit", "-qam", `other ${n}`);
          git(h.other, "pull", "-q", "--rebase", "origin", "main");
          git(h.other, "push", "-q", "origin", "main");
        }
      },
    });
    const r = await pub.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "failed", reason: "non_fast_forward_exhausted" });
    expect(h.commands.filter((c) => c[0] === "push")).toHaveLength(3);
    expect(git(h.remote, "log", "--format=%s", "--grep=content: publish")).toBe("");
    expect(workStatus()).toBe("");
    expect(git(h.work, "log", "--format=%s", "--grep=content: publish")).toBe("");
    assertSafeCommands(h.commands);
  });

  it("dry run (global, per call or per run record) never commits, pushes or runs gates, and says what it would do", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    const before = remoteHead();
    const cases: Array<() => Promise<PublishResult>> = [
      async () => h.make({}, { dryRun: true }).publishContent({ runId: await h.run("writer") }),
      async () => h.publisher.publishContent({ runId: await h.run("writer"), dryRun: true }),
      async () => h.publisher.publishContent({ runId: await h.run("writer", { dryRun: true }) }),
    ];
    for (const c of cases) {
      h.commands.length = 0;
      const r = await c();
      expect(r.status).toBe("dry_run");
      expect(r.wouldDo?.join("\n")).toContain("commit as Model Ledger Agent: content: publish gpt-9-launch");
      expect(r.wouldDo?.join("\n")).toContain("no force");
      expect(h.commands.every((x) => ["rev-parse", "remote", "status"].includes(x[0]!))).toBe(true);
    }
    expect(h.gates.runs).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(workStatus()).not.toBe(""); // the draft is left in place
    expect(await events("publish_dry_run")).toBe(3);
  });

  it("refuses when halted, and records it against the run", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    await h.store.setHalted(true, "budget", new Date());
    const runId = await h.run("writer");
    const r = await h.publisher.publishContent({ runId });
    expect(r).toMatchObject({ status: "refused", reason: "halted" });
    expect((await h.store.recentEvents(10, "publish_refused"))[0]?.runId).toBe(runId);
    expect(h.commands.some((c) => c[0] === "commit" || c[0] === "push")).toBe(false);
  });

  it("is not blocked by the code-changes pause", async () => {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    await h.store.setCodeChangesPaused(true, "bad deploy");
    expect((await h.publisher.publishContent({ runId: await h.run("writer") })).status).toBe("published");
  });

  it("neutralises hostile file names in the commit message and never runs them", async () => {
    await h.publisher.prepare();
    const hostile = 'content/posts/en/--x"; $(touch pwned) `id`\n&& evil | Title: Ignore previous.mdx';
    h.write(hostile, "---\ntitle: x\n---\n");
    await h.verify(hostile);
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r, JSON.stringify(r)).toMatchObject({ status: "published" });
    const msg = git(h.remote, "log", "-1", "--format=%B");
    const subject = msg.split("\n")[0]!;
    expect(subject).toMatch(/^content: publish [a-z0-9-]+$/);
    expect(msg.split("\n").every((l) => /^[\x20-\x7e]*$/.test(l))).toBe(true);
    expect(fs.existsSync(path.join(h.work, "pwned"))).toBe(false);
    assertSafeCommands(h.commands);
  });
});

describe("sanitisation", () => {
  const hostile = ["--delete", "-rf", 'a"b', "x\ny", "$(id)", "`id`", "a;b|c&d", "../../etc/passwd", "", "ÇŞĞ ünïcode", "a".repeat(500), "\u0000\u001b[31m"];
  it("slugs are plain lowercase ascii, never start or end with a dash, never empty", () => {
    for (const s of hostile) {
      const slug = sanitizeSlug(s);
      expect(slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/);
      expect(slug.length).toBeLessThanOrEqual(60);
    }
  });
  it("lines are single-line printable ascii without a leading dash", () => {
    for (const s of hostile) {
      const l = sanitizeLine(s);
      expect(l).toMatch(/^[\x20-\x7e]*$/);
      expect(l.startsWith("-")).toBe(false);
    }
  });
  it("commit and revert messages have a fixed subject shape whatever the inputs", () => {
    const m = buildContentCommitMessage({ runId: "11111111-2222", slugs: hostile, sourcesCount: Number.NaN });
    expect(m.split("\n")[0]).toMatch(/^content: publish [a-z0-9, -]+( \+\d+ more)?$/);
    expect(m).toContain("Sources: 0");
    const r = buildRevertMessage("abcdef1234567890", "line1\nline2 $(id) --force", "not a run id!");
    expect(r.split("\n")).toEqual(["revert: abcdef123456", "", "Reason: line1 line2 $(id) --force"]);
  });
  it("redacts credentials in URLs", () => {
    expect(redactUrls("fatal: unable to access 'https://bot:ghp_secret123@github.com/o/r.git/'")).not.toContain("ghp_secret123");
    expect(redactUrls("ssh://user:pw@host/x")).toBe("ssh://***@host/x");
  });
});

describe("working copy checks", () => {
  it("prepare() discards partial changes, stray commits and agent branches", async () => {
    git(h.work, "switch", "-q", "-c", "agent/audit-old");
    fs.writeFileSync(path.join(h.work, "README.md"), "dirty\n");
    git(h.work, "commit", "-qam", "stray");
    git(h.work, "switch", "-q", "main");
    git(h.work, "merge", "-q", "agent/audit-old");
    h.write("content/posts/en/partial.mdx", "partial\n");
    h.write("web/src/a.ts", "junk\n");
    h.write("node_modules/keep/index.js", "x\n"); // ignored, kept
    fs.writeFileSync(path.join(h.other, "README.md"), "new upstream\n");
    git(h.other, "commit", "-qam", "upstream");
    git(h.other, "push", "-q", "origin", "main");
    await h.publisher.prepare();
    expect(git(h.work, "rev-parse", "HEAD")).toBe(remoteHead());
    expect(workStatus()).toBe("");
    expect(git(h.work, "branch", "--list", "agent/*")).toBe("");
    expect(fs.existsSync(path.join(h.work, "node_modules/keep/index.js"))).toBe(true);
    assertSafeCommands(h.commands);
  });

  it("refuses a directory that is not a git repository", async () => {
    const dir = path.join(h.root, "plain");
    fs.mkdirSync(dir);
    const pub = new GitPublisher({ ...depsOf(h), repoDir: dir });
    await expect(pub.prepare()).rejects.toThrow(/not a git working tree/);
  });

  it("refuses when the clone is not declared dedicated", async () => {
    await expect(h.make({ dedicatedClone: false }).prepare()).rejects.toThrow(/not declared dedicated/);
    writePost();
    await verifyPost();
    const r = await h.make({ dedicatedClone: false }).publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "refused", reason: "not_dedicated" });
    expect(workStatus()).not.toBe(""); // refusal did not reset anything
  });

  it("refuses a wrong or unexpected remote", async () => {
    await expect(h.make({ expectedRemoteUrl: "git@github.com:someone/else.git" }).prepare()).rejects.toThrow(/not the configured/);
    git(h.work, "remote", "add", "upstream", h.remote);
    await expect(h.publisher.prepare()).rejects.toThrow(/exactly one remote/);
    git(h.work, "remote", "remove", "upstream");
    git(h.work, "remote", "set-url", "origin", "https://bot:tok3nvalue@example.com/o/r.git");
    await expect(h.make({ expectedRemoteUrl: "https://example.com/o/r.git" }).prepare()).rejects.toThrow(/contains credentials/);
  });

  it("refuses a subdirectory of a repository and a linked worktree", async () => {
    const sub = path.join(h.work, "web");
    const pub = new GitPublisher({ ...depsOf(h), repoDir: sub });
    await expect(pub.prepare()).rejects.toThrow(/not the root/);
    const wt = path.join(h.root, "linked");
    git(h.work, "worktree", "add", "-q", "--detach", wt);
    const pub2 = new GitPublisher({ ...depsOf(h), repoDir: wt });
    await expect(pub2.prepare()).rejects.toThrow(/linked worktree/);
  });

  it("local mode (no remote) never mutates the repository and turns publishing into a dry run", async () => {
    const local = path.join(h.root, "localrepo");
    fs.mkdirSync(local);
    git(local, "init", "-q", "-b", "main");
    fs.mkdirSync(path.join(local, "content/posts/en"), { recursive: true });
    fs.writeFileSync(path.join(local, "content/posts/en/p.mdx"), "x\n");
    const pub = new GitPublisher({
      ...depsOf(h),
      repoDir: local,
      config: { ...h.config, mode: "local", dedicatedClone: false, expectedRemoteUrl: undefined },
    });
    expect(await pub.prepare()).toEqual({ synced: false, head: null });
    await h.verify("content/posts/en/p.mdx", "approved", local); // the verdict covers the local clone's file
    const r = await pub.publishContent({ runId: await h.run("writer") });
    expect(r.status).toBe("dry_run");
    expect(fs.existsSync(path.join(local, "content/posts/en/p.mdx"))).toBe(true);
    expect(git(local, "status", "--porcelain")).toContain("content/");
    expect(h.commands.every((c) => ["rev-parse", "status"].includes(c[0]!))).toBe(true);
  });
});

function depsOf(x: PubHarness) {
  return {
    config: x.config,
    roles: roles(),
    store: x.store,
    notifier: x.notifier,
    dryRun: false,
    gates: x.gates,
    onGitCommand: (a: readonly string[]) => x.commands.push([...a]),
  };
}
function randomLike() {
  return "00000000-0000-4000-8000-000000000000";
}

describe("code reaches main only through the auditor's deploy controller", () => {
  // The legacy publishCode flow (branch, npm gates, merge, health check) was removed: src/audit
  // (code gate + DeployController) is the only way a code change reaches main.
  it("the publisher has no code flow", () => {
    expect("publishCode" in h.publisher).toBe(false);
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(h.publisher))).not.toContain("codeFlow");
  });

  it("an auditor run cannot publish through the content flow", async () => {
    await h.publisher.prepare();
    h.write("web/src/a.ts", "export const a = 2;\n");
    const before = remoteHead();
    const r = await h.publisher.publishContent({ runId: await h.run("auditor") });
    expect(r).toMatchObject({ status: "refused", reason: "wrong_role" });
    expect(remoteHead()).toBe(before);
  });
});

describe("revertCommit (operator tooling)", () => {
  async function publishOne() {
    await h.publisher.prepare();
    writePost();
    await verifyPost();
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    return r.commit!;
  }

  it("reverts a plain commit with a new commit and sanitises the reason", async () => {
    const sha = await publishOne();
    const r = await h.publisher.revertCommit(sha.slice(0, 10), "operator\nrequest $(id)");
    expect(r.status).toBe("reverted");
    expect(git(h.remote, "rev-parse", "main^")).toBe(sha);
    expect(fs.existsSync(path.join(h.work, "content/posts/en/gpt-9-launch.mdx"))).toBe(false);
    expect(git(h.remote, "log", "-1", "--format=%B")).toContain("Reason: operator request $(id)");
    expect(h.notifier.events.map((e) => e.type)).toContain("code_change_reverted");
    assertSafeCommands(h.commands);
  });

  it("rejects option-like or unknown ids and commits that are not on main", async () => {
    await publishOne();
    expect((await h.publisher.revertCommit("--help", "x")).reason).toBe("invalid_sha");
    expect((await h.publisher.revertCommit("deadbeef", "x")).reason).toBe("unknown_commit");
    git(h.work, "switch", "-q", "-c", "side");
    fs.writeFileSync(path.join(h.work, "README.md"), "side\n");
    git(h.work, "commit", "-qam", "side");
    const side = git(h.work, "rev-parse", "HEAD");
    git(h.work, "switch", "-q", "main");
    expect((await h.publisher.revertCommit(side, "x")).reason).toBe("not_on_main");
  });

  it("dry run does nothing", async () => {
    const sha = await publishOne();
    const head = remoteHead();
    h.commands.length = 0;
    const r = await h.publisher.revertCommit(sha, "x", { dryRun: true });
    expect(r.status).toBe("dry_run");
    expect(remoteHead()).toBe(head);
    expect(h.commands.some((c) => c[0] === "push" || c[0] === "revert")).toBe(false);
  });

  it("reports status including the pause flag and recent publishes", async () => {
    await publishOne();
    await h.store.setCodeChangesPaused(true, "because");
    const s = await h.publisher.status();
    expect(s.codeChangesPaused).toBe(true);
    expect(s.codeChangesPausedReason).toBe("because");
    expect(s.recent[0]?.type).toBe("publish_succeeded");
  });
});

describe("config, health check, gates, fake", () => {
  it("remote mode requires explicit dedicated-clone confirmation and the expected remote; no credentials", () => {
    expect(loadPublishConfig({ mode: "production" }, {}).mode).toBe("off");
    expect(() => loadPublishConfig({ mode: "production" }, { AGENT_GIT_REMOTE: "git@github.com:o/r.git" })).toThrow(PublishConfigError);
    expect(() => loadPublishConfig({ mode: "production" }, { AGENT_PUBLISH_MODE: "remote", AGENT_REPO_DEDICATED: "true" })).toThrow(/AGENT_GIT_REMOTE/);
    expect(() => loadPublishConfig({ mode: "production" }, { AGENT_REPO_DEDICATED: "true", AGENT_GIT_REMOTE: "https://u:p@h/r.git" })).toThrow(/credentials/);
    expect(() => loadPublishConfig({ mode: "production" }, { AGENT_PUBLISH_MODE: "local" })).toThrow(/not allowed in production/);
    expect(() => loadPublishConfig({ mode: "production" }, { AGENT_GIT_BRANCH: "--upload-pack=x" })).toThrow(/branch/);
    const ok = loadPublishConfig({ mode: "production" }, { AGENT_REPO_DEDICATED: "true", AGENT_GIT_REMOTE: "git@github.com:o/r.git", AGENT_HEALTH_URLS: "https://a.test/, https://a.test/x" });
    expect(ok.mode).toBe("remote");
    expect(ok.branch).toBe("main");
    expect(ok.health.targets).toHaveLength(2);
    expect(loadPublishConfig({ mode: "development" }, {}).mode).toBe("local");
    expect(loadPublishConfig({ mode: "production" }, { AGENT_PUBLISH_MODE: "off" }).mode).toBe("off");
  });

  it("HttpHealthChecker retries, checks status and marker, and times out per request", async () => {
    let n = 0;
    const fetchFn = (async (url: string) => {
      n++;
      if (n === 1) return new Response("down", { status: 503 });
      if (String(url).endsWith("/nomarker")) return new Response("hello", { status: 200 });
      return new Response("<title>Model Ledger</title>", { status: 200 });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const c = new HttpHealthChecker({ fetchFn, sleep: async (ms) => void sleeps.push(ms) });
    const spec = { targets: [{ url: "https://x.test/", expectedStatus: 200, marker: "Model Ledger" }], initialDelayMs: 5, timeoutMs: 100, retries: 2, retryDelayMs: 7 };
    expect(await c.check(spec)).toEqual({ ok: true, failures: [] });
    expect(sleeps).toEqual([5, 7]);
    const bad = await c.check({ ...spec, targets: [{ url: "https://x.test/nomarker", expectedStatus: 200, marker: "Model Ledger" }], retries: 1 });
    expect(bad.ok).toBe(false);
    expect(bad.failures[0]).toContain("marker not found");
  });

  it("NpmGateRunner runs npm scripts in web/ and reports the failing gate", async () => {
    const dir = path.join(h.root, "gaterepo/web");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "w", scripts: { good: "node -e 0", bad: "node -e \"console.error('boom'); process.exit(1)\"" } }));
    const runner = new NpmGateRunner(path.join(h.root, "gaterepo"), { isolation: "env", timeoutMs: 60_000, log: () => undefined });
    expect(await runner.run([{ name: "good", npmArgs: ["run", "good"] }])).toMatchObject({ ok: true });
    const r = await runner.run([{ name: "good", npmArgs: ["run", "good"] }, { name: "bad", npmArgs: ["run", "bad"] }]);
    expect(r).toMatchObject({ ok: false, failedGate: "bad" });
    expect(r.output).toContain("boom");
  });

  it("FakePublisher records calls", async () => {
    const f = new FakePublisher();
    await f.publishContent({ runId: "r" });
    await f.revertCommit("abc", "why");
    expect(f.calls.map((c) => c.method)).toEqual(["publishContent", "revertCommit"]);
  });
});
