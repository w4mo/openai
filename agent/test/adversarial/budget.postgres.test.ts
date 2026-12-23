/**
 * C on a real Postgres: reservations racing at the cap boundary, random interleavings
 * reconciled against the spend ledger, and hostile cost reports hitting the schema's
 * CHECK constraints. Uses TEST_DATABASE_URL (or the dev database); each test gets a
 * fresh schema. Skipped with a message when no database is reachable.
 */
import { describe, expect, it } from "vitest";
import { periodsFor, toMicros } from "../../src/budget.js";
import type { PostgresStore } from "../../src/store/postgres.js";
import { ZERO_USAGE } from "../../src/store/types.js";
import { costRuntime, dropPgStore, makePgStore, NOW, orchHarness, pgReachable, PG_URL, prng, within } from "./kit.js";

const available = await pgReachable();
if (!available) console.warn(`[budget.postgres] SKIPPED: no Postgres at ${PG_URL.replace(/:[^:@/]+@/, ":***@")}. Start one (npm run db:up) or set TEST_DATABASE_URL.`);

async function ledger(store: PostgresStore) {
  const rows = (await store.rawPool.query("select kind, budget_day::text as day, budget_month as month, coalesce(sum(amount_micros),0)::bigint as s from spend_ledger group by 1,2,3")).rows as Array<{ kind: string; day: string; month: string; s: string }>;
  const periods = (await store.rawPool.query("select period, spent_micros::bigint as spent, reserved_micros::bigint as reserved from budget_periods")).rows as Array<{ period: string; spent: string; reserved: string }>;
  return { rows, periods };
}

(available ? describe : describe.skip)("postgres budget under attack", () => {
  it("200 concurrent reservations at the daily cap boundary admit exactly floor(cap / amount)", async () => {
    const store = await makePgStore();
    try {
      const period = periodsFor(NOW, "UTC");
      const results = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          store.reserveRun({ runId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, role: "writer", model: "m", dryRun: true, inputSummary: "", amountMicros: toMicros(0.3), period, caps: { dailyMicros: toMicros(10), monthlyMicros: toMicros(1000) }, dailyCapExempt: false, now: NOW }),
        ),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(33);
      expect((await store.spend(period)).day).toEqual({ spentMicros: 0, reservedMicros: toMicros(0.3) * 33 });
    } finally {
      await dropPgStore(store);
    }
  });

  it.each([11, 12, 13])("random interleavings (seed %i): budget_periods equal the ledger and the run rows", async (seed) => {
    const store = await makePgStore();
    try {
      const rnd = prng(seed);
      const days = ["2026-12-31", "2027-01-01"];
      const open: string[] = [];
      const ops: Array<Promise<unknown>> = [];
      for (let i = 0; i < 150; i++) {
        if (rnd() < 0.55 || open.length === 0) {
          const day = days[Math.floor(rnd() * 2)]!;
          const id = `00000000-0000-4000-9000-${String(seed).padStart(4, "0")}${String(i).padStart(8, "0")}`;
          ops.push(
            store.reserveRun({ runId: id, role: "writer", model: "m", dryRun: true, inputSummary: "", amountMicros: toMicros(1 + Math.floor(rnd() * 4)), period: { day, month: day.slice(0, 7) }, caps: { dailyMicros: toMicros(15), monthlyMicros: toMicros(25) }, dailyCapExempt: false, now: NOW }).then((r) => {
              if (r.ok) open.push(id);
            }),
          );
        } else {
          const id = open.splice(Math.floor(rnd() * open.length), 1)[0]!;
          const cost = Math.floor(rnd() * toMicros(6));
          ops.push(store.settleRun({ runId: id, status: "succeeded", costMicros: cost, usage: ZERO_USAGE, outcome: null, error: null, now: NOW }));
          ops.push(store.settleRun({ runId: id, status: "failed", costMicros: 1, usage: ZERO_USAGE, outcome: null, error: null, now: NOW })); // racing double settle
        }
        if (rnd() < 0.25) await Promise.all(ops.splice(0));
      }
      await Promise.all(ops);
      const { rows, periods } = await ledger(store);
      const runs = await store.recentRuns(10_000);
      for (const day of days) {
        const sum = (kind: string) => rows.filter((r) => r.day === day && r.kind === kind).reduce((a, r) => a + Number(r.s), 0);
        const p = periods.find((x) => x.period === `day:${day}`)!;
        expect(Number(p.spent), day).toBe(sum("spend"));
        expect(Number(p.reserved), day).toBe(sum("reserve") + sum("release"));
        expect(Number(p.spent)).toBe(runs.filter((r) => r.period.day === day).reduce((a, r) => a + r.costMicros, 0));
      }
    } finally {
      await dropPgStore(store);
    }
  });

  it.each([
    ["negative", -2],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("FINDING: a %s cost makes settlement fail on Postgres and leaves the run 'running' with its reservation held", async (_n, cost) => {
    const store = await makePgStore();
    const h = orchHarness(costRuntime(cost), { store });
    try {
      const r = await within(h.orch.runRole("writer").catch((e: unknown) => ({ thrown: String(e) })), 10_000);
      const stuck = (await store.recentRuns(10)).filter((x) => x.status === "running");
      const spend = await store.spend(periodsFor(NOW, "UTC"));
      expect({ result: typeof r === "object" && r && "thrown" in r ? "threw" : "returned", stuck: stuck.length, reserved: spend.day.reservedMicros }).toEqual({ result: "returned", stuck: 0, reserved: 0 });
    } finally {
      h.cleanup();
      await dropPgStore(store);
    }
  });

  it("FINDING: two instances with the same AGENT_INSTANCE_ID both acquire the same job lock on Postgres", async () => {
    const store = await makePgStore();
    try {
      expect(await store.tryAcquireLock("job:pipeline:content", "agent-1", 60_000, NOW)).toBe(true);
      expect(await store.tryAcquireLock("job:pipeline:content", "agent-1", 60_000, NOW), "a second process with the same owner string").toBe(false);
    } finally {
      await dropPgStore(store);
    }
  });
});
