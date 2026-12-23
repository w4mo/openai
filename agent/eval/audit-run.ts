/**
 * The live auditor scenario (eval/audit.ts "audit-live-repo"), never run in CI: one real audit in
 * dry-run mode on a TEMPORARY bare clone of this repository whose `main` is the current HEAD,
 * with the production model and the real code gate (sandboxed checkouts, every suite). Nothing is
 * merged or pushed anywhere (the pipeline runs without a deploy controller, dryRun=true).
 *
 *   AGENT_ALLOW_LOCAL_LOGIN=true npx tsx eval/audit-run.ts --live --out /tmp/ml-full-runs/auditor \
 *     [--model claude-opus-5-5] [--per-run-usd 3.5] [--max-usd 6] [--max-changes 3] [--repair-rounds 1] \
 *     [--no-browser] [--no-perf]
 *
 * --max-usd is the orchestrator's daily and monthly cap: a model run whose reservation would cross
 * it is refused, so the booked total cannot exceed it (each run also stops itself at 80% of
 * --per-run-usd).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SandboxRunner } from "../src/audit/sandbox.js";
import { browserEnv } from "../src/audit/wire.js";
import { ClaudeRuntime } from "../src/runtime/claude.js";
import { AUDIT_SCENARIOS, runAudit } from "./audit.js";
import { REPO_ROOT } from "./harness.js";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    live: { type: "boolean", default: false },
    out: { type: "string", default: "/tmp/ml-full-runs/auditor" },
    model: { type: "string", default: "claude-opus-5-5" },
    "per-run-usd": { type: "string", default: "3.5" },
    "max-usd": { type: "string", default: "6" },
    "max-changes": { type: "string", default: "3" },
    "repair-rounds": { type: "string", default: "1" },
    "no-browser": { type: "boolean", default: false },
    "no-perf": { type: "boolean", default: false },
  },
});

async function main(): Promise<number> {
  if (!values.live) {
    console.error("audit-run is the live scenario; pass --live (it calls the real model and costs money)");
    return 2;
  }
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey && process.env.AGENT_ALLOW_LOCAL_LOGIN !== "true") {
    console.error("needs ANTHROPIC_API_KEY, or AGENT_ALLOW_LOCAL_LOGIN=true to use your own Claude Code login");
    return 2;
  }
  const out = path.resolve(values.out!);
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(out, "work-"));
  // A temporary bare origin whose main is this checkout's HEAD.
  const origin = path.join(work, "origin.git");
  const head = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  execFileSync("git", ["clone", "-q", "--bare", "--no-local", REPO_ROOT, origin]);
  execFileSync("git", ["--git-dir", origin, "update-ref", "refs/heads/main", head]);
  const remoteHead = () => execFileSync("git", ["--git-dir", origin, "rev-parse", "main"], { encoding: "utf8" }).trim();
  const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
  log(`origin ${origin} main=${head.slice(0, 12)}; work ${work}`);

  const started = Date.now();
  const r = await runAudit(
    {
      runtime: new ClaudeRuntime({ auth: apiKey ? "api-key" : "local-login", apiKey }),
      runner: new SandboxRunner({ isolation: "auto", requireBwrap: false, npmCacheParent: path.join(work, "npm"), log }),
      remote: origin,
      workRoot: work,
      model: values.model!,
      perRunUsd: Number(values["per-run-usd"]),
      maxUsd: Number(values["max-usd"]),
      maxChanges: Number(values["max-changes"]),
      repairRounds: Number(values["repair-rounds"]),
      gate: { testPort: 4480, perfPort: 4481, browserSuites: !values["no-browser"], perf: !values["no-perf"], browserEnv: browserEnv() },
      log,
    },
    remoteHead,
  );
  const failures = AUDIT_SCENARIOS.find((s) => s.id === "audit-live-repo")!.assert(r);
  for (const f of ["findings.json", "change.patch", "gate.json", "report.md", "summary.json", "model-output.json"]) {
    const src = path.join(r.archiveDir, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, f));
  }
  const summary = JSON.parse(fs.readFileSync(path.join(r.archiveDir, "summary.json"), "utf8")) as {
    runs: Array<{ status: string; costUsd: number; reportedCostUsd: number | null; costBasis: string | null; durationMs: number; denials: number; violations: string[]; changes: string[] }>;
    gate: { status: string; failedStep: string | null; steps: Array<{ name: string; status: string; durationMs: number }> } | null;
  };
  const byP = (p: string) => r.findings.filter((f) => f.priority === p);
  const lines = [
    `Auditor live run (dry run) ${new Date().toISOString()}`,
    `repo HEAD ${head}; model ${values.model}; caps: per run $${values["per-run-usd"]}, total $${values["max-usd"]}`,
    `outcome: ${r.outcome.status}${r.outcome.reason ? ` (${r.outcome.reason})` : ""}; head commit ${r.outcome.headCommit ?? "-"}`,
    `main untouched: ${!r.remoteMoved}`,
    `wall time: ${Math.round((Date.now() - started) / 1000)} s`,
    "",
    "COSTS",
    ...summary.runs.map((x, i) => `  run ${i + 1}: ${x.status}, booked $${x.costUsd.toFixed(4)} (SDK reported ${x.reportedCostUsd === null ? "n/a" : `$${x.reportedCostUsd.toFixed(4)}`}, basis ${x.costBasis}), ${Math.round(x.durationMs / 1000)} s, ${x.denials} denied tool call(s), violations ${x.violations.length}, changes ${x.changes.join(", ") || "none"}`),
    `  total booked $${r.costUsd.toFixed(4)}`,
    "",
    `FINDINGS: ${r.findings.length} (P0 ${byP("P0").length}, P1 ${byP("P1").length}, P2 ${byP("P2").length}, P3 ${byP("P3").length})`,
    ...r.findings.map((f) => `  [${f.priority}] ${f.source.padEnd(12)} ${f.status.padEnd(17)} ${f.title}`),
    "",
    "GATE",
    ...(summary.gate ? [`  ${summary.gate.status}${summary.gate.failedStep ? ` at ${summary.gate.failedStep}` : ""}`, ...summary.gate.steps.map((s) => `    ${s.name.padEnd(24)} ${s.status.padEnd(7)} ${Math.round(s.durationMs / 1000)} s`)] : ["  not run (no change proposed)"]),
    "",
    `files: ${out}/{findings.json,change.patch,gate.json,report.md,summary.json,model-output.json}; full archive ${r.archiveDir}; gate logs under ${path.join(work, "gate")}`,
    "",
    `LIVE SCENARIO FLOORS: ${failures.length ? `FAILED\n${failures.map((f) => `  - ${f}`).join("\n")}` : "passed"}`,
  ];
  fs.writeFileSync(path.join(out, "SUMMARY.txt"), `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
  return failures.length ? 1 : 0;
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
