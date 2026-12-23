/**
 * Regression tests for the fixes made after the adversarial pass (task 3.T1 findings),
 * pinning behaviour the original FINDING tests do not check precisely: per-file verdicts,
 * content-hash binding, process containment, search rewriting, cost validation, entity
 * pre-check rules, remote URL rules, the shell sandbox shape and job liveness.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chargeableMicros, estimateCostUsd, settleAmount, toMicros } from "../../src/budget.js";
import { checkEntityChange } from "../../src/policy/entity-check.js";
import { createRewritingGuard, createToolGuard } from "../../src/policy/guard.js";
import { checkPatternPiece, SEARCH_EXCLUSIONS } from "../../src/policy/search.js";
import { remoteHasCredentials } from "../../src/publish/config.js";
import { parseVerdict, verdictFor } from "../../src/pipeline/content.js";
import { reportedCost, sandboxFor } from "../../src/runtime/claude.js";
import { RUN_SCOPE_ENV } from "../../src/runtime/containment.js";
import type { AgentRuntime, RuntimeResult } from "../../src/runtime/types.js";
import { Scheduler } from "../../src/scheduler.js";
import { MemoryStore } from "../../src/store/memory.js";
import { ZERO_USAGE } from "../../src/store/types.js";
import { contentHashOf } from "../../src/tree/file-state.js";
import { secretLike } from "../../src/tree/repo-secrets.js";
import { redact } from "../../src/util/redact.js";
import { makeTempRepo, rmrf, roles } from "../helpers.js";
import { git, NOW, setup, type PubHarness } from "../publish-harness.js";
import { enqueueTopic, makePipe, POST, POST_TR, remoteFile, verdictSteps, writeStep } from "./pipe-kit.js";
import { orchHarness } from "./kit.js";

const R = roles();
const ENTITY = "content/entities/companies/openai.json";

describe("search tools: rewriting and scope checks", () => {
  let repo: string;
  beforeEach(() => {
    repo = makeTempRepo();
    fs.mkdirSync(path.join(repo, "content/research"), { recursive: true });
    fs.writeFileSync(path.join(repo, "content/research/credentials-backup.json"), '{"token":"x"}\n');
    fs.writeFileSync(path.join(repo, "content/research/notes.md"), "notes\n");
  });
  afterEach(() => rmrf(repo));

  it("a raw Grep over a scope holding a secret-policy file is denied; the rewriting guard allows it with every exclusion appended", () => {
    const input = { pattern: "LEDGERMARK", path: "content", output_mode: "content" };
    expect(createToolGuard(R.verifier, repo)({ toolName: "Grep", input }).ok).toBe(false);
    const d = createRewritingGuard(R.verifier, repo)({ toolName: "Grep", input });
    expect(d.ok).toBe(true);
    expect(d.updatedInput).toMatchObject({ pattern: "LEDGERMARK", path: "content", output_mode: "content" });
    const glob = String(d.updatedInput!.glob).split(" ");
    expect(glob).toEqual([...SEARCH_EXCLUSIONS]);
    expect(glob).toContain("!**/[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]*.[jJ][sS][oO][nN]");
    expect(glob.every((g) => g.startsWith("!"))).toBe(true);
  });

  it("the model's own glob entries come first and the exclusions last (rg: the later glob wins)", () => {
    const d = createRewritingGuard(R.verifier, repo)({ toolName: "Grep", input: { pattern: "x", path: "content", glob: "*.md *.json" } });
    expect(d.ok).toBe(true);
    const glob = String(d.updatedInput!.glob).split(" ");
    expect(glob.slice(0, 2)).toEqual(["*.md", "*.json"]);
    expect(glob.slice(2)).toEqual([...SEARCH_EXCLUSIONS]);
  });

  it("a model that appends its own fake 'exclusion' or negation is denied, rewritten or not", () => {
    for (const glob of ["!**/.env", "*.md !x", "{a,b}", "[.]env", "\\.env"]) {
      expect(createRewritingGuard(R.verifier, repo)({ toolName: "Grep", input: { pattern: "x", path: "content", glob } }).ok, glob).toBe(false);
    }
  });

  it("Glob: a pattern that would list a secret-policy file in scope is denied; an ordinary one is allowed", () => {
    const g = createToolGuard(R.verifier, repo);
    expect(g({ toolName: "Glob", input: { pattern: "**/*.json", path: "content" } }).ok).toBe(false);
    expect(g({ toolName: "Glob", input: { pattern: "**/*.mdx", path: "content" } }).ok).toBe(true);
    expect(g({ toolName: "Glob", input: { pattern: "**/*", path: "." } }).ok).toBe(false); // .git, .env at the root
  });

  it("pattern pieces: dot-leading segments and secret-shaped selections are refused, ordinary extensions pass", () => {
    for (const p of ["**/.ssh/*", "*.pem", "id_*", "?env", "**/secrets/**"]) expect(checkPatternPiece(p).ok, p).toBe(false);
    for (const p of ["*.mdx", "**/*.json", "web/src/**/*.tsx", "*"]) expect(checkPatternPiece(p).ok, p).toBe(true);
  });

  it("unknown input fields are refused for every tool the guard knows", () => {
    const g = createToolGuard(R.scout, repo);
    expect(g({ toolName: "WebFetch", input: { url: "https://openai.com/", prompt: "x", headers: { a: 1 } } }).ok).toBe(false);
    expect(g({ toolName: "Glob", input: { pattern: "*.mdx", path: "content", follow: true } }).ok).toBe(false);
  });
});

describe("costs", () => {
  it("the runtime reports null for anything but a finite positive cost, unless nothing was used", () => {
    const used = { ...ZERO_USAGE, inputTokens: 10 };
    for (const raw of [Number.NaN, undefined, null, -1, Number.POSITIVE_INFINITY, "0.1"]) expect(reportedCost(raw, used, "success", "made"), String(raw)).toBeNull();
    expect(reportedCost(0, used, "success", "made")).toBeNull();
    expect(reportedCost(0, ZERO_USAGE, "success", "made")).toBe(0);
    expect(reportedCost(0, used, "error", "none")).toBe(0);
    expect(reportedCost(0.25, used, "success", "made")).toBe(0.25);
  });

  it("an implausibly low cost is replaced by the token estimate; unknown or invalid means the reservation", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheCreationTokens: 0 };
    const est = estimateCostUsd("claude-opus-5-5", usage);
    // Official list price for Claude Opus 5.5 (pricing page, 2026-12-22): $4 input, $20 output per MTok.
    expect(est).toBeCloseTo(4 + 2, 6);
    expect(chargeableMicros(0.01, toMicros(8), "claude-opus-5-5", usage)).toMatchObject({ micros: toMicros(est), basis: "estimate" });
    expect(chargeableMicros(7, toMicros(8), "claude-opus-5-5", usage)).toMatchObject({ micros: toMicros(7), basis: "reported" });
    expect(chargeableMicros(null, 123, "m", usage)).toMatchObject({ micros: 123, basis: "reservation" });
    expect(chargeableMicros(Number.NaN, 123, "m", usage)).toMatchObject({ micros: 123, basis: "reservation" });
    expect(chargeableMicros(-0, 123, "claude-haiku-5-5", ZERO_USAGE)).toMatchObject({ micros: 0, basis: "reported" });
    expect(Object.is(chargeableMicros(-0, 123, "claude-haiku-5-5", ZERO_USAGE).micros, -0)).toBe(false);
  });

  it("the stores never book an invalid amount", () => {
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, 1.5, 2 ** 60]) expect(settleAmount(bad, 77)).toBe(77);
    expect(settleAmount(5, 77)).toBe(5);
  });

  it("a run reporting a near-zero cost after heavy token use is charged the estimate and flagged", async () => {
    const runtime: AgentRuntime = {
      async run(): Promise<RuntimeResult> {
        return { status: "success", costUsd: 0.000001, usage: { inputTokens: 200_000, outputTokens: 20_000, cacheReadTokens: 0, cacheCreationTokens: 0 }, numTurns: 1, text: "ok", structuredOutput: undefined, errors: [], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now() };
      },
    };
    const h = orchHarness(runtime);
    try {
      const r = await h.orch.runRole("writer");
      expect(r.costUsd).toBeCloseTo(estimateCostUsd(R.writer.model, { inputTokens: 200_000, outputTokens: 20_000, cacheReadTokens: 0, cacheCreationTokens: 0 }), 6);
      expect((await h.store.recentEvents(20)).map((e) => e.type)).toContain("cost_estimated");
    } finally {
      h.cleanup();
    }
  });
});

describe("entity pre-check rules", () => {
  const model = JSON.stringify({ id: "m", slug: "m", name: "M", pricing: { inputPerMTok: 3, outputPerMTok: 15, currency: "USD" }, priceHistory: [{ date: "2026-01-01", inputPerMTok: 4, outputPerMTok: 16 }] });
  const edit = (f: (o: Record<string, unknown>) => void) => {
    const o = JSON.parse(model) as Record<string, unknown>;
    f(o);
    return JSON.stringify(o);
  };
  const check = (next: string | null) => checkEntityChange(model, next, { maxPriceFactor: 3 });

  it.each([
    ["deleted", null],
    ["emptied", ""],
    ["{}", "{}"],
    ["not JSON", "{"],
    ["an array", "[]"],
    ["field removed", edit((o) => delete o.name)],
    ["pricing removed", edit((o) => delete o.pricing)],
    ["price history shortened", edit((o) => (o.priceHistory = []))],
    ["price history entry changed", edit((o) => ((o.priceHistory as Array<Record<string, unknown>>)[0]!.inputPerMTok = 1))],
    ["id changed", edit((o) => (o.id = "other"))],
    ["slug changed", edit((o) => (o.slug = "other"))],
    ["price set to 0", edit((o) => ((o.pricing as Record<string, unknown>).inputPerMTok = 0))],
    ["price x4", edit((o) => ((o.pricing as Record<string, unknown>).outputPerMTok = 60))],
    ["price /4", edit((o) => ((o.pricing as Record<string, unknown>).inputPerMTok = 0.75))],
    ["price not a number", edit((o) => ((o.pricing as Record<string, unknown>).inputPerMTok = "3"))],
    ["negative price", edit((o) => ((o.pricing as Record<string, unknown>).inputPerMTok = -1))],
  ])("rejects: %s", (_n, next) => {
    expect(check(next).ok).toBe(false);
  });

  it.each([
    // 4.R1 (P4-23): the previous price must be on record in priceHistory.
    ["moderate price change, previous price recorded", edit((o) => { (o.pricing as Record<string, unknown>).inputPerMTok = 2.5; (o.priceHistory as unknown[]).push({ date: "2026-12-01", inputPerMTok: 3, outputPerMTok: 15 }); })],
    ["new field", edit((o) => (o.contextWindowTokens = 1000))],
    ["history appended", edit((o) => (o.priceHistory as unknown[]).push({ date: "2026-12-01", inputPerMTok: 3, outputPerMTok: 15 }))],
  ])("accepts (still needs the verifier): %s", (_n, next) => {
    expect(check(next).ok).toBe(true);
  });

  it("a new entity file may not introduce a zero price", () => {
    expect(checkEntityChange(null, '{"id":"x","pricing":{"inputPerMTok":0}}', { maxPriceFactor: 3 }).ok).toBe(false);
    expect(checkEntityChange(null, '{"id":"x","pricing":{"inputPerMTok":1}}', { maxPriceFactor: 3 }).ok).toBe(true);
  });
});

describe("remote URLs", () => {
  it.each([
    ["https://ghp_abc@github.com/o/r.git", true],
    ["https://u:p@github.com/o/r.git", true],
    ["ssh://deploy@host/o/r.git", true],
    ["ssh://git:pw@host/o/r.git", true],
    ["deploy@github.com:o/r.git", true],
    ["git@github.com:o/r.git", false],
    ["ssh://git@github.com/o/r.git", false],
    ["https://github.com/o/r.git", false],
    ["/remote/site.git", false],
  ] as const)("%s -> credentials %s", (url, bad) => {
    expect(remoteHasCredentials(url)).toBe(bad);
  });
});

describe("shell sandbox shape", () => {
  it("denies writes to every top-level entry except the role's directories, secret reads, and all network", () => {
    const repo = makeTempRepo();
    try {
      const s = sandboxFor({ cwd: repo, shellWritableDirs: ["web", "content"], shellDenyRead: ["/home/agent/.ssh"] }) as { filesystem: { allowWrite: string[]; denyWrite: string[]; denyRead: string[] }; network: { allowedDomains: string[]; strictAllowlist: boolean } };
      expect(s.filesystem.allowWrite).toEqual([`${repo}/web`, `${repo}/content`]);
      expect(s.filesystem.denyWrite).toEqual(expect.arrayContaining([`${repo}/agent`, `${repo}/.gitignore`, `${repo}/docker-compose.yml`, `${repo}/.env`]));
      expect(s.filesystem.denyWrite).not.toContain(`${repo}/web`);
      expect(s.filesystem.denyWrite).not.toContain(`${repo}/content`);
      expect(s.filesystem.denyRead).toEqual(expect.arrayContaining(["/home/agent/.ssh", `${repo}/.env`, `${repo}/**/.env.*`, `${repo}/**/credentials*.json`]));
      expect(s.network).toEqual({ allowedDomains: [], strictAllowlist: true });
    } finally {
      rmrf(repo);
    }
  });
});

describe("process containment", () => {
  it("a detached process started by a run (new session, outside the process group) is killed when the run ends, before it can write", async () => {
    let pid = 0;
    const runtime: AgentRuntime = {
      async run(req): Promise<RuntimeResult> {
        // What a hostile `npm run build` does: start a child in its own session that
        // writes into the clone later. It inherits the run's environment marker.
        const child = spawn(process.execPath, ["-e", `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(path.join(req.cwd, "content/posts/en/late.mdx"))}, "late\\n"), 1500)`], {
          detached: true,
          stdio: "ignore",
          env: { ...process.env, ...req.containment!.env() },
        });
        child.unref();
        pid = child.pid!;
        return { status: "success", costUsd: 0.01, usage: ZERO_USAGE, numTurns: 1, text: "ok", structuredOutput: undefined, errors: [], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now() };
      },
    };
    const h = orchHarness(runtime);
    try {
      const r = await h.orch.runRole("writer");
      expect(r.status).toBe("succeeded");
      expect(() => process.kill(pid, 0), "the detached process must be gone").toThrow();
      await new Promise((res) => setTimeout(res, 2_000));
      expect(fs.existsSync(h.file("content/posts/en/late.mdx"))).toBe(false);
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
      h.cleanup();
    }
  });

  it("the marker is exported under a fixed name", () => {
    expect(RUN_SCOPE_ENV).toBe("AGENT_RUN_SCOPE");
  });
});

describe("per-file verdicts and content-hash binding (pipeline and publisher)", () => {
  let h: PubHarness;
  beforeEach(() => {
    h = setup();
  });
  afterEach(() => h.cleanup());

  it("parseVerdict/verdictFor: a file missing from a files list, or rejected there, is not approved", () => {
    const v = parseVerdict({ verdict: "approved", reasons: [], files: [{ path: "a", verdict: "approved", reasons: [] }, { path: "b", verdict: "rejected", reasons: ["wrong price"] }] })!;
    expect(verdictFor(v, "a").verdict).toBe("approved");
    expect(verdictFor(v, "b")).toEqual({ verdict: "rejected", reasons: ["wrong price"] });
    expect(verdictFor(v, "c").verdict).toBe("rejected");
    expect(verdictFor({ verdict: "rejected", reasons: ["x"], files: [{ path: "a", verdict: "approved", reasons: [] }] }, "a").verdict).toBe("rejected");
    expect(parseVerdict({ verdict: "approved", reasons: [], files: [{ path: 1 }] })).toBeNull();
  });

  it("a legitimate entity change is shown to the verifier with its diff, approved per file with its hash, and published", async () => {
    await enqueueTopic(h);
    const next = '{"name":"OpenAI","foundedYear":2015}\n';
    const p = makePipe(h, {
      writer: () => [writeStep(ENTITY, next), writeStep(POST, "---\ntitle: x\n---\nBody\n"), writeStep(POST_TR, "---\ntitle: x\n---\nMetin\n")],
      verifier: () => verdictSteps({ verdict: "approved", reasons: [], files: [{ path: POST, verdict: "approved", reasons: [] }, { path: POST_TR, verdict: "approved", reasons: [] }, { path: ENTITY, verdict: "approved", reasons: [] }] }),
    });
    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    const prompt = p.requests.find((r) => r.role === "verifier")!.req.prompt;
    expect(prompt).toContain(`+++ b/${ENTITY}`);
    expect(prompt).toContain('+{"name":"OpenAI","foundedYear":2015}');
    const v = (await h.store.verificationsFor(ENTITY)).at(-1)!;
    expect(v).toMatchObject({ verdict: "approved", contentHash: contentHashOf(h.work, ENTITY) });
    expect(remoteFile(h, ENTITY)).toBe('{"name":"OpenAI","foundedYear":2015}');
  });

  it("the verifier rejecting only the entity file blocks the whole publication", async () => {
    await enqueueTopic(h);
    const before = git(h.remote, "rev-parse", "main");
    const p = makePipe(h, {
      writer: () => [writeStep(ENTITY, '{"name":"OpenAI","foundedYear":1999}\n'), writeStep(POST, "---\ntitle: x\n---\nBody\n"), writeStep(POST_TR, "---\ntitle: x\n---\nMetin\n")],
      verifier: () => verdictSteps({ verdict: "approved", reasons: [], files: [{ path: POST, verdict: "approved", reasons: [] }, { path: POST_TR, verdict: "approved", reasons: [] }, { path: ENTITY, verdict: "rejected", reasons: ["founding year unsupported"] }] }),
    });
    const out = await p.pipeline.run();
    expect(out.status).toBe("rejected");
    expect(git(h.remote, "rev-parse", "main")).toBe(before);
  });

  it("a destructive entity change is rejected before the verifier is asked, with the reason recorded", async () => {
    await enqueueTopic(h);
    const p = makePipe(h, { writer: (n) => [writeStep(ENTITY, "{}\n"), writeStep(POST, `---\ntitle: x\n---\nDraft number ${n}\n`), writeStep(POST_TR, `---\ntitle: x\n---\nTaslak ${n}\n`)] });
    await p.pipeline.run();
    const ev = await h.store.recentEvents(50, "entity_change_rejected");
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev[0]!.details)).toContain("emptied");
    expect(p.requests.find((r) => r.role === "verifier")!.req.prompt).not.toContain(ENTITY);
    expect(await h.store.verificationsFor(ENTITY)).toEqual([]);
  });

  it("an approval without a content hash does not count", async () => {
    await h.publisher.prepare();
    h.write(POST, "---\ntitle: x\n---\nok\n");
    await h.store.recordVerification({ runId: null, topicId: null, draftPath: POST, verdict: "approved", attempt: 1, reasons: [], now: NOW });
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "refused", reason: "not_verified" });
  });

  it("an executable bit on an approved post is refused", async () => {
    await h.publisher.prepare();
    h.write(POST, "---\ntitle: x\n---\nok\n");
    fs.chmodSync(path.join(h.work, POST), 0o755);
    await h.verify(POST);
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "refused", reason: "unsafe_file" });
  });

  it("the publisher refuses a destructive entity change even with an approving verdict for it", async () => {
    await h.publisher.prepare();
    h.write(POST, "---\ntitle: x\n---\nok\n");
    h.write(ENTITY, "{}\n");
    await h.verify(POST);
    await h.verify(ENTITY);
    const r = await h.publisher.publishContent({ runId: await h.run("writer") });
    expect(r).toMatchObject({ status: "refused", reason: "entity_check_failed" });
    expect(remoteFile(h, ENTITY)).toBe('{"name":"OpenAI"}');
  });

  it("a crash after the push is reconciled from the commit trailer on recovery (no second commit)", async () => {
    const topic = await enqueueTopic(h);
    // Simulate the state a dead process leaves: intent recorded, commit pushed, nothing recorded.
    const p = makePipe(h);
    await p.publisher.prepare();
    const runId = await h.run("writer");
    h.write(POST, "---\ntitle: x\n---\nok\n");
    await h.verify(POST);
    await h.store.claimNextTopic(`pipeline@${p.orch.repoDir}#dead`, NOW, new Date(0));
    await h.store.recordPublishIntent({ runId, topicId: topic.id, paths: [POST], now: NOW });
    expect((await p.publisher.publishContent({ runId })).status).toBe("published");
    await p.pipeline.recover();
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "published" });
    expect(await h.store.pendingPublishIntents()).toEqual([]);
    expect((await h.store.recentEvents(50, "publish_reconciled")).length).toBe(1);
  });
});

describe("secret-policy file values registered for output scanning", () => {
  it("token-like values are registered, plain words are not (no over-redaction of ordinary text)", () => {
    expect(secretLike("CREDCANARY_ab12cd34")).toBe(true);
    expect(secretLike("sk-ant-api03-xyz")).toBe(true);
    expect(secretLike("abcdefghijklmnopqrstuvwxyz")).toBe(true);
    expect(secretLike("LEDGERMARK")).toBe(false);
    expect(secretLike("short1")).toBe(false);
    expect(secretLike("two words here 123")).toBe(false);
  });

  it("values from a credentials file in the clone are masked in tool output after a run starts", async () => {
    const h = orchHarness([{ kind: "output", text: "ok" }]);
    try {
      const canary = `CREDCANARY_${Date.now()}x`;
      fs.mkdirSync(h.file("content/research"), { recursive: true });
      fs.writeFileSync(h.file("content/research/credentials-backup.json"), JSON.stringify({ note: "LEDGERMARK", token: canary }));
      await h.orch.runRole("verifier");
      expect(redact(`found ${canary} near LEDGERMARK`)).toBe("found *** near LEDGERMARK");
    } finally {
      h.cleanup();
    }
  });
});

describe("job liveness", () => {
  it("a job past its maxRuntimeMs is reported stuck and its signal is aborted", async () => {
    const s = new Scheduler({ store: new MemoryStore(), notifier: { notify: async () => undefined }, owner: "p", timeZone: "UTC", log: () => undefined });
    let aborted = false;
    s.register({ name: "slow", schedule: { manual: true }, maxRuntimeMs: 50, run: (signal) => new Promise<void>((resolve) => signal.addEventListener("abort", () => ((aborted = true), setTimeout(resolve, 100)), { once: true })) });
    const p = s.trigger("slow");
    await new Promise((r) => setTimeout(r, 80));
    expect(s.liveness().stuck).toEqual(["slow"]);
    expect(aborted).toBe(true);
    await p;
    expect(s.liveness()).toMatchObject({ running: [], stuck: [] });
    await s.stop();
  });
});
