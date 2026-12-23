/**
 * One scout pass: deterministic scan first, then (only if something changed) a bounded
 * number of model calls, then the orchestrator queues what survived verification.
 *
 *   scan -> pending changes (stored until consumed) -> batch -> runRole("scout") ->
 *   ingest (verbatim quotes, schema, injection filter) -> queueCandidate (dedupe/merge) ->
 *   clear pending
 *
 * Nothing changed: no model call, so the pass costs nothing. A change whose model step fails
 * stays pending for the next pass (cheap, no new fetch needed); a non-transient failure
 * is dropped after MAX_ATTEMPTS so one bad page cannot burn budget forever.
 */
import fs from "node:fs";
import path from "node:path";
import type { Orchestrator, RunResult } from "../orchestrator.js";
import { mergePending, type DetectDeps } from "../sources/detect.js";
import { collectPending, runScan, type ScanOptions, type ScanReport } from "../sources/scan.js";
import type { SourceStateStore } from "../sources/state.js";
import type { Store } from "../store/types.js";
import { errorMessage } from "../util/redact.js";
import { queueCandidate, type QueueAction } from "./dedupe.js";
import { ingestScoutOutput, type QueueCandidate } from "./ingest.js";
import { renderChange, scoutTask, type TrackedModel } from "./prompt.js";
import { SCOUT_OUTPUT_SCHEMA } from "./schema.js";
import type { PendingChange } from "../sources/types.js";

export const MAX_ATTEMPTS = 3;

export interface ScoutLimits {
  /** Sources fetched per scan. */
  maxSources: number;
  /** Pause between requests in ms (jittered). */
  spreadMs: number;
  /** Model calls per pass. */
  maxLlmCalls: number;
  /** Characters of source data per model call. */
  maxCharsPerCall: number;
  maxCandidatesPerCall: number;
}

export const DEFAULT_SCOUT_LIMITS: ScoutLimits = { maxSources: 50, spreadMs: 1500, maxLlmCalls: 3, maxCharsPerCall: 24_000, maxCandidatesPerCall: 8 };

export interface ScoutDeps {
  store: Store;
  state: SourceStateStore;
  orchestrator: Pick<Orchestrator, "runRole">;
  detect: DetectDeps;
  repoDir: string;
  limits?: Partial<ScoutLimits>;
  clock?: () => Date;
  sleep?: ScanOptions["sleep"];
}

export interface ScoutOptions {
  dryRun: boolean;
  /** Detect and report only; never call the model. */
  noLlm?: boolean;
  force?: boolean;
  only?: readonly string[];
  signal?: AbortSignal;
}

export interface CandidateOutcome {
  candidate: QueueCandidate;
  action: QueueAction;
}

export interface ScoutReport {
  scan: ScanReport;
  pendingAtStart: number;
  llmCalls: number;
  runs: Array<{ runId: string | null; status: string; costUsd: number; sources: string[] }>;
  outcomes: CandidateOutcome[];
  dropped: Array<{ title: string; reason: string }>;
  notes: string[];
  errors: string[];
  /** Changes still waiting after this pass (call cap, failures, or no-LLM). */
  pendingLeft: number;
  transient: boolean;
  costUsd: number;
}

/** Tracked models and companies from content/entities, for matching and for the task text. */
export function loadTracked(repoDir: string): { models: TrackedModel[]; companies: string[] } {
  const read = (dir: string): Array<Record<string, unknown>> => {
    const d = path.join(repoDir, "content", "entities", dir);
    if (!fs.existsSync(d)) return [];
    return fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try {
          // An entity's id defaults to its file name, like the site's loader does.
          return [{ id: f.slice(0, -5), ...(JSON.parse(fs.readFileSync(path.join(d, f), "utf8")) as Record<string, unknown>) }];
        } catch {
          return [];
        }
      });
  };
  return {
    models: read("models").flatMap((m) => (typeof m.id === "string" && typeof m.name === "string" ? [{ id: m.id, name: m.name, companyId: String(m.companyId ?? "") }] : [])),
    companies: read("companies").flatMap((c) => (typeof c.id === "string" ? [c.id] : [])),
  };
}

function batches(changes: readonly PendingChange[], priorityOf: (c: PendingChange) => number, maxChars: number): PendingChange[][] {
  const sorted = [...changes].sort((a, b) => priorityOf(a) - priorityOf(b) || a.detectedAt.localeCompare(b.detectedAt));
  const out: PendingChange[][] = [];
  let cur: PendingChange[] = [];
  let size = 0;
  for (const c of sorted) {
    const n = renderChange(c).content.length;
    if (cur.length > 0 && size + n > maxChars) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(c);
    size += n;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

export async function runScout(deps: ScoutDeps, opts: ScoutOptions): Promise<ScoutReport> {
  const limits = { ...DEFAULT_SCOUT_LIMITS, ...deps.limits };
  const clock = deps.clock ?? (() => new Date());
  const { store, state } = deps;
  const scan = await runScan(deps.detect, { maxSources: limits.maxSources, spreadMs: limits.spreadMs, dryRun: opts.dryRun, force: opts.force, only: opts.only, signal: opts.signal, sleep: deps.sleep });
  const pending = await collectPending(deps.detect, scan, opts.dryRun, mergePending);
  const report: ScoutReport = { scan, pendingAtStart: pending.length, llmCalls: 0, runs: [], outcomes: [], dropped: [], notes: [], errors: [], pendingLeft: pending.length, transient: false, costUsd: 0 };

  const metas = new Map((await state.listMeta()).map((m) => [m.sourceId, m]));
  const priority = (c: PendingChange) => ["high", "normal", "low"].indexOf(metas.get(c.sourceId)?.priority ?? "normal");
  const failed = scan.results.filter((r) => r.detail.outcome === "failed").length;

  if (pending.length > 0 && !opts.noLlm) {
    const tracked = loadTracked(deps.repoDir);
    const known = { modelIds: new Set(tracked.models.map((m) => m.id)), companyIds: new Set(tracked.companies) };
    const task = scoutTask({ tracked: tracked.models, companies: tracked.companies, maxCandidates: limits.maxCandidatesPerCall });
    for (const batch of batches(pending, priority, limits.maxCharsPerCall).slice(0, limits.maxLlmCalls)) {
      if (opts.signal?.aborted) break;
      report.llmCalls += 1;
      let result: RunResult;
      try {
        result = await deps.orchestrator.runRole("scout", {
          task,
          data: batch.map(renderChange),
          outputSchema: SCOUT_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
          dryRun: opts.dryRun,
          signal: opts.signal,
        });
      } catch (e) {
        report.errors.push(`scout run threw: ${errorMessage(e)}`);
        report.transient = true;
        continue;
      }
      report.costUsd += result.costUsd;
      report.runs.push({ runId: result.runId, status: result.status, costUsd: result.costUsd, sources: batch.map((b) => b.registryId) });

      let done = false;
      if (result.status === "succeeded" && result.structuredOutput !== undefined) {
        const ing = ingestScoutOutput(result.structuredOutput, batch, known);
        if (ing.malformed) {
          report.errors.push("scout output did not match the schema");
        } else {
          done = true;
          report.dropped.push(...ing.dropped);
          if (ing.notes) report.notes.push(ing.notes);
          for (const cand of ing.candidates) {
            const action = await queueCandidate({ store, state }, cand, { now: clock(), dryRun: opts.dryRun });
            report.outcomes.push({ candidate: cand, action });
          }
        }
      } else {
        report.errors.push(`scout run ${result.status}${result.error ? `: ${result.error.slice(0, 200)}` : ""}`);
        if (result.transient) report.transient = true;
      }

      if (opts.dryRun) {
        if (done) report.pendingLeft -= batch.length;
        continue;
      }
      for (const c of batch) {
        if (done) {
          await state.patchFetchState(c.sourceId, { pending: null });
          report.pendingLeft -= 1;
        } else if (!result.transient) {
          const attempts = (c.attempts ?? 0) + 1;
          if (attempts >= MAX_ATTEMPTS) {
            await state.patchFetchState(c.sourceId, { pending: null });
            await store.recordEvent({ runId: result.runId, type: "scout_change_dropped", severity: "warning", message: `change on ${c.registryId} dropped after ${attempts} failed scout runs`, details: { sourceId: c.sourceId }, now: clock() });
            report.pendingLeft -= 1;
          } else await state.patchFetchState(c.sourceId, { pending: { ...c, attempts } });
        }
      }
    }
  }

  if (!opts.dryRun) {
    const injection = report.dropped.filter((d) => d.reason.includes("instructions")).length;
    await store.recordEvent({
      runId: null,
      type: "scout_scan",
      severity: "info",
      message: `scout pass: ${scan.checked} source(s) checked, ${failed} failed, ${pending.length} change(s) pending, ${report.llmCalls} model call(s), ${report.outcomes.filter((o) => o.action.action === "created" || o.action.action === "followup").length} topic(s) queued`,
      details: { checked: scan.checked, due: scan.due, deferred: scan.deferred, failed, llmCalls: report.llmCalls, costUsd: report.costUsd, dropped: report.dropped.length },
      now: clock(),
    });
    if (injection > 0) {
      await store.recordEvent({ runId: null, type: "scout_injection_suspected", severity: "warning", message: `${injection} candidate fact(s) dropped because they looked like instructions embedded in a source page`, details: { dropped: report.dropped.filter((d) => d.reason.includes("instructions")).slice(0, 5) }, now: clock() });
    }
  }
  return report;
}
