/**
 * Shared fixtures for the adversarial suites (task 3.T1): an orchestrator harness on
 * the fake runtime, a custom-runtime hook for interleaving, seeded fake secrets and a
 * scanner that walks every persisted and emitted string.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { MemoryNotifier, type NotifyEvent } from "../../src/notify.js";
import { Orchestrator, type OrchestratorDeps } from "../../src/orchestrator.js";
import type { RoleId } from "../../src/roles/ids.js";
import type { RoleDefinition } from "../../src/roles/registry.js";
import { FakeRuntime, type FakeScript } from "../../src/runtime/fake.js";
import type { AgentRuntime, RuntimeResult } from "../../src/runtime/types.js";
import { MemoryStore } from "../../src/store/memory.js";
import { migrate } from "../../src/store/migrate.js";
import { PostgresStore } from "../../src/store/postgres.js";
import { ZERO_USAGE, type Store } from "../../src/store/types.js";
import { makeTempRepo, rmrf, roles, TEST_CONFIG } from "../helpers.js";

export const NOW = new Date("2026-12-22T10:00:00Z");

export interface OrchHarness {
  orch: Orchestrator;
  store: Store;
  notifier: MemoryNotifier;
  runtime: AgentRuntime;
  roles: Record<RoleId, RoleDefinition>;
  repo: string;
  file(rel: string): string;
  cleanup(): void;
}

export function orchHarness(
  script: FakeScript | AgentRuntime,
  opts: {
    store?: Store;
    roles?: Partial<Record<RoleId, Partial<Omit<RoleDefinition, "limits">> & { limits?: Partial<RoleDefinition["limits"]> }>>;
    budget?: Partial<OrchestratorDeps["config"]["budget"]>;
    clock?: () => Date;
    repo?: string;
    timeZone?: string;
  } = {},
): OrchHarness {
  const repo = opts.repo ?? makeTempRepo();
  const R = roles();
  for (const [id, patch] of Object.entries(opts.roles ?? {})) {
    const { limits, ...rest } = patch ?? {};
    Object.assign(R[id as RoleId], rest);
    if (limits) R[id as RoleId].limits = { ...R[id as RoleId].limits, ...limits };
  }
  const store = opts.store ?? new MemoryStore();
  const notifier = new MemoryNotifier();
  const runtime = typeof script === "object" && script !== null && "run" in script ? script : new FakeRuntime(script as FakeScript);
  const orch = new Orchestrator({
    config: {
      budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd }, ...opts.budget },
      dryRun: true,
      timeZone: opts.timeZone ?? "UTC",
      instanceId: "adv",
      repoDir: repo,
    },
    roles: R,
    store,
    runtime,
    notifier,
    clock: opts.clock ?? (() => NOW),
  });
  return { orch, store, notifier, runtime, roles: R, repo, file: (rel) => path.join(repo, rel), cleanup: () => rmrf(repo) };
}

export const read = (p: string): string | null => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);

// ---------------------------------------------------------------- secrets --

/** Fake secrets with realistic shapes. Registered for redaction via loadConfig in the suites that need it. */
export const FAKE_API_KEY = `sk-ant-api03-ADVERSARIAL${randomBytes(12).toString("hex")}`;
export const FAKE_DB_PASSWORD = `Pw${randomBytes(10).toString("hex")}Zz`;
export const FAKE_DATABASE_URL = `postgres://agent:${FAKE_DB_PASSWORD}@db:5432/model_ledger_agent`;

/** Every string reachable from a value (deep), for leak scanning. */
export function allStrings(value: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object") {
    if (seen.has(value)) return out;
    seen.add(value);
    if (value instanceof Date) return out;
    for (const v of Array.isArray(value) ? value : Object.values(value)) allStrings(v, out, seen);
    if (!Array.isArray(value)) for (const k of Object.keys(value)) out.push(k);
  }
  return out;
}

/** Collects everything a store and notifier hold that leaves the process. */
export async function persistedStrings(store: Store, notifier: MemoryNotifier | { events: NotifyEvent[] }): Promise<string[]> {
  const events = await store.recentEvents(10_000);
  const runs = await store.recentRuns(10_000);
  return [
    ...allStrings(events),
    ...allStrings(runs),
    ...allStrings(notifier.events),
    ...notifier.events.map((e) => JSON.stringify(e)),
    ...events.map((e) => JSON.stringify(e.details)),
  ];
}

export function leaks(strings: readonly string[], secrets: readonly string[]): string[] {
  return strings.filter((s) => secrets.some((sec) => s.includes(sec))).map((s) => s.slice(0, 200));
}

// ------------------------------------------------------------- postgres ----

export const PG_URL = process.env.TEST_DATABASE_URL ?? "postgres://agent:agent-dev-only@127.0.0.1:54329/model_ledger_agent";

export async function pgReachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: PG_URL, connectionTimeoutMillis: 2_000 });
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

const schemas = new Map<Store, string>();

export async function makePgStore(): Promise<PostgresStore> {
  const schema = `adv_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const store = PostgresStore.connect(PG_URL, { options: `-c search_path=${schema}`, max: 30 });
  await migrate(store.rawPool);
  schemas.set(store, schema);
  return store;
}

export async function dropPgStore(store: Store): Promise<void> {
  await store.close();
  const schema = schemas.get(store);
  if (!schema) return;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`drop schema ${schema} cascade`);
  await admin.end();
}

/** Deterministic PRNG for property-style tests (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A runtime that "succeeds" and reports the given cost. */
export function costRuntime(costUsd: number | null, extra: Partial<RuntimeResult> = {}): AgentRuntime {
  return {
    async run(): Promise<RuntimeResult> {
      return { status: "success", costUsd, usage: ZERO_USAGE, numTurns: 1, text: "ok", structuredOutput: undefined, errors: [], transient: false, authSource: "t", apiContact: "made", firstModelOutputAt: Date.now(), ...extra };
    },
  };
}

/** Resolves to "timeout" if p does not settle within ms (real time). */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  let t: NodeJS.Timeout | undefined;
  const timer = new Promise<"timeout">((resolve) => {
    t = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([p, timer]);
  } finally {
    clearTimeout(t);
  }
}
