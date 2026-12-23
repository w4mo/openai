/**
 * Runs the Store contract against a real Postgres. Uses TEST_DATABASE_URL, or the
 * docker-compose.dev.yml database. Each test gets a fresh schema. Skipped, with a
 * message, when no database is reachable.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { periodsFor, toMicros } from "../src/budget.js";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { FakeRuntime } from "../src/runtime/fake.js";
import { migrate } from "../src/store/migrate.js";
import { PostgresStore } from "../src/store/postgres.js";
import type { Store } from "../src/store/types.js";
import { makeTempRepo, rmrf, roles, TEST_CONFIG } from "./helpers.js";
import { storeContract } from "./store.contract.js";

const URL = process.env.TEST_DATABASE_URL ?? "postgres://agent:agent-dev-only@127.0.0.1:54329/model_ledger_agent";

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
  try {
    await client.connect();
    await client.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available) {
  console.warn(`[store.postgres] SKIPPED: no Postgres at ${URL.replace(/:[^:@/]+@/, ":***@")}. Start it with: npm run db:up`);
}

const schemas = new Map<Store, string>();

async function makeStore(): Promise<Store> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const store = PostgresStore.connect(URL, { options: `-c search_path=${schema}`, max: 25 });
  await migrate(store.rawPool);
  schemas.set(store, schema);
  return store;
}

async function dropStore(store: Store): Promise<void> {
  await store.close();
  const schema = schemas.get(store);
  if (!schema) return;
  const admin = new pg.Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`drop schema ${schema} cascade`);
  await admin.end();
}

if (available) {
  storeContract("postgres", makeStore, dropStore);

  describe("postgres migrations", () => {
    it("are idempotent and recorded", async () => {
      const store = (await makeStore()) as PostgresStore;
      try {
        expect(await migrate(store.rawPool)).toEqual([]);
        const r = await store.rawPool.query("select version from schema_migrations order by version");
        expect(r.rows.map((x) => x.version)).toEqual(["001_init.sql", "002_pipeline_reports.sql", "003_hardening.sql", "004_scout_sources.sql", "005_topic_details.sql", "006_search_console.sql", "007_audit.sql", "008_deploy_outbox.sql"]);
      } finally {
        await dropStore(store);
      }
    });
  });

  describe("search console tables (migration 006)", () => {
    it("exist with their constraints: length caps, non-negative counts, unique keys", async () => {
      const store = (await makeStore()) as PostgresStore;
      try {
        const pool = store.rawPool;
        await expect(pool.query("insert into search_target_daily values ('2026-12-01','TUR',$1,1,1,0.1,5)", ["q".repeat(201)])).rejects.toThrow(/check/);
        await expect(pool.query("insert into search_target_daily values ('2026-12-01','TUR','openai',-1,1,0.1,5)")).rejects.toThrow(/check/);
        await expect(pool.query("insert into search_top_daily values ('2026-12-01','sql','','k',1,1,1,0.1,5)")).rejects.toThrow(/check/);
        await expect(pool.query("insert into search_runs (run_day,status,finished_at) values ('2026-12-01','weird',now())")).rejects.toThrow(/check/);
        await pool.query("insert into search_target_daily values ('2026-12-01','TUR','openai',1,1,0.1,5)");
        await expect(pool.query("insert into search_target_daily values ('2026-12-01','TUR','openai',1,1,0.1,5)")).rejects.toThrow(/duplicate/);
      } finally {
        await dropStore(store);
      }
    });

    it("concurrent writers of the same day end with exactly one consistent copy of it", async () => {
      const store = await makeStore();
      try {
        const now = new Date("2026-12-22T10:00:00Z");
        const write = (position: number) =>
          store.saveSearchDay({
            day: "2026-12-19",
            now,
            target: [{ country: "TUR", query: "openai", clicks: 1, impressions: 10, ctr: 0.1, position }],
            topQueries: [{ kind: "query", country: "TUR", key: "openai", rank: 1, clicks: 1, impressions: 10, ctr: 0.1, position }],
          });
        await Promise.all([write(10), write(20), write(30), write(40)]);
        const [day] = await store.searchDays("2026-12-19", "2026-12-19");
        expect(day!.target).toHaveLength(1);
        expect(day!.top).toHaveLength(1);
        expect(day!.target[0]!.position).toBe(day!.top[0]!.position);
      } finally {
        await dropStore(store);
      }
    });
  });

  describe("orchestrator on postgres", () => {
    it("parallel runs on separate working copies keep totals exact and respect the daily cap", async () => {
      const store = await makeStore();
      const now = new Date("2026-12-22T10:00:00Z");
      const repos: string[] = [];
      try {
        const costs = [0.11, 0.22, 0.33, 0.44, 0.55, 0.66, 0.77, 0.88];
        const runs = costs.map((usd) => {
          const repo = makeTempRepo();
          repos.push(repo);
          return new Orchestrator({
            config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd }, dailyUsd: 3 }, dryRun: true, timeZone: "UTC", instanceId: `t${usd}`, repoDir: repo },
            roles: roles(),
            store,
            runtime: new FakeRuntime([{ kind: "cost", usd }]),
            notifier: new MemoryNotifier(),
            clock: () => now,
          }).runRole("verifier");
        });
        const results = await Promise.all(runs);
        const ran = results.filter((r) => r.status === "succeeded");
        expect(ran.length).toBeGreaterThanOrEqual(2);
        expect(ran.length + results.filter((r) => r.refusedReason === "daily_cap").length).toBe(costs.length);
        const spent = ran.reduce((a, r) => a + toMicros(r.costUsd), 0);
        const totals = await store.spend(periodsFor(now, "UTC"));
        expect(totals.day).toEqual({ spentMicros: spent, reservedMicros: 0 });
        // The ledger reconciles with the totals.
        const ledger = await (store as PostgresStore).rawPool.query("select coalesce(sum(amount_micros), 0)::bigint as s from spend_ledger where kind = 'spend'");
        expect(Number(ledger.rows[0].s)).toBe(spent);
      } finally {
        repos.forEach(rmrf);
        await dropStore(store);
      }
    });
  });
} else {
  describe.skip("postgres store (no database reachable)", () => {
    it("skipped", () => undefined);
  });
}
