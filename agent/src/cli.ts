/**
 * CLI entry point.
 *
 *   agent run <role> [--dry-run] [--task "..."]   run one role once (its own workspace lock)
 *   agent pipeline [content|code] [--dry-run]     run a pipeline once (lock across run+verify+publish)
 *   agent status                                  halted state, spend, recent runs
 *   agent health                                  exit 1 unless the scheduler heartbeat is fresh
 *   agent halt [reason...] | agent resume         stop or restart all runs
 *   agent migrate                                 apply database migrations
 *   agent report [--date YYYY-MM-DD | --month YYYY-MM] [--write]   print (and optionally write) a report
 *   agent gsc-check                               Search Console connection check (credentials, property access, latest data date)
 *   agent revert <sha> --reason text [--dry-run]  revert a commit on main with a new commit
 *   agent publish-status                          publishing state
 *   agent audit status | findings [id] | clear-halt --reason text   auditor state; clear the code-change halt
 *   agent sources list | check <id> [--dry-run] | sync | enable <id> | disable <id>   the scout's source registry
 *   agent scout [--dry-run] [--no-llm] [--force]  one scout pass (scan changed sources, then the model step)
 *   agent dry-run-summary [--days 7] [--json]      the dry-run week: would-publish drafts, abandons, costs, source failures, go/no-go
 *   agent scheduler                               run scheduled jobs until SIGINT/SIGTERM
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { formatUsd, periodsFor, toMicros } from "./budget.js";
import { ConfigError, loadConfig, type AgentConfig } from "./config/env.js";
import { pipelineJobs } from "./jobs.js";
import { ConsoleNotifier, type Notifier } from "./notify.js";
import { Orchestrator } from "./orchestrator.js";
import { ContentPipeline } from "./pipeline/index.js";
import { buildAuditPipeline } from "./audit/wire.js";
import { auditCommand } from "./audit/command.js";
import { createPublisher } from "./publish/index.js";
import { gateRunnerFor } from "./publish/gates.js";
import { NpmContentChecker } from "./pipeline/content-check.js";
import { CONTENT_PROMPTS } from "./roles/content-tasks.js";
import { gscCheckCommand } from "./gsc/command.js";
import { searchJob } from "./gsc/job.js";
import { createSearchProvider } from "./gsc/provider.js";
import { reportCommand } from "./reports/command.js";
import { reportJobs } from "./reports/jobs.js";
import { isRoleId, ROLE_IDS } from "./roles/ids.js";
import { buildRoles } from "./roles/registry.js";
import { ClaudeRuntime } from "./runtime/claude.js";
import { terminateAllRuns } from "./runtime/containment.js";
import { Scheduler, SCHEDULER_HEARTBEAT, type HeartbeatDetails } from "./scheduler.js";
import { scoutCommand, sourcesCommand } from "./scout/command.js";
import { buildScoutDeps, limitsFromEnv, scoutJob } from "./scout/job.js";
import { loadRegistry, syncRegistry } from "./sources/registry.js";
import { sourceStateFor } from "./sources/state.js";
import { DryRunArchive } from "./dryrun/archive.js";
import { renderDryRunSummary, summarizeDryRun } from "./dryrun/summary.js";
import { MemoryStore } from "./store/memory.js";
import { migrate } from "./store/migrate.js";
import { PostgresStore } from "./store/postgres.js";
import type { Store } from "./store/types.js";
import { errorMessage, redact } from "./util/redact.js";

const USAGE = `usage: agent <run <role> [--dry-run] [--task text] | pipeline [content|code] [--dry-run] | status | health | halt [reason] | resume | migrate | report [--date D | --month M] [--write] | sources <list|check id|sync|enable id|disable id> | scout [--dry-run] [--no-llm] [--force] | dry-run-summary [--days N] [--json] | gsc-check | scheduler | revert <sha> --reason text [--dry-run] | publish-status | audit <status|findings [id]|clear-halt --reason text>>
roles: ${ROLE_IDS.join(", ")}`;

function openStore(config: AgentConfig): Store {
  if (config.databaseUrl) return PostgresStore.connect(config.databaseUrl, {}, config.db);
  console.error("[agent] DATABASE_URL is not set: using an in-memory store (state is lost on exit)");
  return new MemoryStore();
}

/** Directories a shell role's sandbox must not read: the deploy key and its directory. */
function shellDenyRead(config: AgentConfig): string[] {
  const out = new Set<string>();
  const ssh = path.join(os.homedir(), ".ssh");
  if (fs.existsSync(ssh)) out.add(ssh);
  for (const p of [config.publish.sshKeyPath, config.publish.knownHostsPath]) if (p && fs.existsSync(p)) out.add(path.dirname(p));
  return [...out];
}

/** The dry-run archive, when the agent runs dry and an archive directory is configured. */
function archiveFor(config: AgentConfig): DryRunArchive | null {
  return config.dryRun && config.dryRunArchive.dir ? new DryRunArchive(config.dryRunArchive.dir, config.dryRunArchive.maxBytes) : null;
}

function wire(config: AgentConfig, store: Store, notifier: Notifier) {
  const roles = buildRoles(config);
  const orchestrator = new Orchestrator({ config, roles, store, runtime: new ClaudeRuntime(config), notifier, shellDenyRead: shellDenyRead(config), limits: config.publish.limits });
  // The pipelines hold the workspace lock themselves; their publisher must not take it again.
  const pipelinePublisher = createPublisher(config, { roles, store, notifier }, { useLock: false });
  const content = new ContentPipeline({
    orchestrator,
    publisher: pipelinePublisher,
    store,
    notifier,
    config: { instanceId: config.instanceId, dryRun: config.dryRun, timeZone: config.timeZone },
    maxAttempts: config.maxTopicAttempts,
    entityMaxPriceFactor: config.publish.entityMaxPriceFactor,
    // The real writer and verifier tasks, deterministic topic selection with the daily cap,
    // the content gate after every writer round (one repair round) and the injection screen.
    prompts: CONTENT_PROMPTS,
    selection: {},
    contentCheck: new NpmContentChecker(gateRunnerFor(config), config.repoDir),
    // Dry-run week: every run archived outside the clone; once a day a broken draft for the verifier.
    archive: archiveFor(config),
    brokenDraftCheck: config.dryRun && config.dryRunArchive.brokenDraftCheck,
    // Hub overview upkeep (at most one a day) under the hub pre-check limits.
    hubs: { refresh: config.hubs, check: config.publish.hubCheck },
    // The scout's per-fact evidence goes to the writer as untrusted data (it re-fetches every source).
    evidence: async (topicId) =>
      (await sourceStateFor(store).evidenceFor(topicId)).map((e) => ({ statement: e.statement, quote: e.quote, sourceUrl: e.sourceUrl, effectiveDate: e.effectiveDate ?? null, observedAt: e.observedAt.toISOString() })),
  });
  // The auditor works in its own clone (AGENT_AUDIT_DIR) with its own orchestrator; built only
  // when enabled, so a disabled auditor creates no directories and no clone.
  const audit = config.enableAuditor
    ? buildAuditPipeline({ config, store, notifier, roles, runtime: new ClaudeRuntime(config), content, shellDenyRead: shellDenyRead(config) })
    : null;
  return { roles, orchestrator, content, audit };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      task: { type: "string" },
      reason: { type: "string" },
      date: { type: "string" },
      month: { type: "string" },
      write: { type: "boolean", default: false },
      "no-llm": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      days: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (!command) {
    console.error(USAGE);
    return 2;
  }

  const config = loadConfig();
  const store = openStore(config);
  try {
    if (command === "migrate") {
      if (!(store instanceof PostgresStore)) throw new Error("migrate needs DATABASE_URL");
      const applied = await migrate(store.rawPool);
      console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
      return 0;
    }
    if (command === "health") {
      const hb = await store.getHeartbeat(SCHEDULER_HEARTBEAT);
      if (!hb) {
        console.error("unhealthy: no scheduler heartbeat recorded");
        return 1;
      }
      const ageMs = Date.now() - hb.at.getTime();
      if (ageMs > config.heartbeat.maxAgeMs) {
        console.error(`unhealthy: scheduler heartbeat is ${Math.round(ageMs / 1000)} s old (max ${config.heartbeat.maxAgeMs / 1000} s)`);
        return 1;
      }
      const details = (hb.details ?? {}) as Partial<HeartbeatDetails>;
      if (Array.isArray(details.stuck) && details.stuck.length > 0) {
        console.error(`unhealthy: job(s) running past their deadline: ${details.stuck.join(", ")}`);
        return 1;
      }
      console.log(`healthy: scheduler heartbeat ${Math.round(ageMs / 1000)} s ago`);
      return 0;
    }
    if (command === "halt") {
      const reason = rest.join(" ") || "halted by operator";
      await store.setHalted(true, reason, new Date());
      await store.recordEvent({ runId: null, type: "system_halted", severity: "critical", message: reason, details: { by: "cli" }, now: new Date() });
      console.log(`halted: ${reason}`);
      return 0;
    }
    if (command === "resume") {
      await store.setHalted(false, null, new Date());
      await store.recordEvent({ runId: null, type: "system_resumed", severity: "info", message: "resumed by operator", details: { by: "cli" }, now: new Date() });
      console.log("resumed");
      return 0;
    }
    if (command === "report") {
      return reportCommand({ store, config: { ...config, reportsDir: config.reports.dir } }, { date: values.date, month: values.month, write: values.write });
    }
    if (command === "status") {
      const state = await store.getSystemState();
      const period = periodsFor(new Date(), config.timeZone);
      const spend = await store.spend(period);
      const hb = await store.getHeartbeat(SCHEDULER_HEARTBEAT);
      console.log(`mode: ${config.mode}${config.dryRun ? " (dry run)" : ""}, auth: ${config.auth}, publish: ${config.publish.mode}, auditor: ${config.enableAuditor ? "enabled" : "disabled"}`);
      console.log(`halted: ${state.halted ? `yes, ${state.haltedReason ?? ""}` : "no"}`);
      console.log(`code changes paused: ${state.codeChangesPaused ? `yes, ${state.codeChangesPausedReason ?? ""}` : "no"}`);
      console.log(`scheduler heartbeat: ${hb ? hb.at.toISOString() : "none"}`);
      console.log(
        `today ${period.day}: spent ${formatUsd(spend.day.spentMicros)}, reserved ${formatUsd(spend.day.reservedMicros)}, cap ${formatUsd(toMicros(config.budget.dailyUsd))}`,
      );
      console.log(
        `month ${period.month}: spent ${formatUsd(spend.month.spentMicros)}, reserved ${formatUsd(spend.month.reservedMicros)}, cap ${formatUsd(toMicros(config.budget.monthlyUsd))}`,
      );
      console.log(`topics: ${JSON.stringify(await store.topicCountsByStatus())}`);
      console.log("recent runs:");
      for (const r of await store.recentRuns(10)) {
        console.log(
          `  ${r.startedAt.toISOString()} ${r.role.padEnd(8)} ${r.status.padEnd(15)} ${formatUsd(r.costMicros)}${r.dryRun ? " dry" : ""}${r.error ? `  ${r.error.slice(0, 80)}` : ""}`,
        );
      }
      return 0;
    }

    if (command === "gsc-check") return gscCheckCommand({ config: config.gsc, store });

    if (command === "sources") return sourcesCommand({ store }, rest, { dryRun: values["dry-run"] });

    if (command === "dry-run-summary") {
      const dir = config.dryRunArchive.dir;
      if (!dir) {
        console.error("AGENT_DRY_RUN_ARCHIVE_DIR is not set: there is no dry-run archive to summarise");
        return 2;
      }
      const days = Number(values.days ?? "7");
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        console.error("--days must be a whole number from 1 to 90");
        return 2;
      }
      const to = new Date();
      const from = new Date(to.getTime() - days * 86_400_000);
      const summary = summarizeDryRun({
        lines: new DryRunArchive(dir, config.dryRunArchive.maxBytes).readIndex(),
        runs: await store.runsBetween(from, to),
        checks: await store.sourceChecksBetween(from, to),
        sources: await store.listSources(),
        caps: { dailyUsd: config.budget.dailyUsd, monthlyUsd: config.budget.monthlyUsd, perRunUsd: config.budget.perRunUsd },
        from,
        to,
        timeZone: config.timeZone,
      });
      console.log(values.json ? JSON.stringify(summary, null, 2) : renderDryRunSummary(summary));
      return summary.go ? 0 : 1;
    }

    const notifier = new ConsoleNotifier();
    const { roles, orchestrator, content, audit } = wire(config, store, notifier);

    if (command === "audit") return auditCommand({ store, config, audit }, rest, { reason: values.reason, json: values.json });

    if (command === "scout") {
      await syncRegistry(store, loadRegistry());
      const deps = buildScoutDeps({ store, orchestrator, repoDir: config.repoDir, limits: limitsFromEnv(process.env) });
      return scoutCommand(deps, { dryRun: values["dry-run"], noLlm: values["no-llm"], force: values.force });
    }

    if (command === "resume-code") {
      // Removed: the code-change halt has ONE way out, `agent audit clear-halt --reason ...`
      // (a reason is required and it is refused while a deployment is active).
      console.error("`agent resume-code` was removed; use: agent audit clear-halt --reason <why it is safe to resume code changes>");
      return 2;
    }

    if (command === "revert" || command === "publish-status") {
      const publisher = createPublisher(config, { roles, store, notifier });
      if (command === "publish-status") {
        const s = await publisher.status();
        console.log(`publish mode: ${s.mode}; halted: ${s.halted ? "yes" : "no"}; code changes paused: ${s.codeChangesPaused ? `yes, ${s.codeChangesPausedReason ?? ""}` : "no"}`);
        for (const e of s.recent) console.log(`  ${e.at.toISOString()} ${e.severity.padEnd(8)} ${e.type} ${e.runId ?? "-"} ${e.message.slice(0, 100)}`);
        return 0;
      }
      if (!rest[0] || !values.reason) {
        console.error("usage: agent revert <sha> --reason <text> [--dry-run]");
        return 2;
      }
      const r = await publisher.revertCommit(rest[0], values.reason, { dryRun: values["dry-run"] });
      console.log(redact(JSON.stringify(r, null, 2)));
      return r.status === "reverted" || r.status === "dry_run" ? 0 : 1;
    }

    if (command === "run") {
      const role = rest[0];
      if (!role || !isRoleId(role)) {
        console.error(USAGE);
        return 2;
      }
      await orchestrator.recoverStaleRuns();
      const result = await orchestrator.runRole(role, { dryRun: values["dry-run"], task: values.task });
      const { denials, changes, ...shown } = result;
      console.log(
        redact(
          JSON.stringify(
            { ...shown, denials: denials.map((d) => `${d.toolName}: ${d.ok ? "ok" : d.reason}`), changes: changes.map((c) => `${c.kind} ${c.path}`) },
            null,
            2,
          ),
        ),
      );
      return result.status === "succeeded" ? 0 : 1;
    }

    if (command === "pipeline") {
      const which = rest[0] ?? "content";
      if (which === "code") {
        if (!config.enableAuditor) {
          console.error("the code pipeline (auditor) is disabled; set AGENT_ENABLE_AUDITOR=true to run it");
          return 2;
        }
        const out = await audit!.pipeline.run({ dryRun: values["dry-run"] });
        console.log(redact(JSON.stringify(out, null, 2)));
        return ["merged_healthy", "no_changes", "dry_run"].includes(out.status) ? 0 : 1;
      }
      if (which !== "content") {
        console.error(USAGE);
        return 2;
      }
      const out = await content.run({ dryRun: values["dry-run"] });
      console.log(redact(JSON.stringify(out, null, 2)));
      return ["published", "dry_run", "no_topic"].includes(out.status) ? 0 : 1;
    }

    if (command === "scheduler") {
      if (store instanceof PostgresStore) await migrate(store.rawPool);
      const scheduler = new Scheduler({
        store,
        notifier,
        owner: config.instanceId,
        timeZone: config.timeZone,
        heartbeat: { name: SCHEDULER_HEARTBEAT, intervalMs: config.heartbeat.intervalMs },
        stopGraceMs: config.shutdownGraceMs,
      });
      if (config.publish.mode === "off") {
        console.error("[agent] ==================================================================");
        console.error("[agent] AGENT_PUBLISH_MODE=off: NO role or pipeline jobs are scheduled.");
        console.error("[agent] Only reports and the heartbeat run. Configure AGENT_GIT_REMOTE to enable.");
        console.error("[agent] ==================================================================");
      } else {
        const recovered = await content.recover();
        if (recovered && recovered.length > 0) console.log(`[agent] recovered ${recovered.length} topic(s) left claimed by a dead pipeline`);
        // Registry first so a fresh database has sources to scan; sync is idempotent.
        await syncRegistry(store, loadRegistry());
        scheduler.register(scoutJob((signal) => buildScoutDeps({ store, orchestrator, repoDir: config.repoDir, limits: limitsFromEnv(process.env), signal })));
        for (const job of pipelineJobs({ content, code: audit ? audit.pipeline : null })) scheduler.register(job);
        // A merged auditor change whose deploy check was interrupted by a restart is finished
        // first (wait for the deploy, health check, revert if needed).
        if (audit?.deploy) void audit.deploy.resume().catch((e: unknown) => console.error(`[agent] resuming auditor deployments failed: ${errorMessage(e)}`));
        if (!config.enableAuditor) console.log("[agent] auditor (code pipeline) is disabled; set AGENT_ENABLE_AUDITOR=true once gate isolation is acceptable");
      }
      // Full reports are always written to config.reports.dir (private, outside the clone). Only
      // with AGENT_COMMIT_PUBLIC_REPORTS=true and publishing on is a redacted public summary
      // committed by the pipeline's report flow (under the workspace lock, after syncing the clone).
      const archive = archiveFor(config);
      console.log(`[agent] reports: full reports in ${config.reports.dir}; public summaries ${config.reports.commitPublicSummary ? "committed to reports/public/" : "off (AGENT_COMMIT_PUBLIC_REPORTS=false)"}`);
      const commitReports =
        config.publish.mode === "off" || !config.reports.commitPublicSummary
          ? undefined
          : (write: () => Promise<string[]>, o: { dryRun?: boolean; label: string }) =>
              content.publishReports(async () => {
                const paths = await write();
                // Dry run: the report files are not committed (and the clone is reset), so keep a copy.
                archive?.copyReports(config.repoDir, paths);
                return paths;
              }, o);
      for (const job of reportJobs({ store, config: { ...config, reportsDir: config.reports.dir } }, undefined, commitReports)) scheduler.register(job);
      // Search Console snapshots: no model, no spend; without credentials the job records "unavailable".
      const gscProvider = createSearchProvider(config.gsc).provider;
      scheduler.register(searchJob(() => ({ store, provider: gscProvider, config: config.gsc, log: (l) => console.log(l) })));
      scheduler.start();
      console.log(`[agent] scheduler started (${scheduler.jobNames.join(", ")}), mode ${config.mode}${config.dryRun ? ", dry run" : ""}`);
      await new Promise<void>((resolve) => {
        const onSignal = (sig: string) => {
          console.log(`[agent] ${sig}: shutting down`);
          resolve();
        };
        process.once("SIGINT", () => onSignal("SIGINT"));
        process.once("SIGTERM", () => onSignal("SIGTERM"));
      });
      await scheduler.stop();
      // A run abandoned after the grace period must not leave processes behind.
      await terminateAllRuns();
      return 0;
    }

    console.error(USAGE);
    return 2;
  } finally {
    await store.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof ConfigError ? e.message : `[agent] ${errorMessage(e)}`);
    process.exit(1);
  },
);
