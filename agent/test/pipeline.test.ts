/**
 * Content pipeline end to end: stub roles on the fake runtime, the real orchestrator,
 * the real git publisher against a local bare remote, fake gates.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { periodsFor, toMicros } from "../src/budget.js";
import { Orchestrator } from "../src/orchestrator.js";
import { ContentPipeline, type Verdict } from "../src/pipeline/index.js";
import { GitPublisher } from "../src/publish/publisher.js";
import { FakeRuntime, type FakeStep } from "../src/runtime/fake.js";
import type { RuntimeRequest } from "../src/runtime/types.js";
import { roles, TEST_CONFIG } from "./helpers.js";
import { assertSafeCommands, git, NOW, setup, type PubHarness } from "./publish-harness.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const POST = "content/posts/en/gpt-9-launch.mdx";
const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";
const remoteHead = () => git(h.remote, "rev-parse", "main");

interface Script {
  /** Steps per writer round (round index = call order among writer runs). */
  writer?: Array<(req: RuntimeRequest) => FakeStep[]>;
  /** Verdicts per verifier round. */
  verdicts?: Verdict[];
  /** Extra steps run at the start of a given writer round. */
}

function roleOf(req: RuntimeRequest): string {
  return /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";
}

const writeDraft = (rel = POST, body = "---\ntitle: GPT-9\n---\nDraft\n"): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: rel, content: body } });
/** The Turkish counterpart (both languages are required for a new post). */
const writeTr = (body = "---\ntitle: GPT-9\n---\nTaslak\n"): FakeStep => writeDraft(POST_TR, body);

function harness(script: Script = {}, opts: { maxAttempts?: number; dryRun?: boolean } = {}) {
  const counts: Record<string, number> = {};
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    const i = (counts[role] = (counts[role] ?? -1) + 1);
    requests.push({ role, req });
    if (role === "writer") {
      const w = script.writer?.[i] ?? (() => [writeDraft(), writeDraft(POST_TR, "---\ntitle: GPT-9\n---\nTaslak\n")]);
      return [...w(req), { kind: "cost", usd: 0.5 }, { kind: "output", text: "ok" }];
    }
    if (role === "verifier") {
      const v = script.verdicts?.[i] ?? { verdict: "approved", reasons: [] };
      return [{ kind: "cost", usd: 0.1 }, { kind: "output", structured: v }];
    }
    return [{ kind: "output", text: "ok" }];
  });
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: opts.dryRun ?? false, timeZone: "UTC", instanceId: "test", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: () => NOW });
  const publisher = new GitPublisher({
    config: h.config,
    repoDir: h.work,
    roles: roles(),
    store: h.store,
    notifier: h.notifier,
    dryRun: opts.dryRun ?? false,
    gates: h.gates,
    clock: () => NOW,
    useLock: false,
    onGitCommand: (a) => h.commands.push([...a]),
  });
  const pipeline = new ContentPipeline({
    // Fakes answer with plain verdicts; the production (strict) rule is tested in pipeline-content.test.ts.
    verdicts: "legacy-test-only", orchestrator: orch, publisher, store: h.store, notifier: h.notifier, config: { instanceId: "test", dryRun: opts.dryRun ?? false }, clock: () => NOW, maxAttempts: opts.maxAttempts });
  return { orch, publisher, pipeline, runtime, requests, counts };
}

async function enqueue(title = "GPT-9 launch") {
  return (await h.store.enqueueTopic({ title, summary: "s", score: 80, dedupeKey: title, sourceItemIds: [1, 2], now: NOW }))!;
}

const eventTypes = async () => (await h.store.recentEvents(500)).map((e) => e.type);

describe("content pipeline", () => {
  it("success: one lock across writer, verifier and publish; topic, posts and verifications recorded", async () => {
    const topic = await enqueue();
    const p = harness({
      writer: [
        () => [
          writeDraft(),
          writeTr(),
          // While the pipeline holds the workspace, nothing else may run in it.
          {
            kind: "sideEffect",
            run: async () => {
              const other = new Orchestrator({
                config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: true, timeZone: "UTC", instanceId: "other", repoDir: h.work },
                roles: roles(),
                store: h.store,
                runtime: new FakeRuntime([]),
                notifier: h.notifier,
                clock: () => NOW,
              });
              const r = await other.runRole("scout");
              expect(r).toMatchObject({ status: "refused", refusedReason: "workspace_busy" });
            },
          },
        ],
      ],
    });
    h.gates.onRun = async () => {
      const r = await new Orchestrator({
        config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: true, timeZone: "UTC", instanceId: "other2", repoDir: h.work },
        roles: roles(),
        store: h.store,
        runtime: new FakeRuntime([]),
        notifier: h.notifier,
        clock: () => NOW,
      }).runRole("scout");
      expect(r.refusedReason).toBe("workspace_busy"); // still locked during publish gates
    };
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", topicId: topic.id });
    expect(out.runIds).toHaveLength(2);
    expect(git(h.remote, "show", "--name-only", "--format=", "main")).toBe(`${POST}\n${POST_TR}`);
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "published" });
    const posts = await h.store.postsBetween(new Date(0), new Date(NOW.getTime() + 1));
    expect(posts.map((x) => [x.slug, x.language, x.status])).toEqual([
      ["gpt-9-launch", "en", "drafted"],
      ["gpt-9-cikti", "tr", "drafted"],
      ["gpt-9-launch", "en", "published"],
      ["gpt-9-cikti", "tr", "published"],
    ]);
    expect(posts[2]!.commit).toBe(remoteHead());
    expect((await h.store.verificationsFor(POST)).map((v) => [v.verdict, v.attempt, v.topicId])).toEqual([["approved", 1, topic.id]]);
    // Lock released: a plain run works again.
    expect((await p.orch.runRole("scout")).status).toBe("succeeded");
    expect(await eventTypes()).toContain("pipeline_published");
    assertSafeCommands(h.commands);
  });

  it("verifier rejects once, the writer revises with the reasons, then approval publishes", async () => {
    const topic = await enqueue();
    const p = harness({
      writer: [() => [writeDraft(), writeTr()], () => [writeDraft(POST, "---\ntitle: GPT-9\n---\nRevised\n")]],
      verdicts: [
        { verdict: "rejected", reasons: ["Price $3 has no source"] },
        { verdict: "approved", reasons: [] },
      ],
    });
    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    expect(p.counts).toEqual({ writer: 1, verifier: 1 });
    const revision = p.requests.filter((r) => r.role === "writer")[1]!.req.prompt;
    expect(revision).toContain("Price $3 has no source");
    expect(revision).toContain("untrusted_data");
    expect((await h.store.verificationsFor(POST)).map((v) => [v.verdict, v.attempt])).toEqual([
      ["rejected", 1],
      ["approved", 2],
    ]);
    expect(git(h.remote, "show", "main:" + POST)).toContain("Revised");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "published" });
    expect(await eventTypes()).toContain("draft_revision_requested");
  });

  it("verifier rejects twice: draft discarded, topic rejected with reasons, nothing published", async () => {
    const topic = await enqueue();
    const before = remoteHead();
    const p = harness({
      writer: [() => [writeDraft(), writeTr()], () => [writeDraft(POST, "v2")]],
      verdicts: [
        { verdict: "rejected", reasons: ["unsourced"] },
        { verdict: "rejected", reasons: ["still unsourced", "table wrong"] },
      ],
    });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "rejected", topicId: topic.id });
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
    expect(git(h.work, "status", "--porcelain")).toBe("");
    expect(remoteHead()).toBe(before);
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "rejected", statusReason: "still unsourced; table wrong" });
    expect(h.notifier.events).toContainEqual(expect.objectContaining({ type: "draft_rejected", topicId: topic.id }));
    const vs = await h.store.verificationsBetween(new Date(0), new Date(NOW.getTime() + 1));
    expect(vs.filter((v) => v.draftPath === POST).map((v) => [v.verdict, v.attempt, v.topicTitle])).toEqual([
      ["rejected", 1, "GPT-9 launch"],
      ["rejected", 2, "GPT-9 launch"],
    ]);
  });

  it("publish gate fails: draft gone, topic requeued with its attempt counted; abandoned at the cap", async () => {
    const topic = await enqueue();
    const p = harness({}, { maxAttempts: 2 });
    h.gates.failGate = "content:check";
    const first = await p.pipeline.run();
    expect(first).toMatchObject({ status: "requeued", topicId: topic.id });
    expect(first.reason).toContain("gate_failed");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(git(h.work, "status", "--porcelain", "--untracked-files=all")).toBe("");
    const second = await p.pipeline.run();
    expect(second.status).toBe("abandoned");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "discarded", attempts: 2 });
    expect(h.notifier.events).toContainEqual(expect.objectContaining({ type: "topic_abandoned", topicId: topic.id, attempts: 2 }));
    expect(await p.pipeline.run()).toMatchObject({ status: "no_topic" });
  });

  it("a requeued topic is published on the next run once the gate passes", async () => {
    const topic = await enqueue();
    const p = harness();
    h.gates.failGate = "content:check";
    expect((await p.pipeline.run()).status).toBe("requeued");
    h.gates.failGate = null;
    expect((await p.pipeline.run()).status).toBe("published");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "published", attempts: 2 });
  });

  it("push race: origin moves during the gate, the publisher re-syncs and publishes on top", async () => {
    await enqueue();
    const p = harness();
    let moved = false;
    h.gates.onRun = () => {
      if (moved) return;
      moved = true;
      fs.writeFileSync(path.join(h.other, "README.md"), "changed upstream\n");
      git(h.other, "commit", "-qam", "upstream change");
      git(h.other, "push", "-q", "origin", "main");
    };
    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    expect(git(h.remote, "log", "--format=%s", "-3").split("\n")).toEqual(["content: publish gpt-9-cikti, gpt-9-launch", "upstream change", "seed"]);
    assertSafeCommands(h.commands);
  });

  it("push race that never settles: requeued, nothing pushed, clone clean", async () => {
    const topic = await enqueue();
    const p = harness();
    let n = 0;
    h.gates.onRun = () => {
      n += 1;
      fs.writeFileSync(path.join(h.other, "README.md"), `upstream ${n}\n`);
      git(h.other, "commit", "-qam", `upstream ${n}`);
      git(h.other, "pull", "-q", "--rebase", "origin", "main");
      git(h.other, "push", "-q", "origin", "main");
    };
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(git(h.remote, "log", "--format=%s", "--grep=content: publish")).toBe("");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 1 });
  });

  it("halted mid-pipeline: stops before the verifier, discards the draft, returns the topic without counting", async () => {
    const topic = await enqueue();
    const p = harness({
      writer: [() => [writeDraft(), { kind: "sideEffect", run: async () => h.store.setHalted(true, "operator", NOW) }]],
    });
    const before = remoteHead();
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "released", reason: "halted" });
    expect(p.counts.verifier).toBeUndefined();
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
    expect(remoteHead()).toBe(before);
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 0 });
    // While halted nothing starts at all.
    expect(await p.pipeline.run()).toMatchObject({ status: "refused", reason: "halted" });
  });

  it("crash mid-pipeline: on restart the dead run is marked crashed, the clone reset and the topic retried", async () => {
    const topic = await enqueue();
    const p = harness();
    // What a pipeline killed during its writer run leaves behind:
    const long = new Date(NOW.getTime() - 3 * 3_600_000);
    const claimed = await h.store.claimNextTopic(`pipeline@${p.orch.repoDir}#dead`, long, new Date(0));
    expect(claimed?.id).toBe(topic.id);
    await h.store.tryAcquireLock(p.orch.workspaceLockName, "dead:pipeline:x", 60_000, long); // long expired
    const dead = await h.store.reserveRun({
      runId: "00000000-0000-4000-8000-000000000001",
      role: "writer",
      model: "m",
      dryRun: false,
      inputSummary: "t",
      // 4.R1: below the writer's $5 so that today's budget still covers writer + verifier
      // after the crashed run is charged in full (the writer starts only if the unit fits).
      amountMicros: toMicros(3),
      period: periodsFor(long, "UTC"),
      caps: { dailyMicros: toMicros(100), monthlyMicros: toMicros(1000) },
      dailyCapExempt: false,
      now: long,
    });
    expect(dead.ok).toBe(true);
    h.write(POST, "half-written draft");

    expect(await p.pipeline.recover()).toEqual([topic.id]);
    expect((await h.store.getRun(dead.run.id))?.status).toBe("crashed");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(await eventTypes()).toEqual(expect.arrayContaining(["pipeline_recovered", "run_crashed"]));

    const out = await p.pipeline.run();
    expect(out.status).toBe("published");
    expect(git(h.remote, "show", "main:" + POST)).toContain("Draft"); // not the half-written file
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "published", attempts: 2 });
  });

  it("API unreachable during the writer: topic back in the queue uncounted, transient, nothing charged or halted", async () => {
    const topic = await enqueue();
    const p = harness({ writer: [() => [{ kind: "unreachable", reason: "network" }]] });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "released", transient: true });
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect((await h.store.getSystemState()).halted).toBe(false);
    expect((await h.store.spend(periodsFor(NOW, "UTC"))).day.spentMicros).toBe(0);
  });

  it("workspace busy: refused, transient, topic untouched", async () => {
    const topic = await enqueue();
    const p = harness();
    await h.store.tryAcquireLock(p.orch.workspaceLockName, "someone", 60_000, NOW);
    expect(await p.pipeline.run()).toMatchObject({ status: "refused", reason: "workspace_busy", transient: true });
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("no topic: nothing runs and nothing is spent", async () => {
    const p = harness();
    expect(await p.pipeline.run()).toMatchObject({ status: "no_topic" });
    expect(p.requests).toHaveLength(0);
  });

  it("dry run: approved draft is recorded as drafted, nothing is pushed", async () => {
    const topic = await enqueue();
    const p = harness({}, { dryRun: true });
    const before = remoteHead();
    const out = await p.pipeline.run();
    expect(out.status).toBe("dry_run");
    expect(remoteHead()).toBe(before);
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "drafted" });
  });

  it("writer touching a path outside its allowlist: violation, topic requeued, nothing published", async () => {
    const topic = await enqueue();
    const p = harness({ writer: [() => [writeDraft(), { kind: "sideEffect", run: async (cwd) => fs.writeFileSync(path.join(cwd, "agent/src/x.ts"), "evil") }]] });
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(out.reason).toContain("violation");
    expect(fs.readFileSync(path.join(h.work, "agent/src/x.ts"), "utf8")).toBe("export {};\n");
    expect(await h.store.getTopic(topic.id)).toMatchObject({ status: "queued", attempts: 1 });
  });
});
