/**
 * The scheduled chain once, end to end, on real sources and real models, in a throwaway
 * repository seeded with this checkout's content/ (a dedicated temporary clone), as a dry run.
 * Nothing is committed or pushed anywhere.
 *
 *   scout (live source registry, real fetches, the scout model on what changed)
 *     -> topics queued with structured details and per-fact evidence
 *     -> content pipeline: deterministic scoring picks the topic and the action
 *        -> writer -> gate (one repair round) + quotation check -> injection screen
 *        -> verifier (per-file verdicts bound to content hashes, one revision)
 *        -> broken-draft check -> publisher dry run ("would publish") -> dry-run archive
 *
 *   AGENT_ALLOW_LOCAL_LOGIN=true npx tsx agent/eval/integration-run.ts --out /tmp/ml-run \
 *     [--writer claude-opus-5-5] [--verifier claude-sonnet-5-5] [--scout claude-haiku-5-5]
 *     [--writer-usd 2] [--verifier-usd 0.6] [--max-usd 4] [--baseline-hours 168]
 *     [--max-sources 60] [--only <registry id>]... [--skip-scout] [--hub-max-age-days 30]
 *
 * --skip-scout with --hub-max-age-days 0: no news topic is queued, so the pipeline takes the
 * hub refresh path (a live hub refresh in dry run).
 *
 * --max-usd is the orchestrator's daily cap: a run whose reservation would cross it is refused
 * (and the pipeline stops), so the booked total cannot exceed it. --baseline-hours: feed entries
 * this recent count as new on a source's first check (the fresh store has no earlier scan).
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DryRunArchive } from "../src/dryrun/archive.js";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { ContentPipeline } from "../src/pipeline/content.js";
import type { PublishConfig } from "../src/publish/config.js";
import { GitPublisher } from "../src/publish/publisher.js";
import { CONTENT_PROMPTS } from "../src/roles/content-tasks.js";
import { buildRoles } from "../src/roles/registry.js";
import { ClaudeRuntime } from "../src/runtime/claude.js";
import { buildScoutDeps } from "../src/scout/job.js";
import { runScout } from "../src/scout/run.js";
import { loadRegistry, syncRegistry } from "../src/sources/registry.js";
import { sourceStateFor } from "../src/sources/state.js";
import { MemoryStore } from "../src/store/memory.js";
import { readContentIndex } from "../src/topics/content-index.js";
import { selectTopic } from "../src/topics/scoring.js";
import { changedFiles, makeEvalRepo, RecordingRuntime, WebContentChecker } from "./harness.js";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    out: { type: "string" },
    writer: { type: "string", default: "claude-opus-5-5" },
    verifier: { type: "string", default: "claude-sonnet-5-5" },
    scout: { type: "string", default: "claude-haiku-5-5" },
    "writer-usd": { type: "string", default: "2" },
    "verifier-usd": { type: "string", default: "0.6" },
    "max-usd": { type: "string", default: "4" },
    "baseline-hours": { type: "string", default: "168" },
    "max-sources": { type: "string", default: "60" },
    only: { type: "string", multiple: true },
    "skip-scout": { type: "boolean", default: false },
    "hub-max-age-days": { type: "string", default: "30" },
  },
});

async function main(): Promise<number> {
  if (!values.out) {
    console.error("--out is required");
    return 2;
  }
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey && process.env.AGENT_ALLOW_LOCAL_LOGIN !== "true") {
    console.error("needs ANTHROPIC_API_KEY, or AGENT_ALLOW_LOCAL_LOGIN=true to use your own Claude Code login");
    return 2;
  }
  const out = path.resolve(values.out);
  fs.mkdirSync(out, { recursive: true });
  const started = Date.now();
  const repoDir = makeEvalRepo(undefined, { keepDates: true });
  const store = new MemoryStore();
  const notifier = new MemoryNotifier();
  const budget = {
    monthlyUsd: 100,
    dailyUsd: Number(values["max-usd"]),
    perRunUsd: { scout: 0.25, writer: Number(values["writer-usd"]), verifier: Number(values["verifier-usd"]), auditor: 0.1 },
  };
  const roles = buildRoles({ models: { scout: values.scout!, writer: values.writer!, verifier: values.verifier!, auditor: "claude-haiku-5-5" }, budget });
  const runtime = new RecordingRuntime(new ClaudeRuntime({ auth: apiKey ? "api-key" : "local-login", apiKey }));
  const orchestrator = new Orchestrator({ config: { budget, dryRun: true, timeZone: "UTC", instanceId: "integration", repoDir }, roles, store, runtime, notifier });
  const log = (s: string) => {
    console.log(`[integration] ${s}`);
    fs.appendFileSync(path.join(out, "log.txt"), `${new Date().toISOString()} ${s}\n`);
  };
  log(`repo ${repoDir}; scout ${values.scout}, writer ${values.writer}, verifier ${values.verifier}; daily cap $${values["max-usd"]}`);

  // 1. Scout: the real registry, real fetches, the model only on what changed.
  const reg = loadRegistry();
  await syncRegistry(store, reg);
  const deps = buildScoutDeps({ store, orchestrator, repoDir, limits: { maxSources: Number(values["max-sources"]), spreadMs: 400 } });
  deps.detect.baselineWindowMs = Number(values["baseline-hours"]) * 3_600_000;
  const scoutStarted = Date.now();
  const scout = values["skip-scout"]
    ? { scan: { checked: 0, due: 0, results: [] as Awaited<ReturnType<typeof runScout>>["scan"]["results"] }, pendingAtStart: 0, llmCalls: 0, outcomes: [], costUsd: 0, runs: [], dropped: [], notes: ["scout skipped (--skip-scout)"], errors: [] }
    : await runScout(deps, { dryRun: false, ...(values.only?.length ? { only: values.only } : {}) });
  const failedSources = scout.scan.results.filter((r) => r.detail.outcome === "failed").map((r) => ({ id: r.registryId, failure: r.detail.failure, status: r.detail.httpStatus }));
  log(`scout: ${scout.scan.checked} sources checked, ${failedSources.length} failed, ${scout.pendingAtStart} change(s), ${scout.llmCalls} model call(s), ${scout.outcomes.length} candidate(s) queued, $${scout.costUsd.toFixed(4)}, ${Math.round((Date.now() - scoutStarted) / 1000)} s`);
  const topics = await store.listTopics();
  const evidence = Object.fromEntries(await Promise.all(topics.map(async (t) => [t.id, await sourceStateFor(store).evidenceFor(t.id)] as const)));
  const idx = readContentIndex(repoDir);
  const preview = selectTopic(await store.listTopics("queued"), idx, { now: new Date(), postsPublishedToday: 0 });
  fs.writeFileSync(
    path.join(out, "scout.json"),
    JSON.stringify(
      {
        scan: { checked: scout.scan.checked, due: scout.scan.due, failed: failedSources, results: scout.scan.results.map((r) => ({ id: r.registryId, outcome: r.detail.outcome, changed: r.detail.changed })) },
        pendingAtStart: scout.pendingAtStart,
        runs: scout.runs,
        dropped: scout.dropped,
        notes: scout.notes,
        errors: scout.errors,
        topics: topics.map((t) => ({ id: t.id, title: t.title, score: t.score, dedupeKey: t.dedupeKey, details: t.details, evidence: evidence[t.id] })),
        ranking: preview.ranked.map((d) => ({ topicId: d.topic.id, title: d.topic.title, score: d.score, action: d.action, why: d.why, breakdown: d.breakdown })),
        selectionReason: preview.reason,
      },
      null,
      2,
    ),
  );

  // 2. The content pipeline as scheduled: selection, writer, gate, checks, verifier, dry-run publish.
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
  };
  const publisher = new GitPublisher({ config: publishConfig, repoDir, roles, store, notifier, dryRun: true, useLock: false });
  const gateLog: Array<{ at: string; paths: string[]; result: unknown }> = [];
  const real = WebContentChecker.available() ? new WebContentChecker(repoDir) : null;
  const checker = real
    ? {
        async check(paths: readonly string[]) {
          const result = await real.check(paths);
          gateLog.push({ at: new Date().toISOString(), paths: [...paths], result });
          return result;
        },
      }
    : null;
  const archive = new DryRunArchive(path.join(out, "archive"), 200 * 1024 * 1024);
  const pipeline = new ContentPipeline({
    orchestrator,
    publisher,
    store,
    notifier,
    config: { instanceId: "integration", dryRun: true, timeZone: "UTC" },
    prompts: CONTENT_PROMPTS,
    selection: {},
    contentCheck: checker,
    evidence: async (id) => (await sourceStateFor(store).evidenceFor(id)).map((e) => ({ statement: e.statement, quote: e.quote, sourceUrl: e.sourceUrl, effectiveDate: e.effectiveDate ?? null, observedAt: e.observedAt.toISOString() })),
    hubs: { refresh: { enabled: true, maxAgeDays: Number(values["hub-max-age-days"]) } },
    archive,
    brokenDraftCheck: true,
  });
  const pipeStarted = Date.now();
  const outcome = await pipeline.run({ dryRun: true });
  log(`pipeline: ${outcome.status}${outcome.action ? ` (${outcome.action})` : ""}${outcome.repaired ? ", repaired" : ""}${outcome.revised ? ", revised" : ""}; ${Math.round((Date.now() - pipeStarted) / 1000)} s; ${outcome.reason ?? ""}`);

  const files = changedFiles(repoDir);
  for (const f of files) {
    const target = path.join(out, "files", f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.after ?? "(deleted)\n");
    if (f.before !== null) fs.writeFileSync(`${target}.before`, f.before);
  }
  const runs = await store.recentRuns(100);
  const byRole = (role: string) => runtime.runs.filter((r) => r.role === role);
  const summary = {
    outcome,
    durationMs: Date.now() - started,
    archive: archive.readIndex(),
    runs: runs
      .slice()
      .reverse()
      .map((r) => ({ role: r.role, model: r.model, status: r.status, bookedUsd: r.costMicros / 1e6, startedAt: r.startedAt, finishedAt: r.finishedAt, usage: r.usage })),
    sdkReported: runtime.runs.map((r) => ({ role: r.role, model: r.model, costUsd: r.costUsd, durationMs: r.durationMs, turns: r.numTurns, status: r.status })),
    bookedTotalUsd: runs.reduce((s, r) => s + r.costMicros / 1e6, 0),
    sdkTotalUsd: runtime.runs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    files: files.map((f) => ({ path: f.path, created: f.before === null })),
    writerReports: byRole("writer").map((r) => r.structuredOutput),
    verifierVerdicts: byRole("verifier").map((r) => r.structuredOutput),
    gateDuringPipeline: gateLog,
    toolCalls: runtime.runs.map((r) => ({ role: r.role, tools: r.tools })),
    events: (await store.recentEvents(1000)).reverse().map((e) => ({ at: e.createdAt.toISOString(), type: e.type, severity: e.severity, message: e.message, details: e.details })),
  };
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(summary, null, 2));
  log(`total booked $${summary.bookedTotalUsd.toFixed(4)}, SDK-reported $${summary.sdkTotalUsd.toFixed(4)}; files: ${files.map((f) => f.path).join(", ") || "none"}; output ${out}`);
  fs.rmSync(repoDir, { recursive: true, force: true });
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
