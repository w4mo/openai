/**
 * Scheduled jobs, with the cadences from the design spec (section 4):
 *
 *   scout              every 4 hours: deterministic scan of the source registry, a model
 *                      call only for changed sources, verified candidates queued with
 *                      structured details and per-fact evidence (src/scout)
 *   pipeline:content   twice a day, under one workspace lock (src/pipeline/content.ts):
 *                      select (deterministic scoring: new / update / entity-only, or a hub
 *                      refresh) -> claim -> writer -> content gate (one repair round) ->
 *                      deterministic checks (entity/hub pre-checks, quotes, injection
 *                      screen) -> verifier (per-file verdicts bound to content hashes, one
 *                      revision) -> publish (or, in dry-run mode, archive) -> reports
 *   pipeline:code      weekly audit (src/audit/pipeline.ts): findings, at most a few code
 *                      fixes in web/src through the code gate, merge + live health check +
 *                      automatic revert; registered ONLY when AGENT_ENABLE_AUDITOR=true
 *
 * The verifier has no schedule of its own: the content pipeline runs it per draft.
 * Transient failures (API unreachable, workspace busy) throw TransientError so the
 * scheduler retries with exponential backoff; when retries run out it notifies.
 */
import type { Orchestrator } from "./orchestrator.js";
import type { AuditPipeline } from "./audit/pipeline.js";
import type { ContentPipeline } from "./pipeline/content.js";
import type { RoleId } from "./roles/ids.js";
import { SCOUT_OUTPUT_SCHEMA } from "./scout/schema.js";
import { TransientError, type Job, type Schedule } from "./scheduler.js";

export const ROLE_SCHEDULES: Record<RoleId, Schedule> = {
  // Every 4 hours (spec: every 3 to 4 hours).
  scout: { cron: "15 */4 * * *" },
  // Twice a day (spec: once or twice a day); runs as the content pipeline.
  writer: { cron: "30 7,16 * * *" },
  // Per draft (spec: for every post); run by the content pipeline, not by time.
  verifier: { manual: true },
  // Weekly, Monday early morning; runs as the code pipeline, only when enabled.
  auditor: { cron: "0 3 * * 1" },
};

/** Scout's structured output (defined with the scout; re-exported here for existing imports). */
export { SCOUT_OUTPUT_SCHEMA } from "./scout/schema.js";

const RETRY = { attempts: 4, baseDelayMs: 60_000 };
/** Past these the job counts as stuck (health fails) and its signal is aborted; generous: a pipeline runs writer, verifier, one revision each and the gates. */
const HOUR = 3_600_000;

/** A standalone role run (scout; or any role on its own, e.g. in tests). */
export function roleJobs(orchestrator: Orchestrator, roleIds: readonly RoleId[]): Job[] {
  return roleIds.map((role) => ({
    name: `role:${role}`,
    schedule: ROLE_SCHEDULES[role],
    lockTtlMs: 15 * 60_000,
    maxRuntimeMs: 2 * HOUR,
    retry: RETRY,
    async run(signal) {
      const result = await orchestrator.runRole(role, {
        signal,
        ...(role === "scout" ? { outputSchema: SCOUT_OUTPUT_SCHEMA as unknown as Record<string, unknown> } : {}),
      });
      if (result.transient) throw new TransientError(result.error ?? result.refusedReason ?? "transient failure");
    },
  }));
}

export function pipelineJobs(deps: { content: ContentPipeline; code: AuditPipeline | null }): Job[] {
  const jobs: Job[] = [
    {
      name: "pipeline:content",
      schedule: ROLE_SCHEDULES.writer,
      lockTtlMs: 15 * 60_000,
      maxRuntimeMs: 5 * HOUR,
      retry: RETRY,
      async run(signal) {
        const out = await deps.content.run({ signal });
        if (out.transient) throw new TransientError(out.reason ?? out.status);
      },
    },
  ];
  if (deps.code) {
    const code = deps.code;
    jobs.push({
      name: "pipeline:code",
      schedule: ROLE_SCHEDULES.auditor,
      lockTtlMs: 15 * 60_000,
      // Baseline build + model run + gate (two builds, browser suites, Lighthouse) + deploy wait.
      maxRuntimeMs: 6 * HOUR,
      retry: RETRY,
      async run(signal) {
        const out = await code.run({ signal });
        if (out.transient) throw new TransientError(out.reason ?? out.status);
      },
    });
  }
  return jobs;
}
