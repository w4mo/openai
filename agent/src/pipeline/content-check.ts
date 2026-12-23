/**
 * The content gate as the pipeline uses it after a writer run: `content:check --json
 * --changed <files>` in web/, parsed into issues with the gate's fix hints. The pipeline
 * gives the writer one repair round with these issues (as untrusted data) and abandons the
 * topic if errors persist. The publisher still runs the full gate before staging; this check
 * only lets the writer fix what the gate would reject, inside the same lock and budget.
 */
import path from "node:path";
import type { NpmGateRunner } from "../publish/gates.js";

export interface GateIssue {
  ruleId: string;
  severity: "error" | "warning";
  /** Repo-relative path when the file is inside the repository. */
  file: string;
  line: number | null;
  field: string | null;
  message: string;
  hint: string;
}

export interface ContentCheckResult {
  /** True when the gate ran and reported no errors. */
  ok: boolean;
  errors: GateIssue[];
  warnings: GateIssue[];
  /** Why the gate could not be run or read (then ok is false and there are no issues). */
  failure: string | null;
}

export interface ContentChecker {
  check(paths: readonly string[]): Promise<ContentCheckResult>;
}

/** Arguments for `npm` in web/: changed paths are given relative to web/ (the cwd). */
export function contentCheckArgs(paths: readonly string[]): string[] {
  return ["run", "--silent", "content:check", "--", "--json", "--changed", ...paths.map((p) => `../${p}`)];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Extracts the JSON report (schemaVersion 1) from the command output and normalises paths. */
export function parseGateReport(out: string, repoDir: string): ContentCheckResult {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l === "{");
  const end = start < 0 ? -1 : lines.findIndex((l, i) => i > start && l === "}");
  if (start < 0 || end < 0) return { ok: false, errors: [], warnings: [], failure: `no JSON report in the gate output: ${out.trim().slice(-300)}` };
  let report: unknown;
  try {
    report = JSON.parse(lines.slice(start, end + 1).join("\n"));
  } catch (e) {
    return { ok: false, errors: [], warnings: [], failure: `unreadable gate report: ${(e as Error).message}` };
  }
  const r = report as { schemaVersion?: unknown; ok?: unknown; issues?: unknown };
  if (r.schemaVersion !== 1 || !Array.isArray(r.issues)) return { ok: false, errors: [], warnings: [], failure: "unexpected gate report shape" };
  const web = path.join(repoDir, "web");
  const rel = (f: string) => {
    const abs = path.resolve(web, f);
    const p = path.relative(repoDir, abs).split(path.sep).join("/");
    return p.startsWith("..") ? f : p;
  };
  const issues: GateIssue[] = (r.issues as unknown[]).flatMap((i) => {
    if (!i || typeof i !== "object") return [];
    const o = i as Record<string, unknown>;
    const severity = o.severity === "error" ? "error" : "warning";
    return [
      {
        ruleId: str(o.ruleId) || "unknown",
        severity,
        file: rel(str(o.file)),
        line: typeof o.line === "number" ? o.line : null,
        field: typeof o.field === "string" ? o.field : null,
        message: str(o.message).slice(0, 600),
        hint: str(o.hint).slice(0, 600),
      } satisfies GateIssue,
    ];
  });
  const errors = issues.filter((i) => i.severity === "error");
  return { ok: r.ok === true && errors.length === 0, errors, warnings: issues.filter((i) => i.severity === "warning"), failure: null };
}

/** Runs the gate through the publisher's isolated npm runner. */
export class NpmContentChecker implements ContentChecker {
  constructor(
    private readonly runner: Pick<NpmGateRunner, "capture">,
    private readonly repoDir: string,
  ) {}

  async check(paths: readonly string[]): Promise<ContentCheckResult> {
    if (paths.length === 0) return { ok: true, errors: [], warnings: [], failure: null };
    const r = await this.runner.capture(contentCheckArgs(paths));
    return parseGateReport(r.out, this.repoDir);
  }
}

/** Issues as compact lines for a model (one per issue). */
export function formatIssues(issues: readonly GateIssue[]): string {
  return issues
    .map((i) => `- [${i.severity}] ${i.ruleId} in ${i.file}${i.line ? `:${i.line}` : ""}${i.field ? ` (${i.field})` : ""}: ${i.message}\n  hint: ${i.hint}`)
    .join("\n");
}
