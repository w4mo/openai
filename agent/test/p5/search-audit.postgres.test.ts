/**
 * 5.T1 on Postgres (migrations 006 and 007): the daily Search Console job's re-fetch and hostile
 * strings against the real tables, parity with the memory store, and the code-change halt with
 * an active deployment. Uses TEST_DATABASE_URL (run-all starts a throwaway database); skipped
 * with a message when none is reachable. Each test gets its own schema.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { auditCommand } from "../../src/audit/command.js";
import { PostgresAuditStore } from "../../src/audit/store-postgres.js";
import type { AgentConfig } from "../../src/config/env.js";
import { FakeSearchProvider, type FakeDayRow } from "../../src/gsc/fake.js";
import { runSearchSync } from "../../src/gsc/job.js";
import { MemoryStore } from "../../src/store/memory.js";
import { migrate } from "../../src/store/migrate.js";
import { PostgresStore } from "../../src/store/postgres.js";
import type { Store } from "../../src/store/types.js";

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
const opened: Array<{ store: PostgresStore; schema: string }> = [];

afterAll(async () => {
  for (const { store, schema } of opened) {
    await store.close();
    const admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  }
});

async function fresh(): Promise<PostgresStore> {
  const schema = `p5_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const store = PostgresStore.connect(URL, { options: `-c search_path=${schema}`, max: 5 });
  await migrate(store.rawPool);
  opened.push({ store, schema });
  return store;
}

const CFG = { targetQuery: "openai", countries: ["TUR", "USA"], sitemapUrl: "https://openai.com.tr/sitemap.xml", property: "sc-domain:openai.com.tr", refetchDays: 3, backfillDays: 5, topRows: 10, inspectionsPerRun: 2 };
const sitemap = (urls: string[]) => (async () => new Response(`<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`, { status: 200 })) as unknown as typeof fetch;
const HOSTILE_QUERIES = ["openai\u0000null", "openai\n## başlık", "'; drop table search_days; --", "openai ‮esrever", "x".repeat(400), "İSTANBUL openai ğüşöç"];
const row = (q: string, impressions: number, country = "TUR"): FakeDayRow => ({ date: "2026-12-18", query: q, page: "https://openai.com.tr/", country, clicks: 1, impressions, position: 12.5 });

async function syncTwice(store: Store) {
  const now = () => new Date("2026-12-22T18:00:00Z");
  const index = { "https://openai.com.tr/a/": { verdict: "PASS", coverageState: "Submitted and indexed" }, "https://openai.com.tr/b/": { verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed" } };
  await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [row("openai", 10), ...HOSTILE_QUERIES.map((q, i) => row(q, 5 + i))], finalThrough: "2026-12-19", index }), config: CFG, fetchImpl: sitemap(Object.keys(index)), now });
  await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [row("openai", 15), ...HOSTILE_QUERIES.map((q, i) => row(q, 5 + i))], finalThrough: "2026-12-19", index }), config: CFG, fetchImpl: sitemap(Object.keys(index)), now });
  const days = await store.searchDays("2026-12-18", "2026-12-18");
  const strip = (d: (typeof days)[number]) => ({ ...d, targetFetchedAt: null, queriesFetchedAt: null, pagesFetchedAt: null, top: [...d.top].sort((a, b) => a.kind.localeCompare(b.kind) || a.country.localeCompare(b.country) || a.rank - b.rank) });
  return { days: days.map(strip), index: (await store.latestIndexStatuses("2026-12-22")).map((r) => ({ url: r.url, verdict: r.verdict, day: r.checkedDay })), runs: (await store.searchRuns("2026-12-22", "2026-12-22")).map((r) => ({ status: r.status, inspected: r.inspected, errors: r.errors })) };
}

if (!available) {
  console.warn(`[p5 search-audit.postgres] SKIPPED: no Postgres at ${URL.replace(/:[^:@/]+@/, ":***@")}`);
  describe.skip("p5 on Postgres", () => it("needs a reachable Postgres", () => undefined));
} else {
  describe("p5 on Postgres", () => {
    it("a revised day is overwritten in place, hostile query strings round-trip sanitised, and Postgres matches the memory store", async () => {
      const pgResult = await syncTwice(await fresh());
      const memResult = await syncTwice(new MemoryStore());
      expect(pgResult.days[0]!.target).toEqual([expect.objectContaining({ country: "TUR", query: "openai", impressions: 15 })]);
      const keys = pgResult.days[0]!.top.filter((t) => t.kind === "query").map((t) => t.key);
      // eslint-disable-next-line no-control-regex
      for (const k of keys) expect(k).not.toMatch(/[\u0000\n‮]/);
      expect(keys).toContain("'; drop table search_days; --");
      expect(pgResult.runs.at(-1)!.status).toBe("ok");
      expect(pgResult).toEqual(memResult);
    });

    it("clear-halt on Postgres: refused while a deployment is active, allowed (with a reason) once it is finished", async () => {
      const store = await fresh();
      const audits = new PostgresAuditStore(store.rawPool);
      const cfg = { enableAuditor: true } as unknown as AgentConfig;
      await store.setCodeChangesPaused(true, "auditor change abc: post-deploy health check failed", new Date());
      await audits.createAudit({ id: "00000000-0000-4000-8000-000000000001", dryRun: false, now: new Date() });
      const d = await audits.createDeployment({ auditId: "00000000-0000-4000-8000-000000000001", runId: null, baseCommit: "a".repeat(40), commit: "b".repeat(40), phase: "merged", liveBefore: null, preSitemap: [] }, new Date());
      const out: string[] = [];
      expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], { reason: "checked by hand" }, (l) => out.push(l))).toBe(1);
      expect((await store.getSystemState()).codeChangesPaused).toBe(true);
      await audits.updateDeployment(d.id, { phase: "revert_live_ok" }, new Date());
      expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], { reason: "checked by hand" }, (l) => out.push(l))).toBe(0);
      expect((await store.getSystemState()).codeChangesPaused).toBe(false);
    });
  });
}
