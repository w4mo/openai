import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { periodsFor, toMicros } from "../../src/budget.js";
import type { ReportConfig } from "../../src/reports/gather.js";
import type { ReportExtras } from "../../src/reports/types.js";
import type { RoleId } from "../../src/roles/ids.js";
import type { MemoryStore } from "../../src/store/memory.js";
import type { RunStatus, TokenUsage, TopicRecord } from "../../src/store/types.js";

export const TZ = "Europe/Istanbul";
export const NOW = new Date("2026-12-23T00:10:00+03:00");

export const config = (repoDir = "/nonexistent", timeZone = TZ): ReportConfig => ({ timeZone, repoDir, budget: { monthlyUsd: 200, dailyUsd: 10 } });

/** Local Istanbul time (UTC+3 in winter) as a Date. */
export const at = (day: string, hms: string): Date => new Date(`${day}T${hms}+03:00`);

export interface SeedRun {
  role: RoleId;
  start: Date;
  end?: Date | null;
  status: Exclude<RunStatus, "refused" | "running"> | "refused" | "running";
  cost?: number;
  error?: string | null;
  outcome?: unknown;
  dryRun?: boolean;
  usage?: Partial<TokenUsage>;
  id?: string;
  timeZone?: string;
  model?: string;
}

const MODELS: Record<RoleId, string> = { scout: "claude-haiku-5-5", writer: "claude-opus-5-5", verifier: "claude-sonnet-5-5", auditor: "claude-opus-5-5" };

export async function seedRun(store: MemoryStore, r: SeedRun): Promise<string> {
  const runId = r.id ?? `run-${r.start.toISOString()}-${r.role}`;
  const period = periodsFor(r.start, r.timeZone ?? TZ);
  const res = await store.reserveRun({
    runId,
    role: r.role,
    model: r.model ?? MODELS[r.role],
    dryRun: r.dryRun ?? false,
    inputSummary: "seed",
    amountMicros: toMicros(0.5),
    period,
    caps: r.status === "refused" ? { dailyMicros: 1, monthlyMicros: toMicros(1000) } : { dailyMicros: toMicros(1000), monthlyMicros: toMicros(1000) },
    dailyCapExempt: false,
    now: r.start,
  });
  if (r.status === "refused") {
    expect(res.ok).toBe(false);
    return runId;
  }
  if (r.status === "running") return runId;
  await store.settleRun({
    runId,
    status: r.status,
    costMicros: toMicros(r.cost ?? 0),
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, ...r.usage },
    outcome: r.outcome ?? null,
    error: r.error ?? null,
    now: r.end ?? new Date(r.start.getTime() + 60_000),
  });
  return runId;
}

export const event = (store: MemoryStore, type: string, severity: "info" | "warning" | "critical", message: string, now: Date, runId: string | null = null, details: unknown = null) =>
  store.recordEvent({ runId, type, severity, message, details, now });

export function topic(id: number, title: string, score: number, createdAt: Date, status: TopicRecord["status"] = "queued"): TopicRecord {
  return { id, title, summary: null, score, status, dedupeKey: `k${id}`, sourceItemIds: [], claimedBy: null, claimedAt: null, attempts: 0, createdAt, statusReason: null };
}

export const FULL_EXTRAS = (over: Partial<ReportExtras> = {}): ReportExtras => ({
  posts: async () => [],
  verifications: async () => [],
  topics: async () => [],
  queueLength: async () => 0,
  sourceScans: async () => 0,
  newSourceItems: async () => 0,
  ...over,
});

const GOLDEN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "golden");

/** Compares with test/reports/golden/<name>; UPDATE_GOLDEN=1 rewrites the file. */
export function expectGolden(name: string, actual: string): void {
  const file = path.join(GOLDEN_DIR, name);
  if (process.env.UPDATE_GOLDEN === "1") {
    fs.mkdirSync(GOLDEN_DIR, { recursive: true });
    fs.writeFileSync(file, actual);
  }
  expect(actual).toBe(fs.readFileSync(file, "utf8"));
}
