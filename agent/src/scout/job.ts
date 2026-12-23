/**
 * The scheduled scout job and the factory that wires the real scout (sources, fetcher,
 * orchestrator) for the CLI and the scheduler. The schedule stays ROLE_SCHEDULES.scout
 * (every 4 hours; spec: every 3 to 4 hours).
 */
import { ROLE_SCHEDULES } from "../jobs.js";
import type { Orchestrator } from "../orchestrator.js";
import { TransientError, type Job } from "../scheduler.js";
import { SafeFetcher, type FetchOptions } from "../sources/fetcher.js";
import { RobotsCache } from "../sources/robots.js";
import { sourceStateFor } from "../sources/state.js";
import type { Store } from "../store/types.js";
import { runScout, type ScoutDeps, type ScoutLimits, type ScoutReport } from "./run.js";

const HOUR = 3_600_000;

export function buildScoutDeps(opts: { store: Store; orchestrator: Pick<Orchestrator, "runRole">; repoDir: string; limits?: Partial<ScoutLimits>; fetch?: FetchOptions; clock?: () => Date; signal?: AbortSignal }): ScoutDeps {
  const state = sourceStateFor(opts.store);
  const fetcher = new SafeFetcher({ ...opts.fetch, ...(opts.signal ? { signal: opts.signal } : {}) });
  return {
    store: opts.store,
    state,
    orchestrator: opts.orchestrator,
    repoDir: opts.repoDir,
    ...(opts.limits ? { limits: opts.limits } : {}),
    ...(opts.clock ? { clock: opts.clock } : {}),
    detect: { fetcher, robots: new RobotsCache(fetcher), store: opts.store, state, now: opts.clock ?? (() => new Date()) },
  };
}

/** Builds fresh deps per run so robots.txt is re-read each scan and the abort signal is the run's. */
export function scoutJob(make: (signal: AbortSignal) => ScoutDeps, onReport?: (r: ScoutReport) => void): Job {
  return {
    name: "role:scout",
    schedule: ROLE_SCHEDULES.scout,
    lockTtlMs: 15 * 60_000,
    // Fetching is paced (spread) and the model calls are capped; this is the outer bound.
    maxRuntimeMs: 2 * HOUR,
    retry: { attempts: 4, baseDelayMs: 60_000 },
    async run(signal) {
      const report = await runScout(make(signal), { dryRun: false, signal });
      onReport?.(report);
      if (report.transient) throw new TransientError(report.errors.join("; ").slice(0, 300) || "scout model step failed transiently");
    },
  };
}

/** Optional overrides from the environment (AGENT_SCOUT_MAX_SOURCES, _SPREAD_MS, _MAX_LLM_CALLS, _MAX_CHARS_PER_CALL). */
export function limitsFromEnv(env: NodeJS.ProcessEnv): Partial<ScoutLimits> {
  const num = (k: string): number | undefined => {
    const v = env[k];
    if (v === undefined || v === "") return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${k} must be a non-negative number`);
    return n;
  };
  const out: Partial<ScoutLimits> = {};
  const set = <K extends keyof ScoutLimits>(k: K, v: number | undefined) => {
    if (v !== undefined) out[k] = v as ScoutLimits[K];
  };
  set("maxSources", num("AGENT_SCOUT_MAX_SOURCES"));
  set("spreadMs", num("AGENT_SCOUT_SPREAD_MS"));
  set("maxLlmCalls", num("AGENT_SCOUT_MAX_LLM_CALLS"));
  set("maxCharsPerCall", num("AGENT_SCOUT_MAX_CHARS_PER_CALL"));
  return out;
}
