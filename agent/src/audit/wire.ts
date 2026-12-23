/** Builds the audit pipeline from the startup config (used by the CLI and the scheduler). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentConfig } from "../config/env.js";
import type { Notifier } from "../notify.js";
import { Orchestrator, workspaceLockName } from "../orchestrator.js";
import type { ContentPipeline } from "../pipeline/content.js";
import { sshCommandFor } from "../publish/publisher.js";
import type { RoleId } from "../roles/ids.js";
import type { RoleDefinition } from "../roles/registry.js";
import type { AgentRuntime } from "../runtime/types.js";
import { PostgresStore } from "../store/postgres.js";
import type { Store } from "../store/types.js";
import { writePrivateReport } from "../reports/write.js";
import { AuditArchive } from "./archive.js";
import { DeployController } from "./deploy.js";
import { DEFAULT_FINDING_OPTIONS } from "./findings.js";
import { CodeGate, defaultGateConfig } from "./gate.js";
import { HttpSiteHealth } from "./health.js";
import { AuditPipeline, type ReportSink } from "./pipeline.js";
import { SandboxRunner } from "./sandbox.js";
import { StoredSearchData, type SearchDataProvider } from "./search-data.js";
import { MemoryAuditStore, type AuditStore } from "./store.js";
import { PostgresAuditStore } from "./store-postgres.js";
import { AuditWorkspace } from "./workspace.js";

export function auditStoreFor(store: Store): AuditStore {
  return store instanceof PostgresStore ? new PostgresAuditStore(store.rawPool) : new MemoryAuditStore();
}

/** Where Playwright's browsers are (the gate's HOME is empty, so the default lookup would fail). */
export function browserEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  const pw = source.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === "darwin" ? path.join(os.homedir(), "Library", "Caches", "ms-playwright") : path.join(os.homedir(), ".cache", "ms-playwright"));
  if (pw && fs.existsSync(pw)) out.PLAYWRIGHT_BROWSERS_PATH = pw;
  if (source.CHROME_PATH) out.CHROME_PATH = source.CHROME_PATH;
  return out;
}

export function buildAuditPipeline(opts: {
  config: AgentConfig;
  store: Store;
  notifier: Notifier;
  roles: Record<RoleId, RoleDefinition>;
  runtime: AgentRuntime;
  content: ContentPipeline | null;
  search?: SearchDataProvider;
  shellDenyRead?: readonly string[];
  log?: (l: string) => void;
}): { pipeline: AuditPipeline; deploy: DeployController | null; audits: AuditStore } {
  const { config, store, notifier } = opts;
  const s = config.audit;
  fs.mkdirSync(s.dir, { recursive: true });
  fs.mkdirSync(s.workDir, { recursive: true });
  const audits = auditStoreFor(store);
  const remoteUrl = config.publish.mode === "remote" && config.publish.expectedRemoteUrl ? config.publish.expectedRemoteUrl : config.repoDir;
  const workspace = new AuditWorkspace({ dir: s.dir, remoteUrl, branch: config.publish.branch, author: config.publish.author, sshCommand: sshCommandFor(config.publish), dryRun: config.dryRun });
  const orchestrator = new Orchestrator({ config: { ...config, repoDir: s.dir }, roles: opts.roles, store, runtime: opts.runtime, notifier, shellDenyRead: opts.shellDenyRead, limits: config.publish.limits });
  const runner = new SandboxRunner({
    isolation: config.gateIsolation,
    requireBwrap: config.mode === "production" && config.gateIsolation !== "env",
    // The gate never sees the clones it does not build (and nothing in HOME, /run/secrets).
    hide: [fs.realpathSync.native(config.repoDir), workspace.dir],
    npmCacheParent: path.join(s.workDir, "npm"),
    log: opts.log,
  });
  const gate = new CodeGate({
    git: workspace.git,
    runner,
    config: defaultGateConfig({
      workDir: path.join(s.workDir, "gate"),
      siteOrigin: s.siteUrl,
      testPort: s.gate.testPort,
      perfPort: s.gate.testPort + 1,
      browserSuites: s.gate.browserSuites,
      perf: s.gate.perf,
      totalTimeoutMs: s.gate.totalTimeoutMs,
      browserEnv: browserEnv(),
    }),
    log: opts.log,
  });
  const live = config.publish.mode === "remote" && !config.dryRun;
  const deploy = live
    ? new DeployController({
        store,
        audits,
        notifier,
        git: workspace,
        health: new HttpSiteHealth({ origin: s.siteUrl, paths: s.healthPaths, timeoutMs: 15_000, attempts: 3, retryDelayMs: 60_000, sitemapSample: 25 }),
        config: { deployTimeoutMs: s.deployTimeoutMs, pollMs: s.deployPollMs, requireVersionMarker: s.requireVersionMarker, lockName: workspaceLockName(fs.realpathSync.native(config.repoDir)), lockTtlMs: 30 * 60_000, instanceId: config.instanceId },
        log: opts.log,
      })
    : null;
  const archive = new AuditArchive(config.dryRunArchive.dir ?? path.join(s.workDir, "archive"));
  // The weekly audit report (findings, gate results, costs, Search Console figures) goes to the
  // agent's private report directory, never into the public repository (security audit C2);
  // the audit record in the database keeps its path.
  const report: ReportSink = async (rel, text) => writePrivateReport(config.reports.dir, rel, text).path;
  const pipeline = new AuditPipeline({
    store,
    audits,
    notifier,
    orchestrator,
    workspace,
    gate,
    // The snapshots stored by the daily Search Console job (gsc:daily); never the API during an
    // audit. No runs stored (no credentials) = search data unavailable, as before.
    search: opts.search ?? new StoredSearchData(store),
    deploy,
    archive,
    report,
    config: { instanceId: config.instanceId, dryRun: config.dryRun, maxChanges: s.maxChanges, repairRounds: s.repairRounds, siteOrigin: s.siteUrl, findings: DEFAULT_FINDING_OPTIONS, searchDays: s.searchDays },
    log: opts.log,
  });
  return { pipeline, deploy, audits };
}
