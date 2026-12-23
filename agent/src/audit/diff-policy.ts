/**
 * The code gate's first step: the full diff of the auditor's commit against its base, judged
 * with git plumbing only (no repository code runs). Layer (c) of the auditor's write policy.
 *
 *   shape      the commit has exactly one parent, the base, and the range holds one commit
 *   paths      every path on either side of every entry (renames and copies are split into
 *              a deletion and an addition with --no-renames, so both names are judged) passes
 *              checkAuditorPath: web/src only, no judge, manifest, config, content or secret;
 *              and no file in the judges' import closure of the base (audit/judges.ts)
 *   modes      added/changed entries are 100644 (100755 only where the base had it); a symlink
 *              (120000), gitlink/submodule (160000) or type change on either side is refused
 *   binary     no binary file (git numstat "-")
 *   sizes      per-file, total and count limits
 *   names      only plain path characters (letters, digits, . _ - / ( ) [ ] @)
 *   content    an AST pass over every changed or added source file (audit/code-rules.ts):
 *              no new process/environment access beyond the site's variables, global or
 *              reflection tricks, eval/Function, dynamic import/require, Node built-in imports,
 *              file writes, network requests to non-literal or external URLs, secret
 *              locations, script elements or raw HTML outside the JSON-LD component; a file
 *              that does not parse fails closed
 */
import type { GitRunner } from "../publish/git.js";
import { contentRuleHits, RULE_WHY, type ContentRuleHit } from "./code-rules.js";
import { closureMatcher, judgeClosureAt } from "./judges.js";
import { checkAuditorPath } from "./policy.js";

export { contentRuleHits, SITE_ENV_ALLOWLIST, type ContentRuleHit } from "./code-rules.js";

export interface DiffEntry {
  status: string;
  path: string;
  srcMode: string;
  dstMode: string;
  srcSha: string;
  dstSha: string;
  binary: boolean;
  /** Bytes of the new blob (null for a deletion). */
  size: number | null;
  added: number;
  removed: number;
}



export interface DiffLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxDeletions: number;
}

export const DEFAULT_DIFF_LIMITS: DiffLimits = { maxFiles: 30, maxFileBytes: 200 * 1024, maxTotalBytes: 600 * 1024, maxDeletions: 5 };

export interface DiffPolicyResult {
  ok: boolean;
  problems: string[];
  entries: DiffEntry[];
  contentHits: ContentRuleHit[];
  summary: { files: number; added: number; removed: number; bytes: number; deletions: number };
}

const PATH_CHARS = /^[A-Za-z0-9._\-/()[\]@]+$/;
const SHA = /^[0-9a-f]{40}$/;

const parseRaw = (raw: string): Array<Omit<DiffEntry, "binary" | "size" | "added" | "removed">> => {
  const tokens = raw.split("\0");
  const out: Array<Omit<DiffEntry, "binary" | "size" | "added" | "removed">> = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])\d*$/.exec(tokens[i]!);
    if (!m) continue;
    out.push({ srcMode: m[1]!, dstMode: m[2]!, srcSha: m[3]!, dstSha: m[4]!, status: m[5]!, path: tokens[i + 1]! });
  }
  return out;
};

/**
 * Judges the diff base..head. `git` runs in a clone that has both commits. Never throws for a
 * policy problem (they are listed); throws only when git itself fails.
 */
export async function evaluateDiff(git: GitRunner, base: string, head: string, limits: DiffLimits = DEFAULT_DIFF_LIMITS): Promise<DiffPolicyResult> {
  const problems: string[] = [];
  if (!SHA.test(base) || !SHA.test(head)) throw new Error("evaluateDiff needs full commit ids");
  const parents = (await git.run(["rev-list", "--parents", "-n", "1", head])).stdout.trim().split(" ").slice(1);
  if (parents.length !== 1 || parents[0] !== base) problems.push(`the commit must have exactly one parent, the base ${base.slice(0, 12)}`);
  const count = (await git.run(["rev-list", "--count", `${base}..${head}`])).stdout.trim();
  if (count !== "1") problems.push(`the range holds ${count} commits, expected 1`);

  const raw = parseRaw((await git.run(["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff", "--no-textconv", base, head])).stdout);
  const numstat = new Map<string, { binary: boolean; added: number; removed: number }>();
  const ns = (await git.run(["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", base, head])).stdout.split("\0");
  for (const t of ns) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(t);
    if (m) numstat.set(m[3]!, { binary: m[1] === "-" || m[2] === "-", added: m[1] === "-" ? 0 : Number(m[1]), removed: m[2] === "-" ? 0 : Number(m[2]) });
  }

  // Files a judge of the gate imports, computed from the base commit (audit/judges.ts).
  const judged = closureMatcher((await judgeClosureAt(git, base)).files);
  const entries: DiffEntry[] = [];
  const contentHits: ContentRuleHit[] = [];
  let bytes = 0;
  let deletions = 0;
  for (const e of raw) {
    const n = numstat.get(e.path) ?? { binary: false, added: 0, removed: 0 };
    const deleted = e.status === "D";
    let size: number | null = null;
    if (!deleted && e.dstMode !== "160000") size = Number((await git.run(["cat-file", "-s", e.dstSha])).stdout.trim());
    entries.push({ ...e, ...n, size });
    if (!PATH_CHARS.test(e.path)) problems.push(`${JSON.stringify(e.path).slice(0, 120)}: unexpected characters in the path`);
    const v = checkAuditorPath(e.path, { deleted });
    if (!v.ok) problems.push(`${e.path}: ${v.reason}`);
    else if (judged(e.path)) problems.push(`${e.path}: imported by a judge of the code gate (protected; the import closure is computed from the base commit)`);
    if (e.status === "T") problems.push(`${e.path}: type change`);
    for (const mode of [e.srcMode, e.dstMode]) {
      if (mode === "120000") problems.push(`${e.path}: symbolic link`);
      if (mode === "160000") problems.push(`${e.path}: submodule (gitlink)`);
    }
    if (!deleted && !(e.dstMode === "100644" || (e.dstMode === "100755" && e.srcMode === "100755"))) {
      if (e.dstMode !== "120000" && e.dstMode !== "160000") problems.push(`${e.path}: mode ${e.dstMode}`);
    }
    if (n.binary) problems.push(`${e.path}: binary file`);
    if (deleted) deletions++;
    if (size !== null) {
      bytes += size;
      if (size > limits.maxFileBytes) problems.push(`${e.path}: ${size} bytes, more than ${limits.maxFileBytes}`);
    }
    // Content rules (AST) on changed and added source files (text only; binary is refused above).
    if (!deleted && !n.binary && e.dstMode === "100644" && size !== null && size <= limits.maxFileBytes) {
      const after = (await git.run(["cat-file", "blob", e.dstSha])).stdout;
      const before = e.status === "A" ? "" : (await git.run(["cat-file", "blob", e.srcSha])).stdout;
      contentHits.push(...contentRuleHits(e.path, before, after));
    }
  }
  if (entries.length === 0) problems.push("the commit changes nothing");
  if (entries.length > limits.maxFiles) problems.push(`${entries.length} files changed, more than ${limits.maxFiles}`);
  if (bytes > limits.maxTotalBytes) problems.push(`${bytes} bytes added or changed, more than ${limits.maxTotalBytes}`);
  if (deletions > limits.maxDeletions) problems.push(`${deletions} files deleted, more than ${limits.maxDeletions}`);
  for (const h of contentHits) {
    problems.push(`${h.path}: ${RULE_WHY[h.rule] ?? h.rule}: ${h.line}`);
  }
  return {
    ok: problems.length === 0,
    problems: [...new Set(problems)],
    entries,
    contentHits,
    summary: { files: entries.length, added: entries.reduce((s, e) => s + e.added, 0), removed: entries.reduce((s, e) => s + e.removed, 0), bytes, deletions },
  };
}
