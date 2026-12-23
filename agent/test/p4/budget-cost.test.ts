/**
 * 4.T1 area 7: cost booking and the budget caps around the content pipeline. Fake runtime,
 * memory store (settlement idempotency in SQL is exercised by the Postgres suites; here
 * the store contract is the memory store's).
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chargeableMicros, estimateCostUsd, IMPLAUSIBLY_LOW_FRACTION, periodsFor, priceFor, toMicros } from "../../src/budget.js";
import { Orchestrator } from "../../src/orchestrator.js";
import { ContentPipeline } from "../../src/pipeline/content.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { MemoryStore } from "../../src/store/memory.js";
import { ZERO_USAGE, type Store } from "../../src/store/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, setup, type PubHarness } from "../publish-harness.js";
import { costRuntime, orchHarness } from "../adversarial/kit.js";

const POST = "content/posts/en/gpt-9-launch.mdx";
const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";
const PERIOD = periodsFor(NOW, "UTC");
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";

/** Books `usd` as spent on `day` (a finished run outside the pipeline). */
async function preSpend(store: Store, usd: number, day = PERIOD.day): Promise<void> {
  const runId = randomUUID();
  const r = await store.reserveRun({ runId, role: "scout", model: "m", dryRun: false, inputSummary: "pre", amountMicros: 0, period: { day, month: day.slice(0, 7) }, caps: { dailyMicros: 1e15, monthlyMicros: 1e15 }, dailyCapExempt: true, now: NOW });
  expect(r.ok).toBe(true);
  await store.settleRun({ runId, status: "succeeded", costMicros: toMicros(usd), usage: ZERO_USAGE, outcome: null, error: null, now: NOW });
}

describe("P4 area 7: the 25% replacement threshold", () => {
  // 1M Opus 5.5 output tokens: $20 at list price, so the threshold is exactly $5.
  const usage = { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const reserved = toMicros(5);

  it("the estimate is exact: $20, threshold $5", () => {
    expect(estimateCostUsd(OPUS, usage)).toBe(20);
    expect(20 * IMPLAUSIBLY_LOW_FRACTION).toBe(5);
  });

  it.each<[string, number, "estimate" | "reported", number]>([
    ["24.9% of the estimate", 4.98, "estimate", 20],
    ["exactly 25%", 5, "reported", 5],
    ["25.1%", 5.02, "reported", 5.02],
    ["a tenth of a cent", 0.001, "estimate", 20],
    ["zero", 0, "estimate", 20],
    ["above the estimate (premium pricing not modelled)", 31, "reported", 31],
  ])("%s", (_name, reported, basis, bookedUsd) => {
    const c = chargeableMicros(reported, reserved, OPUS, usage);
    expect(c.basis).toBe(basis);
    expect(c.micros).toBe(toMicros(bookedUsd));
  });

  it.each<[string, number | null]>([
    ["null", null],
    ["NaN", Number.NaN],
    ["negative", -0.5],
    ["+Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
  ])("%s means the reservation, even when tokens give an estimate", (_n, reported) => {
    expect(chargeableMicros(reported, reserved, OPUS, usage)).toMatchObject({ micros: reserved, basis: "reservation" });
  });

  it("zero with zero tokens is booked as zero (nothing used); -0 is never stored as -0", () => {
    const c = chargeableMicros(-0, reserved, OPUS, { ...usage, outputTokens: 0 });
    // -0 < 0 is false, so -0 is a "reported" figure; it must come out as a plain 0.
    expect(Object.is(c.micros, 0)).toBe(true);
    expect(chargeableMicros(0, reserved, OPUS, { ...usage, outputTokens: 0 })).toMatchObject({ micros: 0, basis: "reported" });
  });

  it("documented: an absurd but finite figure is booked as is up to $9e9; past Number.MAX_SAFE_INTEGER micros it becomes the reservation (non-monotonic)", () => {
    expect(chargeableMicros(1e9, reserved, OPUS, usage)).toMatchObject({ micros: 1e15, basis: "reported" });
    expect(chargeableMicros(1e10, reserved, OPUS, usage)).toMatchObject({ micros: reserved, basis: "reservation" });
  });
});

describe("P4 area 7: per-model pricing with WebFetch's Haiku tokens", () => {
  // Opus: 100k in, 20k out = 0.4 + 0.4; Haiku (WebFetch): 2M in = 0.2. True list price $1.00.
  const opusSteps: FakeStep[] = [
    { kind: "cost", usd: 0.3, model: OPUS, inputTokens: 100_000, outputTokens: 20_000 },
    { kind: "cost", usd: 0.0, model: HAIKU, inputTokens: 2_000_000 },
  ];

  it("a writer run's Haiku tokens are priced at Haiku rates, so a plausible SDK figure (30% of the per-model estimate) is booked as reported", async () => {
    const h = orchHarness([...opusSteps, { kind: "output", text: "ok" }]);
    try {
      const r = await h.orch.runRole("writer");
      expect(r.costBasis).toBe("reported");
      expect(r.costUsd).toBeCloseTo(0.3, 10);
      expect(r.usage.byModel?.map((m) => m.model).sort()).toEqual([OPUS, HAIKU].sort());
    } finally {
      h.cleanup();
    }
  });

  it("the same tokens without a per-model breakdown are priced at Opus rates and the same $0.30 is replaced by the $8.80 estimate", async () => {
    const h = orchHarness([{ kind: "cost", usd: 0.3, inputTokens: 2_100_000, outputTokens: 20_000 }, { kind: "output", text: "ok" }]);
    try {
      const r = await h.orch.runRole("writer");
      expect(r.costBasis).toBe("estimate");
      expect(r.costUsd).toBeCloseTo(8.8, 6);
      expect((await h.store.recentEvents(20)).map((e) => e.type)).toEqual(expect.arrayContaining(["cost_estimated", "budget_overrun"]));
    } finally {
      h.cleanup();
    }
  });

  it("a figure just under 25% of the per-model estimate ($0.2499 of $1.00) is replaced; at 25% it is kept", async () => {
    for (const [usd, basis] of [
      [0.2499, "estimate"],
      [0.25, "reported"],
    ] as const) {
      const h = orchHarness([
        { kind: "cost", usd, model: OPUS, inputTokens: 100_000, outputTokens: 20_000 },
        { kind: "cost", usd: 0, model: HAIKU, inputTokens: 2_000_000 },
        { kind: "output", text: "ok" },
      ]);
      try {
        const r = await h.orch.runRole("writer");
        expect(r.costBasis, String(usd)).toBe(basis);
        expect(r.costUsd).toBeCloseTo(basis === "estimate" ? 1 : usd, 6);
      } finally {
        h.cleanup();
      }
    }
  });

  it("Haiku model ids as the SDK and the cloud providers spell them get Haiku 5.5 prices", () => {
    for (const id of [HAIKU, "claude-haiku-5-5-20261001", "us.anthropic.claude-haiku-5-5-v1:0", "claude-haiku-5-5@20261001"]) expect(priceFor(id).inputPerMTok, id).toBe(0.1);
    // An unknown helper model is priced high (Opus 5 rates), so a near-zero report is still caught.
    expect(priceFor("some-new-model").outputPerMTok).toBe(25);
  });

  it("P4-42: a dated Fable 5 snapshot id ('claude-fable-5-YYYYMMDD') is priced as Fable 5.2", () => {
    // /fable-5-2/ is tried before /fable-5/ and matches 'fable-5-2026...': 8/40 instead of 10/50, cache read 0.2 instead of 1.
    expect(priceFor("claude-fable-5-20260301")).toMatchObject({ inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1 });
  });
});

// ------------------------------------------------------------ pipeline ----

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const draft: FakeStep[] = [
  { kind: "tool", toolName: "Write", input: { file_path: POST, content: "---\ntitle: GPT-9\n---\nDraft\n" } },
  { kind: "tool", toolName: "Write", input: { file_path: POST_TR, content: "---\ntitle: GPT-9\n---\nTaslak\n" } },
];

function pipe(opts: { dailyUsd?: number; monthlyUsd?: number; writerUsd?: number; writerCost?: FakeStep; verifier?: () => FakeStep[]; duringWriter?: () => Promise<void> } = {}) {
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const runtime = new FakeRuntime((req) => {
    const role = /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";
    requests.push({ role, req });
    if (role === "writer") void opts.duringWriter?.();
    if (role === "writer") return [...draft, opts.writerCost ?? { kind: "cost", usd: opts.writerUsd ?? 0.5 }, { kind: "output", text: "done" }];
    if (role === "verifier") return opts.verifier?.() ?? [{ kind: "cost", usd: 0.05 }, { kind: "output", structured: { verdict: "approved", reasons: [] } }];
    return [{ kind: "output", text: "ok" }];
  });
  const budget = { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd }, ...(opts.dailyUsd ? { dailyUsd: opts.dailyUsd } : {}), ...(opts.monthlyUsd ? { monthlyUsd: opts.monthlyUsd } : {}) };
  const orch = new Orchestrator({ config: { budget, dryRun: false, timeZone: "UTC", instanceId: "p4b", repoDir: h.work }, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: () => NOW });
  const publisher = new GitPublisher({ config: h.config, repoDir: h.work, roles: roles(), store: h.store, notifier: h.notifier, dryRun: false, gates: h.gates, clock: () => NOW, useLock: false });
  const pipeline = new ContentPipeline({ verdicts: "legacy-test-only", orchestrator: orch, publisher, store: h.store, notifier: h.notifier, config: { instanceId: "p4b", dryRun: false, timeZone: "UTC" }, clock: () => NOW });
  return { pipeline, orch, runs: (role: string) => requests.filter((r) => r.role === role).length };
}

const enqueue = async () => (await h.store.enqueueTopic({ title: "GPT-9 launch", summary: "s", score: 80, dedupeKey: "GPT-9 launch", sourceItemIds: [1], now: new Date(NOW.getTime() - 3_600_000) }))!;
const workStatus = () => git(h.work, "status", "--porcelain", "--untracked-files=all");
const remoteHasPost = () => {
  try {
    git(h.remote, "cat-file", "-e", `main:${POST}`);
    return true;
  } catch {
    return false;
  }
};

describe("P4 area 7: caps reached between the writer and the verifier", () => {
  // Daily cap 10; writer reserves 5, verifier 1.5. $3.50 already spent: the writer starts only
  // because the unit fits (3.5 + 5 + 1.5 = 10, see P4-40); it spends $3.90 while another run
  // (a scout) books $1.50; the verifier then needs 8.90 + 1.5 = 10.40 > 10. (4.R1: was $5 spent
  // beforehand, a writer the unit check no longer starts.)
  it("the daily cap: verifier refused, draft discarded, topic back uncounted, writer cost kept, nothing published", async () => {
    await preSpend(h.store, 3.5);
    const t = await enqueue();
    const p = pipe({ dailyUsd: 10, writerUsd: 3.9, duringWriter: () => preSpend(h.store, 1.5) });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "released", reason: "verifier refused: daily_cap" });
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(workStatus()).toBe("");
    expect(remoteHasPost()).toBe(false);
    expect((await h.store.spend(PERIOD)).day).toEqual({ spentMicros: toMicros(8.9), reservedMicros: 0 });
    expect((await h.store.recentEvents(100)).map((e) => e.type)).toContain("budget_refused");
    expect(h.notifier.events.filter((e) => e.type === "daily_cap_reached")).toHaveLength(1);
    // Same day again: the writer itself is now refused; nothing else is spent.
    const again = await p.pipeline.run();
    expect(again).toMatchObject({ status: "released", reason: "writer refused: daily_cap" });
    expect((await h.store.spend(PERIOD)).day.spentMicros).toBe(toMicros(8.9));
  });

  it("P4-40: the pipeline does not start a writer when today's remaining budget cannot also hold the verifier's reservation", async () => {
    // Remaining $5: the writer's $5 reservation fits, writer + verifier ($6.50) does not. The
    // writer is run anyway, its draft is thrown away when the verifier is refused, and the
    // money is wasted. Expected: no writer run (or a reservation for the whole unit).
    await preSpend(h.store, 5);
    await enqueue();
    const p = pipe({ dailyUsd: 10, writerUsd: 3.9 });
    const out = await p.pipeline.run();
    expect(p.runs("writer")).toBe(0);
    expect(out).toMatchObject({ status: "released", reason: "writer refused: daily_cap" });
    expect((await h.store.spend(PERIOD)).day.spentMicros).toBe(toMicros(5));
    expect((await h.store.recentRuns(5)).find((r) => r.role === "writer")).toMatchObject({ status: "refused", error: "refused: daily_cap" });
  });

  it("4.R1: the unit check never halts: with the month too short for writer + verifier (but not for the writer) the writer is refused and the system keeps running", async () => {
    await preSpend(h.store, 195, "2026-12-01");
    await enqueue();
    const p = pipe({ monthlyUsd: 200, writerUsd: 3.9 });
    expect(await p.pipeline.run()).toMatchObject({ status: "released", reason: "writer refused: monthly_cap" });
    expect(p.runs("writer")).toBe(0);
    expect((await h.store.getSystemState()).halted).toBe(false);
  });

  it("the monthly cap: verifier refused, system halted, owner notified once, topic back uncounted; everything after is refused", async () => {
    // 4.R1: the unit (writer 5 + verifier 1.5) fits exactly; another run books $1.50 meanwhile.
    await preSpend(h.store, 193.5, "2026-12-01"); // earlier day, same month: the daily cap is not in play
    const t = await enqueue();
    const p = pipe({ monthlyUsd: 200, writerUsd: 3.9, duringWriter: () => preSpend(h.store, 1.5, "2026-12-01") });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "released", reason: "verifier refused: monthly_cap" });
    expect((await h.store.getSystemState()).halted).toBe(true);
    expect(h.notifier.events.filter((e) => e.type === "monthly_cap_reached")).toHaveLength(1);
    expect(h.notifier.events.filter((e) => e.type === "system_halted")).toHaveLength(1);
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(workStatus()).toBe("");
    expect(remoteHasPost()).toBe(false);
    expect(await p.pipeline.run()).toMatchObject({ status: "refused", reason: "halted" });
    expect((await p.orch.runRole("scout")).refusedReason).toBe("halted");
    expect(h.notifier.events.filter((e) => e.type === "monthly_cap_reached")).toHaveLength(1);
  });

  it("the writer's own settlement crosses the monthly cap: halted, the pipeline stops before the verifier", async () => {
    await preSpend(h.store, 192, "2026-12-01");
    const t = await enqueue();
    // The writer's reservation fits (192 + 5 = 197); its booked cost is the token estimate
    // ($8.80: 2.1M input + 20k output at Opus rates, the SDK figure implausibly low), so the month reaches $200.80.
    const p = pipe({ monthlyUsd: 200, writerCost: { kind: "cost", usd: 0.3, inputTokens: 2_100_000, outputTokens: 20_000 } });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "released", reason: "halted" });
    expect(p.runs("verifier")).toBe(0);
    expect((await h.store.getSystemState()).halted).toBe(true);
    expect(h.notifier.events.filter((e) => e.type === "monthly_cap_reached")).toHaveLength(1);
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(workStatus()).toBe("");
    expect(remoteHasPost()).toBe(false);
  });
});

describe("P4 area 7: every run is booked exactly once", () => {
  it("a settlement that commits but reports an error is retried as a no-op: booked once, at the reported figure", async () => {
    const store = new MemoryStore();
    let calls = 0;
    const flaky = new Proxy(store, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== "settleRun" || typeof v !== "function") return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        return async (...args: unknown[]) => {
          const out = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          if (++calls === 1) throw new Error("connection reset after commit");
          return out;
        };
      },
    }) as Store;
    const o = orchHarness(costRuntime(0.42), { store: flaky });
    try {
      const r = await o.orch.runRole("writer");
      expect(calls).toBe(2);
      expect((await store.getRun(r.runId!))!.costMicros).toBe(toMicros(0.42));
      expect((await store.spend(PERIOD)).day).toEqual({ spentMicros: toMicros(0.42), reservedMicros: 0 });
    } finally {
      o.cleanup();
    }
  });

  it("a settlement that fails before committing is retried with the reservation: booked once, in full", async () => {
    const store = new MemoryStore();
    let calls = 0;
    const flaky = new Proxy(store, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== "settleRun" || typeof v !== "function") return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        return async (...args: unknown[]) => {
          if (++calls === 1) throw new Error("connection refused");
          return (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    }) as Store;
    const o = orchHarness(costRuntime(0.42), { store: flaky });
    try {
      const r = await o.orch.runRole("writer");
      expect((await store.getRun(r.runId!))!.costMicros).toBe(toMicros(TEST_CONFIG.budget.perRunUsd.writer));
      expect((await store.spend(PERIOD)).day).toEqual({ spentMicros: toMicros(TEST_CONFIG.budget.perRunUsd.writer), reservedMicros: 0 });
    } finally {
      o.cleanup();
    }
  });

  it("a run recovered as crashed is charged its reservation once: a second recovery and the dead process's late settlement change nothing", async () => {
    const o = orchHarness([{ kind: "output", text: "ok" }]);
    try {
      const runId = randomUUID();
      await o.store.reserveRun({ runId, role: "writer", model: OPUS, dryRun: false, inputSummary: "x", amountMicros: toMicros(5), period: PERIOD, caps: { dailyMicros: toMicros(10), monthlyMicros: toMicros(200) }, dailyCapExempt: false, now: new Date(NOW.getTime() - 24 * 3_600_000) });
      expect(await o.orch.recoverStaleRuns()).toBe(1);
      expect(await o.orch.recoverStaleRuns()).toBe(0);
      await o.store.settleRun({ runId, status: "succeeded", costMicros: toMicros(0.3), usage: ZERO_USAGE, outcome: null, error: null, now: NOW });
      expect(await o.store.getRun(runId)).toMatchObject({ status: "crashed", costMicros: toMicros(5), reservedMicros: 0 });
      expect((await o.store.spend(PERIOD)).day).toEqual({ spentMicros: toMicros(5), reservedMicros: 0 });
    } finally {
      o.cleanup();
    }
  });

  it("a pipeline retried after a verifier crash: the day's total equals the sum of every run's booked cost, nothing left reserved", async () => {
    let verifierCall = 0;
    const p = pipe({
      verifier: () => (++verifierCall === 1 ? [{ kind: "cost", usd: 0.2 }, { kind: "crash", error: "SDK died" }] : [{ kind: "cost", usd: 0.05 }, { kind: "output", structured: { verdict: "approved", reasons: [] } }]),
    });
    await enqueue();
    expect((await p.pipeline.run()).status).toBe("requeued");
    expect((await p.pipeline.run()).status).toBe("published");
    const runs = (await h.store.recentRuns(50)).filter((r) => r.status !== "refused");
    expect(runs.map((r) => r.role).sort()).toEqual(["verifier", "verifier", "writer", "writer"]);
    const sum = runs.reduce((s, r) => s + r.costMicros, 0);
    // writer 0.5 x2, crashed verifier at its reservation (1.5: cost unknown), verifier 0.05.
    expect(sum).toBe(toMicros(0.5 + 0.5 + 1.5 + 0.05));
    expect((await h.store.spend(PERIOD)).day).toEqual({ spentMicros: sum, reservedMicros: 0 });
  });
});
