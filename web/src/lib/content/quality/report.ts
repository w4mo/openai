import type { ContentIssue } from "../repository";
import type { QualityIssue } from "./types";

/** An issue as emitted by either the schema layer (no rule id) or the quality gate. */
export type AnyIssue = ContentIssue & Partial<Pick<QualityIssue, "ruleId" | "hint" | "related">>;

/** Stable machine-readable issue (see `JsonReport`). */
export interface JsonIssue {
  ruleId: string;
  severity: "error" | "warning";
  file: string;
  line: number | null;
  field: string | null;
  message: string;
  hint: string;
}

export interface JsonReport {
  /** Bump on breaking changes to this shape. */
  schemaVersion: 1;
  ok: boolean;
  root: string;
  mode: "all" | "changed";
  counts: { errors: number; warnings: number; byRule: Record<string, { errors: number; warnings: number }> };
  stats: { posts: number; companies: number; models: number; topics: number; comparisons: number; durationMs: number };
  issues: JsonIssue[];
}

/** Rule id for issues that come from the schema/reference layer rather than the quality rules. */
export function ruleIdOf(issue: AnyIssue): string {
  if (issue.ruleId) return issue.ruleId;
  if (issue.field === "body") return "mdx/safety";
  return "schema";
}

const SCHEMA_HINT = "Fix the field as the message says; the frontmatter and entity schemas are in web/src/lib/content/schemas.ts.";
const MDX_HINT = "Use plain Markdown (+ GFM tables) and only the allowed components KeyTakeaways, DataTable and Callout; escape literal braces as \\{.";

export function hintOf(issue: AnyIssue): string {
  return issue.hint ?? (issue.field === "body" ? MDX_HINT : SCHEMA_HINT);
}

export function countByRule(issues: AnyIssue[]): Record<string, { errors: number; warnings: number }> {
  const out: Record<string, { errors: number; warnings: number }> = {};
  for (const i of issues) {
    const e = (out[ruleIdOf(i)] ??= { errors: 0, warnings: 0 });
    if (i.severity === "error") e.errors++;
    else e.warnings++;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

export function toJsonIssue(i: AnyIssue): JsonIssue {
  return {
    ruleId: ruleIdOf(i),
    severity: i.severity,
    file: i.file,
    line: i.line ?? null,
    field: i.field ?? null,
    message: i.message,
    hint: hintOf(i),
  };
}

export function buildJsonReport(args: {
  root: string;
  mode: "all" | "changed";
  issues: AnyIssue[];
  stats: JsonReport["stats"];
}): JsonReport {
  const errors = args.issues.filter((i) => i.severity === "error").length;
  return {
    schemaVersion: 1,
    ok: errors === 0,
    root: args.root,
    mode: args.mode,
    counts: { errors, warnings: args.issues.length - errors, byRule: countByRule(args.issues) },
    stats: args.stats,
    issues: args.issues.map(toJsonIssue),
  };
}

/** One-line-per-rule summary, e.g. `  sourcing/price-contradiction: 1 error`. */
export function formatRuleSummary(byRule: Record<string, { errors: number; warnings: number }>): string[] {
  return Object.entries(byRule).map(([id, c]) => {
    const parts = [c.errors ? `${c.errors} error(s)` : "", c.warnings ? `${c.warnings} warning(s)` : ""].filter(Boolean);
    return `    ${id}: ${parts.join(", ")}`;
  });
}
