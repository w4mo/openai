/**
 * Cleanup of the placeholder files the Claude Code runtime itself creates in the
 * working directory on Linux ("scrub-mode stubs"), so the post-run tree check does
 * not mistake them for writes by the model.
 *
 * What happens (reproduced in the agent container, Claude Code 2.1.354 via Agent SDK
 * 0.3.354): with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 on Linux, Claude Code runs Bash
 * subprocesses in an isolated namespace (docs: code.claude.com/docs/en/env-vars,
 * "What the subprocess environment scrub removes"). Within about a second of start-up,
 * before any API request, it creates 0-byte placeholder files at protected paths that
 * do not exist yet (.env*, .npmrc, package.json, lockfiles, .gitmodules,
 * .git/config.worktree, and .git/commondir holding "."), plus empty directories, and
 * appends "# claude-code scrub-mode stubs" and one "/<name>" line per root stub to
 * .git/info/exclude. They are bind-mount points for read-only masks (docs:
 * code.claude.com/docs/en/sandbox-troubleshooting, "Empty read-only files appear in
 * your project"; code.claude.com/docs/en/errors, "Sandbox mask files left behind at
 * write-deny paths"). When the session ends with an error (API unreachable) they are
 * left behind. Without the scrub and without the sandbox none are created; on macOS
 * only empty directories under .git appear.
 *
 * The rule below removes a file only if ALL of these hold:
 *  - where: its path is in the exact list RUNTIME_STUB_FILES (nothing else, no globs);
 *  - when:  it did not exist before the run, and its ctime (which user code cannot set)
 *           lies after the run started and at least CTIME_MARGIN_MS before the model
 *           could act: the first tool call reached the guard, or the first model output
 *           arrived. Every model-caused write needs a tool call, and every tool call
 *           passes the guard first, so nothing the model does can have an earlier ctime;
 *  - what:  a regular file (not a link), one hard link, owned by this uid, 0 bytes, or
 *           exactly "." for .git/commondir.
 * A file failing any test stays where it is and the tree guard reports it as before, so
 * a model-created empty .env is still a violation. .git/info/exclude is put back only if
 * the only change is the runtime's exact stub block. Empty runtime directories are removed
 * with rmdir (which fails on anything non-empty).
 */
import fs from "node:fs/promises";
import path from "node:path";

/** Root-level stub files, in the order Claude Code writes them to .git/info/exclude. */
export const RUNTIME_STUB_ROOT_FILES = [
  "bunfig.toml",
  "package.json",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".gitmodules",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.test",
  ".env.test.local",
  ".env.production",
  ".env.production.local",
] as const;

export const RUNTIME_STUB_FILES: readonly string[] = [...RUNTIME_STUB_ROOT_FILES, ".git/config.worktree", ".git/commondir"];

/** Exact content of a stub, by path (default: empty). */
const STUB_CONTENT: Record<string, string> = { ".git/commondir": "." };

/** Empty directories the runtime creates; removed deepest first, only if still empty. */
export const RUNTIME_STUB_DIRS: readonly string[] = [
  ".git/lfs/tmp/.claude-sandbox-noreplace",
  ".git/lfs/tmp",
  ".git/lfs/.claude-sandbox-noreplace",
  ".git/lfs",
  ".git/info/.claude-sandbox-noreplace",
  ".git/NOTES_MERGE_WORKTREE",
  ".git/remotes",
  ".git/modules",
  ".git/worktrees",
  ".git/glab-cli",
  ".git/branches",
  ".claude/agents",
  ".claude/commands",
  ".claude",
  "node_modules/.bin",
  "node_modules",
];

export const EXCLUDE_PATH = ".git/info/exclude";
/** Stubs appear about a second after start-up, model actions seconds later; this keeps a safe gap. */
export const CTIME_MARGIN_MS = 250;
export const STUB_BLOCK_HEADER = "# claude-code scrub-mode stubs";

export interface ArtifactBaseline {
  /** Wall-clock ms when the baseline was taken (just before the runtime started). */
  takenAt: number;
  /** Stub files and directories that already existed. */
  existing: Set<string>;
  /** Content of .git/info/exclude before the run, or null if absent. */
  exclude: string | null;
}

export interface ArtifactCleanup {
  removed: string[];
  /** Changes that were exactly undone (e.g. .git/info/exclude back to its old bytes). */
  restored: string[];
  /** Stub-list paths that were left in place, with the failed test. */
  kept: Array<{ path: string; why: string }>;
}

async function lstat(p: string) {
  try {
    return await fs.lstat(p);
  } catch {
    return null;
  }
}

export async function captureArtifactBaseline(repoRoot: string, now: number = Date.now()): Promise<ArtifactBaseline> {
  const existing = new Set<string>();
  for (const rel of [...RUNTIME_STUB_FILES, ...RUNTIME_STUB_DIRS]) {
    if (await lstat(path.join(repoRoot, rel))) existing.add(rel);
  }
  const exclude = await fs.readFile(path.join(repoRoot, EXCLUDE_PATH), "utf8").catch(() => null);
  return { takenAt: now, existing, exclude };
}

/** True if `after` is `before` plus exactly the runtime's stub block (lines only from the stub list). */
export function isOnlyStubBlock(before: string | null, after: string): boolean {
  const base = before ?? "";
  if (!after.startsWith(base)) return false;
  const lines = after.slice(base.length).split("\n").filter((l) => l.length > 0);
  if (lines.length < 2 || lines[0] !== STUB_BLOCK_HEADER) return false;
  const allowed = new Set(RUNTIME_STUB_ROOT_FILES.map((f) => `/${f}`));
  const seen = new Set<string>();
  for (const l of lines.slice(1)) {
    if (!allowed.has(l) || seen.has(l)) return false;
    seen.add(l);
  }
  return true;
}

/**
 * Removes runtime stubs created during the run. `modelActedAt` is the earliest moment
 * the model could have caused a write (first guarded tool call or first model output),
 * or null if it never did; files whose ctime is not strictly earlier are kept.
 */
export async function cleanupRuntimeArtifacts(
  repoRoot: string,
  baseline: ArtifactBaseline,
  modelActedAt: number | null,
  endedAt: number = Date.now(),
): Promise<ArtifactCleanup> {
  const cutoff = modelActedAt ?? endedAt;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const out: ArtifactCleanup = { removed: [], restored: [], kept: [] };

  for (const rel of RUNTIME_STUB_FILES) {
    if (baseline.existing.has(rel)) continue;
    const abs = path.join(repoRoot, rel);
    const st = await lstat(abs);
    if (!st) continue;
    const keep = (why: string) => out.kept.push({ path: rel, why });
    if (!st.isFile()) {
      keep("not a regular file");
      continue;
    }
    if (st.nlink !== 1) {
      keep("has other hard links");
      continue;
    }
    if (uid !== null && st.uid !== uid) {
      keep("owned by another user");
      continue;
    }
    // ctime has sub-millisecond precision, the baseline clock whole milliseconds.
    if (st.ctimeMs < baseline.takenAt - 1) {
      keep("changed before the run started");
      continue;
    }
    // Clearly before the model's first action (kernel file times can trail the wall clock
    // by a tick, hence the margin); if the model never acted, any time up to now.
    if (modelActedAt !== null ? !(st.ctimeMs < cutoff - CTIME_MARGIN_MS) : st.ctimeMs > cutoff + 1) {
      keep("created after the model could act");
      continue;
    }
    const want = STUB_CONTENT[rel] ?? "";
    if (st.size !== Buffer.byteLength(want)) {
      keep("not an empty stub");
      continue;
    }
    if (want.length > 0 && (await fs.readFile(abs, "utf8")) !== want) {
      keep("unexpected content");
      continue;
    }
    await fs.unlink(abs);
    out.removed.push(rel);
  }

  const excludeAbs = path.join(repoRoot, EXCLUDE_PATH);
  const current = await fs.readFile(excludeAbs, "utf8").catch(() => null);
  if (current !== null && current !== baseline.exclude && isOnlyStubBlock(baseline.exclude, current)) {
    if (baseline.exclude === null) await fs.unlink(excludeAbs);
    else await fs.writeFile(excludeAbs, baseline.exclude);
    out.restored.push(EXCLUDE_PATH);
  }

  for (const rel of RUNTIME_STUB_DIRS) {
    if (baseline.existing.has(rel)) continue;
    try {
      await fs.rmdir(path.join(repoRoot, rel));
      out.removed.push(`${rel}/`);
    } catch {
      // absent or not empty: leave it
    }
  }
  return out;
}
