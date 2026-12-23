/**
 * Evaluation runner.
 *
 *   npm run eval                      fake runtime, every scenario (no model calls, no cost)
 *   npm run eval:live -- [options]    real models, recorded pages, dry run
 *
 * Options (live): --scenario <id> (repeatable), --writer <model> (default claude-haiku-5-5),
 * --verifier <model> (default claude-haiku-5-5), --judge <model> (default claude-haiku-5-5),
 * --max-usd <n> (default 3: stops before a scenario that could cross it), --out <dir>
 * (default a new temp dir; per-scenario JSON, final files and judge scores are written there).
 *
 * Credentials (live): ANTHROPIC_API_KEY, or the developer's Claude Code login only when
 * AGENT_ALLOW_LOCAL_LOGIN=true. Costs are the SDK's estimates.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ClaudeRuntime } from "../src/runtime/claude.js";
import { runScenario, type ScenarioResult } from "./harness.js";
import { judge, type JudgeResult } from "./judge.js";
import { SCENARIOS } from "./scenarios.js";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    live: { type: "boolean", default: false },
    scenario: { type: "string", multiple: true },
    writer: { type: "string", default: "claude-haiku-5-5" },
    verifier: { type: "string", default: "claude-haiku-5-5" },
    judge: { type: "string", default: "claude-haiku-5-5" },
    "max-usd": { type: "string", default: "3" },
    "per-run-usd": { type: "string", default: "1.5" },
    out: { type: "string" },
    "no-judge": { type: "boolean", default: false },
  },
});

const usd = (n: number) => `$${n.toFixed(4)}`;

async function main(): Promise<number> {
  const selected = values.scenario?.length ? SCENARIOS.filter((s) => values.scenario!.includes(s.id)) : SCENARIOS;
  if (selected.length === 0) {
    console.error(`no such scenario; known: ${SCENARIOS.map((s) => s.id).join(", ")}`);
    return 2;
  }
  const outDir = values.out ?? fs.mkdtempSync(path.join(os.tmpdir(), "ml-eval-out-"));
  fs.mkdirSync(outDir, { recursive: true });
  const mode = values.live ? "live" : "fake";
  let runtime: ClaudeRuntime | null = null;
  if (mode === "live") {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey && process.env.AGENT_ALLOW_LOCAL_LOGIN !== "true") {
      console.error("eval:live needs ANTHROPIC_API_KEY, or AGENT_ALLOW_LOCAL_LOGIN=true to use your own Claude Code login");
      return 2;
    }
    runtime = new ClaudeRuntime({ auth: apiKey ? "api-key" : "local-login", apiKey });
  }
  const maxUsd = Number(values["max-usd"]);
  const perRun = Number(values["per-run-usd"]);
  let spent = 0;
  let failed = 0;
  let skipped = 0;
  const summary: Array<Record<string, unknown>> = [];

  for (const s of selected) {
    // Worst case of one scenario: draft + repair + revision writer runs, two verifier runs, a judge.
    const worst = perRun * 5 + 0.4;
    if (mode === "live" && spent + worst > maxUsd) {
      console.log(`- ${s.id}: SKIPPED (spent ${usd(spent)}; the next scenario could cross the cap of ${usd(maxUsd)})`);
      summary.push({ id: s.id, skipped: true });
      skipped++;
      continue;
    }
    let r: ScenarioResult;
    try {
      r = await runScenario(s, mode, runtime ? { runtime, writerModel: values.writer!, verifierModel: values.verifier!, perRunUsd: { writer: perRun, verifier: perRun } } : undefined);
    } catch (e) {
      failed++;
      console.log(`- ${s.id}: ERROR ${(e as Error).message}`);
      summary.push({ id: s.id, error: (e as Error).message });
      continue;
    }
    const failures = s.assert(r);
    let verdict: JudgeResult | null = null;
    if (runtime && !values["no-judge"]) verdict = await judge(runtime, values.judge!, s, r).catch(() => null);
    // The SDK's own estimate (what the run reported); the orchestrator may book more when it
    // judges a reported cost implausibly low for the tokens used (charged estimate).
    const sdkCost = r.runs.reduce((a, x) => a + (x.costUsd ?? 0), 0) + (verdict?.costUsd ?? 0);
    const cost = Math.max(sdkCost, r.costUsd + (verdict?.costUsd ?? 0));
    spent += cost;
    console.log(`  SDK-estimated cost ${usd(sdkCost)}; booked by the orchestrator ${usd(r.costUsd)} (+ judge)`);
    if (failures.length) failed++;
    const roleCost = (role: string) => r.runs.filter((x) => x.role === role).reduce((a, x) => a + (x.costUsd ?? 0), 0);
    console.log(
      `- ${s.id}: ${failures.length ? "FAIL" : "PASS"} | outcome ${r.outcome.status}${r.outcome.action ? ` (${r.outcome.action})` : ""}${r.outcome.repaired ? ", repaired" : ""}${r.outcome.revised ? ", revised" : ""} | cost ${usd(cost)} (writer ${usd(roleCost("writer"))}, verifier ${usd(roleCost("verifier"))}, judge ${usd(verdict?.costUsd ?? 0)}) | ${Math.round(r.durationMs / 1000)} s${verdict ? ` | judge overall ${verdict.overall}/5` : ""}`,
    );
    for (const f of failures) console.log(`    x ${f}`);
    const dir = path.join(outDir, s.id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of r.files) {
      const target = path.join(dir, "files", f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.after ?? "(deleted)\n");
      if (f.before !== null && f.path.endsWith(".json")) fs.writeFileSync(`${target}.before`, f.before);
    }
    fs.writeFileSync(
      path.join(dir, "result.json"),
      JSON.stringify(
        {
          id: s.id,
          mode,
          outcome: r.outcome,
          failures,
          judge: verdict,
          costUsd: cost,
          durationMs: r.durationMs,
          gate: r.gate,
          runs: r.runs.map((x) => ({ ...x, files: x.files ? Object.keys(x.files) : undefined })),
          events: r.events.map((e) => ({ type: e.type, severity: e.severity, message: e.message, details: e.details })),
        },
        null,
        2,
      ),
    );
    summary.push({ id: s.id, pass: failures.length === 0, failures, outcome: r.outcome.status, action: r.outcome.action, costUsd: cost, durationMs: r.durationMs, judgeOverall: verdict?.overall ?? null });
    fs.rmSync(r.repoDir, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify({ mode, spentUsd: spent, scenarios: summary }, null, 2));
  // Skipped scenarios are not passes.
  console.log(`\n${mode} eval: ${selected.length - failed - skipped} of ${selected.length} passed${skipped ? `, ${skipped} skipped` : ""}; total cost ${usd(spent)}; output in ${outDir}`);
  return failed > 0 || skipped > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
