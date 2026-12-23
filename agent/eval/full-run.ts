/**
 * One full content-pipeline run on a real topic with the production roles (web tools on),
 * in a throwaway repository seeded with this checkout's content/, publishing as a dry run.
 * Nothing is committed or pushed anywhere. Every output a reviewer needs is written to --out:
 * the final files (posts, entity files with their previous version), the writer's reports
 * (claims, sources, entity changes, doubts), the verifier's verdicts, the gate results, the
 * tool calls each run made, costs and durations per role, and the audit events.
 *
 *   AGENT_ALLOW_LOCAL_LOGIN=true npx tsx agent/eval/full-run.ts --title "..." --summary "..." \
 *     --details '{"company":"openai","kind":"capability_change","importance":"high","models":["gpt-6-2-sol"]}' \
 *     [--source-url https://...]... \
 *     --out /tmp/ml-full-1 [--writer claude-opus-5-5] [--verifier claude-sonnet-5-5]
 *     [--writer-usd 2.5] [--verifier-usd 1.5] [--max-usd 6]
 *
 * --max-usd is enforced by the orchestrator's daily cap: a run whose reservation would cross
 * it is refused (and the pipeline stops), so the total can never exceed it.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { ContentPipeline } from "../src/pipeline/content.js";
import type { PublishConfig } from "../src/publish/config.js";
import { GitPublisher } from "../src/publish/publisher.js";
import { CONTENT_PROMPTS } from "../src/roles/content-tasks.js";
import { buildRoles } from "../src/roles/registry.js";
import { ClaudeRuntime } from "../src/runtime/claude.js";
import { MemoryStore } from "../src/store/memory.js";
import { changedFiles, makeEvalRepo, RecordingRuntime, scenarioTopicDetails, WebContentChecker, type ScenarioDetails } from "./harness.js";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    title: { type: "string" },
    summary: { type: "string", default: "" },
    details: { type: "string", default: '{"company":"openai","kind":"other","importance":"medium"}' },
    "source-url": { type: "string", multiple: true },
    out: { type: "string" },
    writer: { type: "string", default: "claude-opus-5-5" },
    verifier: { type: "string", default: "claude-sonnet-5-5" },
    "writer-usd": { type: "string", default: "2.5" },
    "verifier-usd": { type: "string", default: "1.5" },
    "max-usd": { type: "string", default: "6" },
  },
});

async function main(): Promise<number> {
  if (!values.title || !values.out) {
    console.error("--title and --out are required");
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
  const writerUsd = Number(values["writer-usd"]);
  const verifierUsd = Number(values["verifier-usd"]);
  const budget = { monthlyUsd: 100, dailyUsd: Number(values["max-usd"]), perRunUsd: { scout: 0.1, writer: writerUsd, verifier: verifierUsd, auditor: 0.1 } };
  const roles = buildRoles({ models: { scout: "claude-haiku-5-5", writer: values.writer!, verifier: values.verifier!, auditor: "claude-haiku-5-5" }, budget });
  const runtime = new RecordingRuntime(new ClaudeRuntime({ auth: apiKey ? "api-key" : "local-login", apiKey }));
  const orchestrator = new Orchestrator({ config: { budget, dryRun: true, timeZone: "UTC", instanceId: "full-run", repoDir }, roles, store, runtime, notifier });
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
  const pipeline = new ContentPipeline({
    orchestrator,
    publisher,
    store,
    notifier,
    config: { instanceId: "full-run", dryRun: true, timeZone: "UTC" },
    prompts: CONTENT_PROMPTS,
    selection: {},
    contentCheck: checker,
  });
  const queuedAt = new Date(Date.now() - 3_600_000);
  // The scout's structured details, as the scout would persist them (topics/details.ts).
  const details = scenarioTopicDetails(JSON.parse(values.details!) as ScenarioDetails, values.summary ?? "", values["source-url"] ?? [], queuedAt);
  await store.enqueueTopic({ title: values.title, summary: values.summary || null, score: 50, dedupeKey: "full-run", sourceItemIds: [1], now: queuedAt, details });

  console.log(`[full-run] repo ${repoDir}; writer ${values.writer}, verifier ${values.verifier}; cap $${values["max-usd"]}`);
  const outcome = await pipeline.run({ dryRun: true });
  const files = changedFiles(repoDir);
  for (const f of files) {
    const target = path.join(out, "files", f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.after ?? "(deleted)\n");
    if (f.before !== null) fs.writeFileSync(`${target}.before`, f.before);
  }
  // Drafts of every writer round (also those later discarded).
  runtime.runs.forEach((r, i) => {
    for (const [p, content] of Object.entries(r.files ?? {})) {
      const target = path.join(out, "rounds", `${i + 1}-${r.role}`, p);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content ?? "(deleted)\n");
    }
  });
  const finalGate = real && files.some((f) => f.after !== null) ? await real.check(files.filter((f) => f.after !== null).map((f) => f.path)) : null;
  const runs = await store.recentRuns(50);
  const verifications = (await Promise.all(files.map((f) => store.verificationsFor(f.path)))).flat();
  const byRole = (role: string) => runtime.runs.filter((r) => r.role === role);
  const summary = {
    topic: { title: values.title, summary: values.summary, details },
    outcome,
    durationMs: Date.now() - started,
    costs: Object.fromEntries(["writer", "verifier"].map((role) => [role, byRole(role).map((r) => ({ model: r.model, costUsd: r.costUsd, durationMs: r.durationMs, turns: r.numTurns, status: r.status }))])),
    totalCostUsd: runs.reduce((s, r) => s + r.costMicros / 1e6, 0),
    files: files.map((f) => ({ path: f.path, created: f.before === null })),
    writerReports: byRole("writer").map((r) => r.structuredOutput),
    verifierVerdicts: byRole("verifier").map((r) => r.structuredOutput),
    verificationsRecorded: verifications.map((v) => ({ path: v.draftPath, verdict: v.verdict, attempt: v.attempt, reasons: v.reasons })),
    gateDuringPipeline: gateLog,
    gateFinal: finalGate,
    toolCalls: runtime.runs.map((r) => ({ role: r.role, tools: r.tools })),
    events: (await store.recentEvents(500)).reverse().map((e) => ({ at: e.createdAt.toISOString(), type: e.type, severity: e.severity, message: e.message, details: e.details })),
  };
  fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(summary, null, 2));
  console.log(
    `[full-run] ${outcome.status}${outcome.action ? ` (${outcome.action})` : ""}${outcome.repaired ? ", repaired" : ""}${outcome.revised ? ", revised" : ""}; cost $${summary.totalCostUsd.toFixed(4)}; ${Math.round(summary.durationMs / 1000)} s; files: ${files.map((f) => f.path).join(", ") || "none"}; output ${out}`,
  );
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
