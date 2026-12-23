/**
 * The AuditStore contract on Postgres (migration 007). Uses TEST_DATABASE_URL (run-all starts a
 * throwaway database); skipped with a message when none is reachable. Each test gets a schema.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, describe, it } from "vitest";
import { PostgresAuditStore } from "../src/audit/store-postgres.js";
import { migrate } from "../src/store/migrate.js";
import { PostgresStore } from "../src/store/postgres.js";
import { auditStoreContract } from "./audit-store.contract.js";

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

if (!available) {
  console.warn(`[audit-store.postgres] SKIPPED: no Postgres at ${URL.replace(/:[^:@/]+@/, ":***@")}`);
  // A file with no tests fails a plain `vitest run`; report the skip instead.
  describe.skip("AuditStore contract on Postgres", () => it("needs a reachable Postgres", () => undefined));
} else {
  auditStoreContract("postgres", async () => {
    const schema = `a_${randomBytes(6).toString("hex")}`;
    const admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`create schema ${schema}`);
    await admin.end();
    const store = PostgresStore.connect(URL, { options: `-c search_path=${schema}`, max: 5 });
    await migrate(store.rawPool);
    opened.push({ store, schema });
    return new PostgresAuditStore(store.rawPool);
  });
}
