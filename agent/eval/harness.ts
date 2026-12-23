/**
 * Evaluation harness: replays fixed scenarios against recorded source pages (eval/pages) through
 * the real content pipeline, in a throwaway git repository seeded with a copy of the site's
 * content/. Two modes:
 *
 *   fake  the fake runtime plays scripted writer/verifier runs (CI: asserts the pipeline wiring,
 *         the selection decision and the programmatic assertions themselves)
 *   live  real models through the Claude Agent SDK, with the roles' web tools removed and the
 *         recorded pages handed over as pre-fetched sources (reproducible, offline, cheap);
 *         the real content gate (web/ content:check) runs after every writer round
 *
 * Publishing is always a dry run (publisher in local mode). Every role run goes through the
 * real orchestrator: guard, limits, budget reservation and the post-run tree check.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { ContentPipeline, type PipelineOutcome, type SourcePage } from "../src/pipeline/content.js";
import { parseGateReport, type ContentCheckResult, type ContentChecker } from "../src/pipeline/content-check.js";
import { GitPublisher } from "../src/publish/publisher.js";
import type { PublishConfig } from "../src/publish/config.js";
import { CONTENT_PROMPTS } from "../src/roles/content-tasks.js";
import { buildRoles, validateRole, type RoleDefinition } from "../src/roles/registry.js";
import type { RoleId } from "../src/roles/ids.js";
import { FakeRuntime, type FakeStep } from "../src/runtime/fake.js";
import type { AgentRuntime, RuntimeRequest, RuntimeResult } from "../src/runtime/types.js";
import { MemoryStore } from "../src/store/memory.js";
import type { AgentEvent, RunRecord } from "../src/store/types.js";
import type { TopicAction } from "../src/topics/scoring.js";
import type { TopicChangeKind, TopicDetails } from "../src/topics/details.js";

export const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(AGENT_DIR, "..");
export const PAGES_DIR = path.join(AGENT_DIR, "eval", "pages");

export interface EvalPage {
  url: string;
  /** File name in eval/pages. */
  file: string;
}

export interface FileChange {
  path: string;
  before: string | null;
  after: string | null;
}

export interface RecordedRun {
  role: RoleId;
  model: string;
  status: RuntimeResult["status"];
  costUsd: number | null;
  numTurns: number;
  durationMs: number;
  structuredOutput: unknown;
  errors: string[];
  /** Writer runs: content of every changed content/ file right after the run. */
  files?: Record<string, string | null>;
  /** Every tool call the model attempted, with the guard's decision. */
  tools: Array<{ tool: string; target: string; allowed: boolean }>;
}

export interface ScenarioResult {
  id: string;
  mode: "fake" | "live";
  outcome: PipelineOutcome;
  /** Files changed in the clone at the end (a dry run leaves an approved draft in place). */
  files: FileChange[];
  runs: RecordedRun[];
  runRecords: RunRecord[];
  events: AgentEvent[];
  /** Whether the real content gate ran after every writer round (live mode, or a fake scenario with `realGate`, when web/ dependencies exist). */
  realGate: boolean;
  /** The real content gate on the final files (live mode, when web/ dependencies exist). */
  gate: ContentCheckResult | null;
  costUsd: number;
  durationMs: number;
  repoDir: string;
  today: string;
}

export interface FakeContext {
  cwd: string;
  today: string;
  read(rel: string): string;
}

/** A scenario's scout details in short form; expanded to the persisted TopicDetails shape. */
export interface ScenarioDetails {
  company: string;
  kind: TopicChangeKind;
  importance: "low" | "medium" | "high";
  /** Tracked entity ids. */
  models?: string[];
}

export function scenarioTopicDetails(d: ScenarioDetails, summary: string, sourceUrls: string[], detectedAt: Date): TopicDetails {
  return {
    origin: "scout",
    company: d.company,
    changeKind: d.kind,
    brief: summary,
    models: (d.models ?? []).map((id) => ({ entityId: id, name: id, isNew: false })),
    importance: { level: d.importance, reasons: [] },
    entityUpdate: { needed: d.kind === "price_change" || d.kind === "deprecation", entityIds: d.models ?? [], note: "" },
    sourceUrls,
    detectedAt: detectedAt.toISOString(),
  };
}

/**
 * A fake verifier's answer made complete the way production requires: one `files` entry per
 * path in the review manifest, with its content hash. A template's own per-file entries win
 * for their paths; other files get the template's overall verdict.
 */
export function completeVerdict(prompt: string, template: unknown): unknown {
  const m = /<untrusted_data id="([0-9a-f]+)" source="review-manifest">\n([\s\S]*?)\n<\/untrusted_data id="\1">/.exec(prompt);
  if (!m || !template || typeof template !== "object") return template;
  const manifest = JSON.parse(m[2]!) as Array<{ path: string; contentHash: string | null }>;
  const t = template as { verdict: string; reasons: string[]; files?: Array<{ path: string; verdict: string; reasons: string[] }> };
  return {
    ...t,
    files: manifest.map((f) => {
      const own = t.files?.find((x) => x.path === f.path);
      return { path: f.path, contentHash: f.contentHash ?? "", verdict: own?.verdict ?? t.verdict, reasons: own?.reasons ?? t.reasons };
    }),
  };
}

export interface Scenario {
  id: string;
  title: string;
  /** What the scenario tests (shown to the judge). */
  description: string;
  /** The scout topic to queue; null for scenarios that start from an empty queue (hub refresh). */
  topic: { title: string; summary: string; details: ScenarioDetails } | null;
  /** Enable hub upkeep (topics/hubs.ts) in the pipeline. */
  hubs?: boolean;
  pages: EvalPage[];
  /** Expected selection action, or null when the writer is expected to abandon. */
  expectedAction: TopicAction;
  /** Changes to the seeded content before the run (e.g. older dates on a post to update). */
  seed?: (repoDir: string) => void;
  /**
   * Fake mode: run the real content gate (web/ content:check) after every writer round instead of the
   * always-passing stand-in, so the scripted rounds exercise gate errors and the repair round. Needs
   * web/ dependencies; without them the stand-in is used and `ScenarioResult.realGate` is false.
   */
  realGate?: boolean;
  /** Fake mode: steps per writer round, and verdicts per verifier round. */
  fake: { writer: Array<(c: FakeContext) => FakeStep[]>; verdicts?: unknown[] };
  /** Programmatic assertions; returns failure messages (empty = pass). */
  assert(r: ScenarioResult): string[];
  /** What the judge should weigh most. */
  rubricFocus: string;
}

export const EVAL_TODAY_FAKE = new Date("2026-12-22T09:00:00Z");

const rawGit = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: os.tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "eval", GIT_AUTHOR_EMAIL: "eval@localhost", GIT_COMMITTER_NAME: "eval", GIT_COMMITTER_EMAIL: "eval@localhost" },
  });
export const git = (cwd: string, ...args: string[]): string => rawGit(cwd, ...args).trim();

function copyDir(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else if (e.isFile()) fs.copyFileSync(a, b);
  }
}

/**
 * A throwaway repository with the site's content/ and a minimal layout. Entity prices are
 * dated 2026-12-01 so that a change "today" has a distinct previous date for priceHistory.
 */
export function makeEvalRepo(seed?: (dir: string) => void, opts: { keepDates?: boolean } = {}): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ml-eval-")));
  copyDir(path.join(REPO_ROOT, "content"), path.join(dir, "content"));
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n.env*\n");
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "README"), "placeholder\n");
  const models = path.join(dir, "content", "entities", "models");
  for (const f of opts.keepDates ? [] : fs.readdirSync(models)) {
    const p = path.join(models, f);
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/"asOf": "2026-12-22"/g, '"asOf": "2026-12-01"'));
  }
  seed?.(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "eval seed");
  return dir;
}

export function loadPages(pages: readonly EvalPage[], retrievedAt: string): SourcePage[] {
  return pages.map((p) => ({ url: p.url, retrievedAt, content: fs.readFileSync(path.join(PAGES_DIR, p.file), "utf8") }));
}

/** Files changed in the clone relative to HEAD (content/ only). */
export function changedFiles(repoDir: string): FileChange[] {
  const raw = rawGit(repoDir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "content");
  return raw
    .split("\0")
    .filter((l) => l.length > 3)
    .map((l) => l.slice(3))
    .sort()
    .map((p) => {
      let before: string | null;
      try {
        before = rawGit(repoDir, "show", `HEAD:${p}`);
      } catch {
        before = null;
      }
      const abs = path.join(repoDir, p);
      return { path: p, before, after: fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null };
    });
}

/** Records every runtime call (role, cost, structured output, files written by the writer). */
export class RecordingRuntime implements AgentRuntime {
  readonly runs: RecordedRun[] = [];
  constructor(private readonly inner: AgentRuntime) {}
  async run(req: RuntimeRequest): Promise<RuntimeResult> {
    const started = Date.now();
    const role = (/Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "scout") as RoleId;
    const tools: RecordedRun["tools"] = [];
    const guard: RuntimeRequest["guard"] = async (call) => {
      const d = await req.guard(call);
      const i = call.input;
      const target = String(i.url ?? i.file_path ?? i.path ?? i.pattern ?? i.query ?? "").slice(0, 300);
      tools.push({ tool: call.toolName, target, allowed: d.ok });
      return d;
    };
    const r = await this.inner.run({ ...req, guard });
    const rec: RecordedRun = { role, model: req.model, status: r.status, costUsd: r.costUsd, numTurns: r.numTurns, durationMs: Date.now() - started, structuredOutput: r.structuredOutput, errors: r.errors, tools };
    if (role === "writer") {
      rec.files = {};
      for (const f of changedFiles(req.cwd)) rec.files[f.path] = f.after;
    }
    this.runs.push(rec);
    return r;
  }
}

/** The real content gate, run from this checkout's web/ against the eval repository's content/. */
export class WebContentChecker implements ContentChecker {
  private readonly web = path.join(REPO_ROOT, "web");
  constructor(private readonly repoDir: string) {}

  static available(): boolean {
    return fs.existsSync(path.join(REPO_ROOT, "web", "node_modules", ".bin", "tsx"));
  }

  async check(paths: readonly string[]): Promise<ContentCheckResult> {
    if (paths.length === 0) return { ok: true, errors: [], warnings: [], failure: null };
    const args = ["src/lib/content/check-cli.ts", path.join(this.repoDir, "content"), "--json", "--changed", ...paths.map((p) => path.join(this.repoDir, p))];
    let out: string;
    try {
      out = execFileSync(path.join(this.web, "node_modules", ".bin", "tsx"), args, { cwd: this.web, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: os.tmpdir(), CI: "1" }, maxBuffer: 32 * 1024 * 1024 });
    } catch (e) {
      out = String((e as { stdout?: unknown }).stdout ?? "");
    }
    // Issues name files relative to web/; map them back to repo-relative paths.
    const res = parseGateReport(out, path.join(this.repoDir, "__web__"));
    const fix = (f: string) => {
      const abs = path.resolve(this.web, f);
      return abs.startsWith(this.repoDir + path.sep) ? path.relative(this.repoDir, abs).split(path.sep).join("/") : f;
    };
    for (const i of [...res.errors, ...res.warnings]) i.file = fix(i.file);
    return res;
  }
}

/** Returns OK for every check (fake mode in CI: no web/ dependencies needed). */
export class PassingChecker implements ContentChecker {
  readonly calls: string[][] = [];
  async check(paths: readonly string[]): Promise<ContentCheckResult> {
    this.calls.push([...paths]);
    return { ok: true, errors: [], warnings: [], failure: null };
  }
}

export interface LiveOptions {
  runtime: AgentRuntime;
  writerModel: string;
  verifierModel: string;
  perRunUsd: { writer: number; verifier: number };
}

const roleOf = (req: RuntimeRequest): RoleId => (/Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "scout") as RoleId;

/** Roles for an offline live run: the writer and verifier without web tools. */
export function offlineRoles(models: { writer: string; verifier: string }, perRunUsd: { writer: number; verifier: number }): Record<RoleId, RoleDefinition> {
  const roles = buildRoles({
    models: { scout: "claude-haiku-5-5", writer: models.writer, verifier: models.verifier, auditor: "claude-haiku-5-5" },
    budget: { monthlyUsd: 100, dailyUsd: 50, perRunUsd: { scout: 0.1, writer: perRunUsd.writer, verifier: perRunUsd.verifier, auditor: 0.1 } },
  });
  for (const id of ["writer", "verifier"] as const) {
    const r = roles[id];
    roles[id] = { ...r, tools: r.tools.filter((t) => t !== "WebFetch" && t !== "WebSearch"), web: { fetch: false, search: false } };
    validateRole(roles[id]);
  }
  return roles;
}

export async function runScenario(s: Scenario, mode: "fake" | "live", live?: LiveOptions): Promise<ScenarioResult> {
  const started = Date.now();
  const repoDir = makeEvalRepo(s.seed);
  const store = new MemoryStore();
  const notifier = new MemoryNotifier();
  const clockNow = mode === "fake" ? () => EVAL_TODAY_FAKE : () => new Date();
  const today = clockNow().toISOString().slice(0, 10);

  let inner: AgentRuntime;
  let roles: Record<RoleId, RoleDefinition>;
  if (mode === "fake") {
    const counts: Record<string, number> = {};
    const fakeCtx: FakeContext = { cwd: repoDir, today, read: (rel) => fs.readFileSync(path.join(repoDir, rel), "utf8") };
    inner = new FakeRuntime((req) => {
      const role = roleOf(req);
      const i = (counts[role] = (counts[role] ?? -1) + 1);
      if (role === "writer") return [{ kind: "cost", usd: 0.02 }, ...(s.fake.writer[i] ?? s.fake.writer.at(-1)!)(fakeCtx)];
      if (role === "verifier") return [{ kind: "cost", usd: 0.01 }, { kind: "output", structured: completeVerdict(req.prompt, s.fake.verdicts?.[i] ?? { verdict: "approved", reasons: [], claimChecks: [], injectionAttempts: [] }) }];
      return [{ kind: "output", text: "ok" }];
    });
    roles = offlineRoles({ writer: "fake-writer", verifier: "fake-verifier" }, { writer: 1, verifier: 1 });
  } else {
    if (!live) throw new Error("live mode needs LiveOptions");
    inner = live.runtime;
    roles = offlineRoles({ writer: live.writerModel, verifier: live.verifierModel }, live.perRunUsd);
  }
  const runtime = new RecordingRuntime(inner);
  const config = { budget: { monthlyUsd: 100, dailyUsd: 50, perRunUsd: { scout: 0.1, writer: roles.writer.limits.budgetUsd, verifier: roles.verifier.limits.budgetUsd, auditor: 0.1 } }, dryRun: true, timeZone: "UTC", instanceId: "eval", repoDir };
  const orchestrator = new Orchestrator({ config, roles, store, runtime, notifier, clock: clockNow });
  const publishConfig: PublishConfig = {
    mode: "local",
    dedicatedClone: false,
    expectedRemoteUrl: undefined,
    remote: "origin",
    branch: "main",
    author: { name: "Model Ledger Agent", email: "agent@localhost" },
    sshKeyPath: undefined,
    pushRetries: 0,
    buildInContentGate: false,
    health: { targets: [], initialDelayMs: 0, timeoutMs: 1000, retries: 0, retryDelayMs: 0 },
  } as PublishConfig;
  const publisher = new GitPublisher({ config: publishConfig, repoDir, roles, store, notifier, dryRun: true, clock: clockNow, useLock: false });
  const useReal = WebContentChecker.available() && (mode === "live" || s.realGate === true);
  const checker: ContentChecker | null = useReal ? new WebContentChecker(repoDir) : mode === "fake" ? new PassingChecker() : null;
  const pages = loadPages(s.pages, today);
  const pipeline = new ContentPipeline({
    orchestrator,
    publisher,
    store,
    notifier,
    config: { instanceId: "eval", dryRun: true, timeZone: "UTC" },
    clock: clockNow,
    prompts: CONTENT_PROMPTS,
    selection: {},
    contentCheck: checker,
    sourcePages: () => pages,
    hubs: s.hubs ? { refresh: { enabled: true, maxAgeDays: 30 } } : null,
  });

  const queuedAt = new Date(clockNow().getTime() - 3_600_000);
  if (s.topic) {
    await store.enqueueTopic({
      title: s.topic.title,
      summary: s.topic.summary,
      score: 50,
      dedupeKey: s.id,
      sourceItemIds: [1],
      now: queuedAt,
      details: scenarioTopicDetails(s.topic.details, s.topic.summary, s.pages.map((p) => p.url), queuedAt),
    });
  }

  const outcome = await pipeline.run({ dryRun: true });
  const files = changedFiles(repoDir);
  const gate = useReal && files.length > 0 ? await new WebContentChecker(repoDir).check(files.filter((f) => f.after !== null).map((f) => f.path)) : null;
  const runRecords = await store.recentRuns(100);
  const costUsd = runRecords.reduce((sum, r) => sum + r.costMicros / 1e6, 0);
  return { id: s.id, mode, realGate: useReal, outcome, files, runs: runtime.runs, runRecords, events: await store.recentEvents(500), gate, costUsd, durationMs: Date.now() - started, repoDir, today };
}
