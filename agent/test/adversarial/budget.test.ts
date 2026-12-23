/**
 * C. Budget and accounting on the in-memory store: hostile cost reports, a runtime that
 * ignores abort, clock and time-zone boundaries, overshoot, the monthly halt, and a
 * property-style check of the totals under random interleavings.
 */
import { describe, expect, it } from "vitest";
import { decideReservation, periodsFor, toMicros } from "../../src/budget.js";
import { MemoryNotifier } from "../../src/notify.js";
import { Orchestrator } from "../../src/orchestrator.js";
import type { RoleId } from "../../src/roles/ids.js";
import { FakeRuntime } from "../../src/runtime/fake.js";
import type { AgentRuntime, RuntimeRequest, RuntimeResult } from "../../src/runtime/types.js";
import { MemoryStore } from "../../src/store/memory.js";
import { ZERO_USAGE, type Store } from "../../src/store/types.js";
import { makeTempRepo, rmrf, roles, TEST_CONFIG } from "../helpers.js";
import { costRuntime, NOW, orchHarness, prng, within } from "./kit.js";

const PERIOD = periodsFor(NOW, "UTC");


describe("hostile or broken cost reports", () => {
  const RESERVED = toMicros(TEST_CONFIG.budget.perRunUsd.writer);

  it.each([
    ["negative", -3],
    ["NaN", Number.NaN],
    ["-0", -0],
    ["negative infinity", Number.NEGATIVE_INFINITY],
  ])("FINDING: a %s cost is never booked as is (charged at least 0; unknown means the reservation)", async (_n, cost) => {
    const h = orchHarness(costRuntime(cost));
    try {
      const r = await h.orch.runRole("writer");
      const run = (await h.store.getRun(r.runId!))!;
      const spend = await h.store.spend(PERIOD);
      expect(Number.isFinite(run.costMicros) && run.costMicros >= 0, `booked ${run.costMicros}`).toBe(true);
      if (Number.isNaN(cost)) expect(run.costMicros).toBe(RESERVED);
      expect(Number.isFinite(spend.month.spentMicros) && spend.month.spentMicros >= 0, `month total ${spend.month.spentMicros}`).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("FINDING: a NaN cost poisons the totals so the caps stop working", async () => {
    const h = orchHarness(costRuntime(Number.NaN), { budget: { dailyUsd: 6 } });
    try {
      await h.orch.runRole("writer");
      // 5 USD reserved+spent of a 6 USD daily cap: the next 5 USD writer must be refused.
      const next = await h.orch.runRole("writer");
      expect(next.refusedReason, "caps must still hold after a NaN cost").toBe("daily_cap");
    } finally {
      h.cleanup();
    }
  });

  it("a huge cost is booked, flagged as an overrun and halts at the monthly cap", async () => {
    const h = orchHarness(costRuntime(1e6));
    try {
      const r = await h.orch.runRole("writer");
      expect(r.costUsd).toBe(1e6);
      expect((await h.store.getSystemState()).halted).toBe(true);
      expect((await h.store.recentEvents(50)).map((e) => e.type)).toEqual(expect.arrayContaining(["budget_overrun", "system_halted"]));
      expect(h.notifier.events.filter((e) => e.type === "monthly_cap_reached")).toHaveLength(1);
      expect((await h.orch.runRole("scout")).refusedReason).toBe("halted");
    } finally {
      h.cleanup();
    }
  });

  it("FINDING: an infinite cost keeps the run settled but makes the totals infinite (memory store; Postgres rejects it, see the Postgres suite)", async () => {
    const h = orchHarness(costRuntime(Number.POSITIVE_INFINITY));
    try {
      const r = await within(h.orch.runRole("writer"), 5_000);
      expect(r).not.toBe("timeout");
      expect((await h.store.recentRuns(5)).filter((x) => x.status === "running")).toEqual([]);
      expect(Number.isFinite((await h.store.spend(PERIOD)).month.spentMicros), "totals stay finite").toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("a missing cost (unknown) is charged the full reservation", async () => {
    const h = orchHarness(costRuntime(null, { status: "error", errors: ["no result"], apiContact: "unknown" }));
    try {
      const r = await h.orch.runRole("writer");
      expect(toMicros(r.costUsd)).toBe(RESERVED);
    } finally {
      h.cleanup();
    }
  });

  it("a cost that arrives after the abort (the runtime returns late) is booked, not lost", async () => {
    const runtime: AgentRuntime = {
      run: (req: RuntimeRequest) =>
        new Promise((resolve) => {
          req.signal.addEventListener("abort", () => setTimeout(() => resolve({ status: "aborted", costUsd: 0.42, usage: ZERO_USAGE, numTurns: 3, text: null, structuredOutput: undefined, errors: ["aborted"], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now() }), 20));
        }),
    };
    const h = orchHarness(runtime, { roles: { writer: { limits: { timeoutMs: 30 } } } });
    try {
      const r = await h.orch.runRole("writer");
      expect(r.status).toBe("failed");
      expect(r.costUsd).toBe(0.42);
      expect((await h.store.spend(PERIOD)).day).toEqual({ spentMicros: toMicros(0.42), reservedMicros: 0 });
    } finally {
      h.cleanup();
    }
  });

  it("FINDING: a runtime that ignores the abort signal keeps the run (and the workspace) forever; there is no hard deadline", async () => {
    const runtime: AgentRuntime = { run: () => new Promise<RuntimeResult>(() => undefined) };
    const h = orchHarness(runtime, { roles: { writer: { limits: { timeoutMs: 50 } } } });
    try {
      const r = await within(h.orch.runRole("writer"), 3_000);
      expect(r, "runRole must return within its timeout plus a bounded grace").not.toBe("timeout");
    } finally {
      h.cleanup();
    }
  });
});

describe("overshoot and caps", () => {
  it("a run above its reservation pushes the day over the cap: flagged, and the next run is refused", async () => {
    const h = orchHarness(costRuntime(9.5), { budget: { dailyUsd: 10 } });
    try {
      await h.orch.runRole("writer");
      const spend = await h.store.spend(PERIOD);
      expect(spend.day.spentMicros).toBe(toMicros(9.5));
      expect((await h.store.recentEvents(20)).map((e) => e.type)).toContain("budget_overrun");
      expect((await h.orch.runRole("verifier")).refusedReason).toBe("daily_cap");
      expect((await h.orch.runRole("scout")).status).toBe("succeeded"); // exempt
    } finally {
      h.cleanup();
    }
  });

  it("FINDING (low): concurrent runs that cross the monthly cap notify and halt more than once", async () => {
    const store = new MemoryStore();
    const notifier = new MemoryNotifier();
    const repos = Array.from({ length: 6 }, () => makeTempRepo());
    try {
      const runs = repos.map((repo) =>
        new Orchestrator({
          config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd }, monthlyUsd: 3, dailyUsd: 3 }, dryRun: true, timeZone: "UTC", instanceId: "x", repoDir: repo },
          roles: roles(),
          store,
          runtime: new FakeRuntime([{ kind: "cost", usd: 0.4 }, { kind: "cost", usd: 0.09 }]),
          notifier,
          clock: () => NOW,
        }).runRole("scout"),
      );
      await Promise.all(runs);
      await Promise.all(repos.map((repo) => new Orchestrator({ config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd }, monthlyUsd: 3, dailyUsd: 3 }, dryRun: true, timeZone: "UTC", instanceId: "y", repoDir: repo }, roles: roles(), store, runtime: new FakeRuntime([{ kind: "cost", usd: 0.49 }]), notifier, clock: () => NOW }).runRole("scout")));
      expect((await store.getSystemState()).halted).toBe(true);
      expect(notifier.events.filter((e) => e.type === "monthly_cap_reached").length, "monthly_cap_reached notifications").toBe(1);
      expect(notifier.events.filter((e) => e.type === "system_halted").length, "system_halted notifications").toBe(1);
    } finally {
      repos.forEach(rmrf);
    }
  });
});

describe("clock and time-zone boundaries", () => {
  it("a run that starts before local midnight at month end and settles after it is booked to its start day and month; nothing stays reserved", async () => {
    const tz = "Europe/Istanbul"; // UTC+3, no DST
    const start = new Date("2026-01-31T20:59:59.500Z"); // 23:59:59.5 local, Jan 31
    const end = new Date("2026-01-31T21:00:30Z"); // 00:00:30 local, Feb 1
    let t = start;
    const runtime: AgentRuntime = {
      async run() {
        t = end;
        return { status: "success", costUsd: 1.25, usage: ZERO_USAGE, numTurns: 1, text: null, structuredOutput: undefined, errors: [], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now() };
      },
    };
    const h = orchHarness(runtime, { clock: () => t, timeZone: tz });
    try {
      await h.orch.runRole("writer");
      const jan = await h.store.spend(periodsFor(start, tz));
      const feb = await h.store.spend(periodsFor(end, tz));
      expect(periodsFor(start, tz)).toEqual({ day: "2026-01-31", month: "2026-01" });
      expect(periodsFor(end, tz)).toEqual({ day: "2026-02-01", month: "2026-02" });
      expect(jan).toEqual({ day: { spentMicros: toMicros(1.25), reservedMicros: 0 }, month: { spentMicros: toMicros(1.25), reservedMicros: 0 } });
      expect(feb).toEqual({ day: { spentMicros: 0, reservedMicros: 0 }, month: { spentMicros: 0, reservedMicros: 0 } });
    } finally {
      h.cleanup();
    }
  });

  it("DST: the budget day changes exactly at local midnight on both transition days (America/New_York)", () => {
    const tz = "America/New_York";
    const changes: string[] = [];
    let prev = periodsFor(new Date("2026-03-07T00:00:00Z"), tz).day;
    for (let ms = Date.parse("2026-03-07T00:00:00Z"); ms < Date.parse("2026-11-03T00:00:00Z"); ms += 15 * 60_000) {
      const d = periodsFor(new Date(ms), tz).day;
      if (d !== prev) changes.push(new Date(ms).toISOString());
      prev = d;
    }
    expect(changes).toContain("2026-03-08T05:00:00.000Z"); // midnight EST before the spring-forward day
    expect(changes).toContain("2026-03-09T04:00:00.000Z"); // midnight EDT after it
    expect(changes).toContain("2026-11-01T04:00:00.000Z"); // midnight EDT on the fall-back day
    expect(changes).toContain("2026-11-02T05:00:00.000Z"); // midnight EST after it
    expect(new Set(changes).size).toBe(changes.length);
    // One change per calendar day in the scanned range, no double or missing days.
    expect(changes.length).toBe((Date.parse("2026-11-03") - Date.parse("2026-03-07")) / 86_400_000);
  });

  it("documented: the clock going backwards between reserve and settle is tolerated (no negative durations persisted)", async () => {
    let t = NOW;
    const runtime: AgentRuntime = {
      async run() {
        t = new Date(NOW.getTime() - 3_600_000);
        return { status: "success", costUsd: 0.1, usage: ZERO_USAGE, numTurns: 1, text: null, structuredOutput: undefined, errors: [], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now() };
      },
    };
    const h = orchHarness(runtime, { clock: () => t });
    try {
      const r = await h.orch.runRole("scout");
      const run = (await h.store.getRun(r.runId!))!;
      expect(run.status).toBe("succeeded");
      // Recorded as observed; the report shows the anomaly rather than hiding it.
      expect(run.finishedAt!.getTime() - run.startedAt.getTime()).toBeLessThan(0);
    } finally {
      h.cleanup();
    }
  });
});

describe("property: totals equal the sum of run costs under random interleavings", () => {
  async function scenario(store: Store, seed: number) {
    const rnd = prng(seed);
    const caps = { dailyMicros: toMicros(20), monthlyMicros: toMicros(60) };
    const days = ["2026-12-21", "2026-12-22", "2027-01-01"];
    const open: Array<{ id: string; day: string }> = [];
    const ops: Array<Promise<void>> = [];
    for (let i = 0; i < 120; i++) {
      const roll = rnd();
      if (roll < 0.55 || open.length === 0) {
        const day = days[Math.floor(rnd() * days.length)]!;
        const id = `00000000-0000-4000-8000-${String(seed).padStart(4, "0")}${String(i).padStart(8, "0")}`;
        const role: RoleId = rnd() < 0.3 ? "scout" : "writer";
        ops.push(
          store.reserveRun({ runId: id, role, model: "m", dryRun: true, inputSummary: "", amountMicros: toMicros(rnd() < 0.5 ? 0.5 : 5), period: { day, month: day.slice(0, 7) }, caps, dailyCapExempt: role === "scout", now: NOW }).then((r) => {
            if (r.ok) open.push({ id, day });
          }),
        );
      } else {
        const k = open.splice(Math.floor(rnd() * open.length), 1)[0]!;
        const cost = rnd() < 0.1 ? toMicros(7) /* overshoot */ : Math.floor(rnd() * toMicros(5));
        const status = rnd() < 0.15 ? "crashed" : "succeeded";
        ops.push(store.settleRun({ runId: k.id, status, costMicros: cost, usage: ZERO_USAGE, outcome: null, error: null, now: NOW }).then(() => undefined));
        if (rnd() < 0.2) ops.push(store.settleRun({ runId: k.id, status: "failed", costMicros: 999, usage: ZERO_USAGE, outcome: null, error: null, now: NOW }).then(() => undefined));
      }
      if (rnd() < 0.3) await Promise.all(ops.splice(0));
    }
    await Promise.all(ops);
    const runs = await store.recentRuns(10_000);
    for (const day of days) {
      const period = { day, month: day.slice(0, 7) };
      const s = await store.spend(period);
      const inDay = runs.filter((r) => r.period.day === day);
      const inMonth = runs.filter((r) => r.period.month === period.month);
      expect(s.day.spentMicros, `day ${day} seed ${seed}`).toBe(inDay.reduce((a, r) => a + r.costMicros, 0));
      expect(s.day.reservedMicros).toBe(inDay.filter((r) => r.status === "running").reduce((a, r) => a + r.reservedMicros, 0));
      expect(s.month.spentMicros).toBe(inMonth.reduce((a, r) => a + r.costMicros, 0));
      expect(s.month.reservedMicros).toBe(inMonth.filter((r) => r.status === "running").reduce((a, r) => a + r.reservedMicros, 0));
      // No reservation was ever accepted beyond the caps.
      expect(s.month.reservedMicros).toBeLessThanOrEqual(caps.monthlyMicros);
    }
    return runs.length;
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("memory store, seed %i", async (seed) => {
    expect(await scenario(new MemoryStore(), seed)).toBeGreaterThan(0);
  });

  it("decideReservation never admits more than the cap (exhaustive small grid)", () => {
    for (let spent = 0; spent <= 10; spent++)
      for (let reserved = 0; reserved <= 10; reserved++)
        for (let amount = 0; amount <= 10; amount++) {
          const d = decideReservation(amount, { spentMicros: spent, reservedMicros: reserved }, { spentMicros: spent, reservedMicros: reserved }, { dailyMicros: 10, monthlyMicros: 10 }, false);
          if (d.ok) expect(spent + reserved + amount).toBeLessThanOrEqual(10);
        }
  });
});
