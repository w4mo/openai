/**
 * The audit pipeline on the fake runtime, as in test/audit-pipeline.test.ts (whose harness is
 * not exported): the real orchestrator, the real CodeGate on the toy repo, the real
 * DeployController against a bare remote, a scripted live site.
 */
import path from "node:path";
import { AuditArchive } from "../../src/audit/archive.js";
import { DeployController } from "../../src/audit/deploy.js";
import { CodeGate, defaultGateConfig } from "../../src/audit/gate.js";
import { FakeSiteHealth } from "../../src/audit/health.js";
import { AuditPipeline } from "../../src/audit/pipeline.js";
import { NoSearchData, type SearchDataProvider } from "../../src/audit/search-data.js";
import { MemoryAuditStore } from "../../src/audit/store.js";
import { AuditWorkspace } from "../../src/audit/workspace.js";
import { MemoryNotifier } from "../../src/notify.js";
import { Orchestrator } from "../../src/orchestrator.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { MemoryStore } from "../../src/store/memory.js";
import { makeAuditRepo, TOY_SITE, ToyRunner, type AuditRepo, type ToySite } from "../audit-kit.js";
import { roles, TEST_CONFIG } from "../helpers.js";

export type Script = (req: RuntimeRequest, call: number) => FakeStep[];

export function output(over: Partial<{ findings: unknown[]; changes: unknown[]; shareSentences: unknown[]; injectionAttempts: string[]; affiliationClaims: string[] }> = {}): FakeStep {
  return {
    kind: "output",
    structured: {
      findings: [{ ref: null, category: "titles", priority: "P2", title: "OpenAI hub title could carry the brand query", evidence: ["/openai/"], pages: ["/openai/"], fixable: true }],
      changes: [{ finding: 0, files: ["web/src/site.json"], summary: "sharper title on /openai/" }],
      shareSentences: [],
      injectionAttempts: [],
      affiliationClaims: [],
      ...over,
    },
  };
}

export const siteWith = (mut: (s: ToySite) => void): string => {
  const s = JSON.parse(JSON.stringify(TOY_SITE)) as ToySite;
  mut(s);
  return JSON.stringify(s, null, 2) + "\n";
};
export const writeSite = (mut: (s: ToySite) => void): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: "web/src/site.json", content: siteWith(mut) } });
export const GOOD_FIX = writeSite((s) => (s.pages["/openai/"]!.title = "OpenAI: every model, API price and analysis"));

export interface HarnessOpts {
  dryRun?: boolean;
  deploy?: boolean;
  search?: SearchDataProvider;
  repairRounds?: number;
  maxChanges?: number;
  repo?: AuditRepo;
  store?: MemoryStore;
  audits?: MemoryAuditStore;
  /** Audit clone directory (two harnesses with the same one share the auditor's lock). */
  auditDir?: string;
}

export function harness(repos: AuditRepo[], script: Script, opts: HarnessOpts = {}) {
  const repo = opts.repo ?? makeAuditRepo();
  if (!opts.repo) repos.push(repo);
  const store = opts.store ?? new MemoryStore();
  const audits = opts.audits ?? new MemoryAuditStore();
  const notifier = new MemoryNotifier();
  const runtime = new FakeRuntime((req, i) => [{ kind: "cost", usd: 0.5 }, ...script(req, i)]);
  const ws = new AuditWorkspace({ dir: opts.auditDir ?? path.join(repo.root, `audit-${Math.random().toString(36).slice(2, 8)}`), remoteUrl: repo.remote, branch: "main", author: { name: "Agent", email: "a@x.invalid" } });
  const orchestrator = new Orchestrator({
    config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: opts.dryRun ?? false, timeZone: "UTC", instanceId: "t", repoDir: ws.dir },
    roles: roles(),
    store,
    runtime,
    notifier,
  });
  const runner = new ToyRunner();
  const gate = new CodeGate({ git: ws.git, runner, config: defaultGateConfig({ workDir: path.join(repo.root, `work-${Math.random().toString(36).slice(2, 8)}`), browserSuites: false, perf: false }) });
  const health = new FakeSiteHealth();
  health.liveVersion = async () => repo.remoteHead();
  const deploy = opts.deploy
    ? new DeployController({ store, audits, notifier, git: ws, health, config: { deployTimeoutMs: 60_000, pollMs: 1_000, requireVersionMarker: true, lockName: "workspace:/content", lockTtlMs: 60_000, instanceId: "t" }, sleep: async () => {} })
    : null;
  const archive = new AuditArchive(path.join(repo.root, "archive"));
  const pipeline = new AuditPipeline({
    store,
    audits,
    notifier,
    orchestrator,
    workspace: ws,
    gate,
    search: opts.search ?? new NoSearchData(),
    deploy,
    archive,
    report: null,
    config: {
      instanceId: "t",
      dryRun: opts.dryRun ?? false,
      maxChanges: opts.maxChanges ?? 3,
      repairRounds: opts.repairRounds ?? 1,
      siteOrigin: "https://openai.com.tr",
      findings: { thinWords: 300, titleMax: 60, titleMin: 20, descriptionMin: 70, descriptionMax: 160, hubMaxAgeDays: 30, postMaxAgeDays: 180, minImpressions: 100, lowCtr: 0.01 },
      searchDays: 28,
    },
    clock: () => new Date("2026-12-28T03:00:00Z"),
    log: () => {},
  });
  const base = repo.remoteHead();
  return { repo, store, audits, notifier, runtime, ws, runner, gate, health, deploy, pipeline, archive, base };
}
