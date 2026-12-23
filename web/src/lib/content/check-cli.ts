/**
 * `npm run content:check` — validates the content tree (schemas, references, MDX safety)
 * and runs the content quality gate (web/src/lib/content/quality). Exits non-zero on any
 * error; warnings are printed but do not fail the check.
 *
 * Usage: tsx src/lib/content/check-cli.ts [contentDir] [--json] [--changed <path...>] [--no-quality]
 *   --json            machine-readable report on stdout (schema: quality/report.ts `JsonReport`)
 *   --changed <path>  per-file rules only on these files (+ cross-file rules involving them);
 *                     paths are relative to the cwd or absolute; all following non-flag args are paths
 *   --no-quality      schema/reference checks only
 *   --timings         print milliseconds per rule family (text output only)
 */
import path from "node:path";
import { getContentRoot } from "./config";
import { runQualityGate } from "./quality";
import {
  buildJsonReport,
  formatRuleSummary,
  hintOf,
  ruleIdOf,
  countByRule,
  type AnyIssue,
} from "./quality/report";
import { formatIssue, readContent } from "./repository";

const args = process.argv.slice(2);
const flags = new Set<string>();
const positional: string[] = [];
const changed: string[] = [];
let inChanged = false;
for (const arg of args) {
  if (arg === "--changed") {
    inChanged = true;
    flags.add("changed");
  } else if (arg.startsWith("--")) {
    inChanged = false;
    flags.add(arg.slice(2));
  } else if (inChanged) changed.push(arg);
  else positional.push(arg);
}

const started = performance.now();
const root = positional[0] ?? getContentRoot();
const snapshot = readContent({ root });
const base: AnyIssue[] = [...snapshot.issues];
let qualityMs = 0;
let quality: AnyIssue[] = [];
let timings: Record<string, number> = {};
if (!flags.has("no-quality")) {
  const run = runQualityGate(snapshot, {
    changed: flags.has("changed") ? changed : undefined,
  });
  quality = run.issues;
  qualityMs = run.durationMs;
  timings = run.timings;
}

// In --changed mode the schema layer still reads everything, but only reports on the files involved.
const inScope = (file: string) =>
  !flags.has("changed") ||
  changed.some((c) => path.resolve(c) === path.resolve(file));
const issues: AnyIssue[] = [...base.filter((i) => inScope(i.file)), ...quality];
const errors = issues.filter((i) => i.severity === "error");
const warnings = issues.filter((i) => i.severity === "warning");
const durationMs = Math.round(performance.now() - started);

if (flags.has("json")) {
  const report = buildJsonReport({
    root: snapshot.root,
    mode: flags.has("changed") ? "changed" : "all",
    issues: [...errors, ...warnings],
    stats: {
      posts: snapshot.posts.length,
      companies: snapshot.companies.length,
      models: snapshot.models.length,
      topics: snapshot.topics.length,
      comparisons: snapshot.comparisons.length,
      durationMs,
    },
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  // No process.exit(): a large report written to a pipe would be cut off.
  process.exitCode = report.ok ? 0 : 1;
} else {
  printText();
}

function printText() {
  for (const issue of [...errors, ...warnings]) {
    const print = issue.severity === "error" ? console.error : console.warn;
    print(`${formatIssue(issue)} (rule: ${ruleIdOf(issue)})`);
    print(`    hint: ${hintOf(issue)}`);
  }

  console.log(
    `\ncontent:check ${snapshot.root}${flags.has("changed") ? ` (changed files only: ${changed.length})` : ""}\n` +
      `  ${snapshot.posts.length} valid post(s), ${snapshot.companies.length} compan(y/ies), ` +
      `${snapshot.models.length} model(s), ${snapshot.topics.length} topic(s), ` +
      `${snapshot.comparisons.length} comparison(s), ${snapshot.hubs.length} hub overview(s)\n` +
      `  ${errors.length} error(s), ${warnings.length} warning(s)  [${durationMs} ms, quality gate ${Math.round(qualityMs)} ms]`,
  );
  const byRule = formatRuleSummary(countByRule(issues));
  if (byRule.length > 0) console.log(`  by rule:\n${byRule.join("\n")}`);
  if (flags.has("timings")) {
    console.log(`  timings (ms):`);
    for (const [name, ms] of Object.entries(timings).sort((a, b) => b[1] - a[1])) console.log(`    ${name.padEnd(24)} ${Math.round(ms)}`);
  }
  if (errors.length > 0) console.error(`\nContent validation failed with ${errors.length} error(s); the build is blocked until they are fixed.`);
  process.exitCode = errors.length > 0 ? 1 : 0;
}
