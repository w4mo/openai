/**
 * One scan: pick the enabled sources that are due, check them one at a time with a pause
 * between requests (consecutive requests go to different hosts where possible), and return
 * what each check found. Caps: at most `maxSources` per scan; the rest wait for the next one
 * (due sources that never get a turn are the ones checked longest ago, so nothing starves).
 * No model is involved here.
 */
import type { SourceRecord } from "../store/types.js";
import { checkSource, type CheckResult, type DetectDeps } from "./detect.js";
import type { SourceMeta } from "./state.js";
import { PRIORITIES, type PendingChange } from "./types.js";

export interface ScanOptions {
  maxSources: number;
  /** Pause between two requests, with up to 50% jitter added. 0 in tests. */
  spreadMs: number;
  dryRun: boolean;
  /** Ignore next-check times (CLI `check`). */
  force?: boolean;
  /** Only these registry ids (CLI `check <id>`). */
  only?: readonly string[];
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ScanReport {
  enabledSources: number;
  due: number;
  checked: number;
  /** Due but over the per-scan cap. */
  deferred: number;
  results: CheckResult[];
}

export const realSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const hostOf = (u: string): string => new URL(u).hostname;

/** Spreads same-host sources apart: round-robin over hosts, keeping the incoming order within a host. */
export function interleaveByHost<T extends { url: string }>(items: readonly T[]): T[] {
  const byHost = new Map<string, T[]>();
  for (const it of items) {
    const h = hostOf(it.url);
    byHost.set(h, [...(byHost.get(h) ?? []), it]);
  }
  const out: T[] = [];
  for (let i = 0; out.length < items.length; i += 1) for (const list of byHost.values()) if (list[i]) out.push(list[i]!);
  return out;
}

export async function runScan(deps: DetectDeps, opts: ScanOptions): Promise<ScanReport> {
  const now = deps.now();
  const sources = await deps.store.listSources();
  const metas = new Map((await deps.state.listMeta()).map((m) => [m.sourceId, m]));
  const enabled = sources.filter((s) => s.enabled && metas.has(s.id));
  const only = opts.only ? new Set(opts.only) : null;
  const candidates = enabled.filter((s) => {
    const m = metas.get(s.id)!;
    if (only) return only.has(m.registryId);
    return opts.force || !m.nextCheckAt || m.nextCheckAt <= now;
  });
  const rank = (p: SourceMeta["priority"]) => PRIORITIES.indexOf(p);
  const ordered = [...candidates].sort((a, b) => {
    const ma = metas.get(a.id)!;
    const mb = metas.get(b.id)!;
    return rank(ma.priority) - rank(mb.priority) || (a.lastCheckedAt?.getTime() ?? 0) - (b.lastCheckedAt?.getTime() ?? 0) || a.id - b.id;
  });
  const chosen = interleaveByHost(ordered.slice(0, opts.maxSources));
  const sleep = opts.sleep ?? realSleep;
  const results: CheckResult[] = [];
  for (const [i, src] of chosen.entries()) {
    if (opts.signal?.aborted) break;
    if (i > 0 && opts.spreadMs > 0) await sleep(Math.round(opts.spreadMs * (1 + Math.random() * 0.5)), opts.signal);
    results.push(await checkSource(deps, src as SourceRecord, metas.get(src.id)!, { dryRun: opts.dryRun }));
  }
  return { enabledSources: enabled.length, due: candidates.length, checked: results.length, deferred: Math.max(0, candidates.length - results.length), results };
}

/**
 * Changes waiting for the scout step: those stored by earlier scans (their LLM step did
 * not finish) plus, in a dry run (which stores nothing), the ones this scan found.
 */
export async function collectPending(deps: Pick<DetectDeps, "state" | "store">, report: ScanReport, dryRun: boolean, merge: (a: PendingChange | null, b: PendingChange) => PendingChange): Promise<PendingChange[]> {
  const enabled = new Set((await deps.store.listSources()).filter((s) => s.enabled).map((s) => s.id));
  const byId = new Map<number, PendingChange>();
  for (const m of await deps.state.listMeta()) if (m.pending && enabled.has(m.sourceId)) byId.set(m.sourceId, m.pending);
  if (dryRun) for (const r of report.results) if (r.change) byId.set(r.sourceId, merge(byId.get(r.sourceId) ?? null, r.change));
  return [...byId.values()].sort((a, b) => a.detectedAt.localeCompare(b.detectedAt) || a.sourceId - b.sourceId);
}
