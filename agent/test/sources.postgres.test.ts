/**
 * Registry sync and scout state on a real Postgres (migration 004). Uses TEST_DATABASE_URL
 * or the docker-compose.dev.yml database; each test gets a fresh schema. Skipped, with a
 * message, when no database is reachable.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { loadRegistry, syncRegistry } from "../src/sources/registry.js";
import { migrate } from "../src/store/migrate.js";
import { PostgresStore } from "../src/store/postgres.js";
import type { Store } from "../src/store/types.js";
import { sourcesContract } from "./sources.contract.js";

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
if (!available) console.warn("[sources.postgres] SKIPPED: no Postgres reachable. Start it with: npm run db:up");

const schemas = new Map<Store, string>();

async function makeStore(): Promise<Store> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const store = PostgresStore.connect(URL, { options: `-c search_path=${schema}`, max: 5 });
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
  sourcesContract("postgres", makeStore, dropStore);

  describe("postgres: the real seed file", () => {
    it("syncs idempotently and migration 004 adds the scout tables", async () => {
      const store = await makeStore();
      try {
        const defs = loadRegistry();
        expect((await syncRegistry(store, defs)).added).toHaveLength(defs.length);
        expect(await syncRegistry(store, defs)).toMatchObject({ added: [], updated: [], disabled: [], reenabled: [], unchanged: defs.length });
        const tables = (await (store as PostgresStore).rawPool.query("select table_name from information_schema.tables where table_schema = current_schema()")).rows.map((r) => r.table_name);
        expect(tables).toEqual(expect.arrayContaining(["source_state", "topic_evidence"]));
      } finally {
        await dropStore(store);
      }
    });
  });
} else {
  describe("postgres sources (skipped)", () => {
    it.skip("needs a database", () => expect(true).toBe(true));
  });
}
