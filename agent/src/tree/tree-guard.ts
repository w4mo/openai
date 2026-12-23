/**
 * Post-run working-tree check (enforcement layer b). Independent of the tools: it
 * compares the whole tree before and after a run, however files were changed.
 *
 * A snapshot has two parts:
 * - a git tree object of every non-ignored file, written through a temporary index
 *   (GIT_INDEX_FILE) so the real index, HEAD and refs are untouched. It gives exact
 *   content comparison and lets us restore content afterwards.
 * - an lstat signature of every file and symlink, ignored ones included (.env, .git
 *   metadata, node_modules), using ctime, which user code cannot set back. This
 *   catches changes git cannot see. Only .git/objects, .git/logs and .git/index are
 *   skipped, since git itself writes there.
 * Restoring puts git-visible files back from the before-tree and deletes files that
 * were created. A modified or deleted ignored file cannot be restored (its old
 * content was never copied, on purpose, since such files are often secrets); the
 * caller treats that as critical.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface TreeSnapshot {
  treeId: string;
  files: Map<string, string>;
}

export type ChangeKind = "added" | "modified" | "deleted";

export interface TreeChange {
  path: string;
  kind: ChangeKind;
  /** True if git tracks the path's content (not ignored), so it can be restored. */
  gitVisible: boolean;
}

const SKIP = new Set([".git/logs", ".git/index"]);

/**
 * Inside .git/objects only content-addressed data is skipped (loose objects, packs and
 * git's own temporary files there): git writes those itself, and they cannot change what
 * any ref points to. Everything else, notably objects/info/alternates (a persistence
 * channel that makes the clone read objects from another directory), is tracked.
 */
const OBJECT_DATA = /^\.git\/objects\/(?:[0-9a-f]{2}(?:\/|$)|pack(?:\/|$))/;
const skipped = (rel: string): boolean => SKIP.has(rel) || OBJECT_DATA.test(rel);

export class TreeGuard {
  constructor(private readonly repoRoot: string) {}

  private async git(args: string[], indexFile?: string, input?: string): Promise<string> {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}),
    };
    const child = exec("git", ["-C", this.repoRoot, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
      env,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (input !== undefined) {
      child.child.stdin?.end(input);
    }
    const { stdout } = await child;
    return stdout;
  }

  private async withTempIndex<T>(fn: (index: string) => Promise<T>): Promise<T> {
    const index = path.join(os.tmpdir(), `agent-index-${randomUUID()}`);
    try {
      return await fn(index);
    } finally {
      await fs.rm(index, { force: true });
    }
  }

  async snapshot(): Promise<TreeSnapshot> {
    const treeId = await this.treeId();
    return { treeId, files: await this.statAll() };
  }

  /** Git tree id of every non-ignored file (content and mode), via a temporary index. */
  async treeId(): Promise<string> {
    return this.withTempIndex(async (index) => {
      await this.git(["add", "-A", "--", "."], index);
      return (await this.git(["write-tree"], index)).trim();
    });
  }

  /** Text of a path in a snapshot's tree, or null when the snapshot does not have it. */
  async textAt(treeId: string, rel: string): Promise<string | null> {
    try {
      return await this.git(["cat-file", "blob", `${treeId}:${rel}`]);
    } catch {
      return null;
    }
  }

  private async statAll(): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    const walk = async (relDir: string): Promise<void> => {
      const abs = path.join(this.repoRoot, relDir);
      let entries: string[];
      try {
        entries = await fs.readdir(abs);
      } catch {
        return;
      }
      await Promise.all(
        entries.map(async (name) => {
          const rel = relDir ? `${relDir}/${name}` : name;
          if (skipped(rel)) return;
          let st;
          try {
            st = await fs.lstat(path.join(this.repoRoot, rel));
          } catch {
            return;
          }
          if (st.isDirectory()) return walk(rel);
          if (st.isSymbolicLink()) {
            const target = await fs.readlink(path.join(this.repoRoot, rel)).catch(() => "?");
            files.set(rel.normalize("NFC"), `l:${target}:${st.ctimeMs}`);
          } else {
            files.set(rel.normalize("NFC"), `f:${st.size}:${st.ctimeMs}:${st.mtimeMs}:${st.ino}:${st.mode}:${st.nlink}`);
          }
        }),
      );
    };
    await walk("");
    return files;
  }

  async diff(before: TreeSnapshot, after: TreeSnapshot): Promise<TreeChange[]> {
    const changes = new Map<string, TreeChange>();
    if (before.treeId !== after.treeId) {
      const out = await this.git(["diff-tree", "-r", "-z", "--no-renames", "--name-status", before.treeId, after.treeId]);
      const parts = out.split("\0").filter((p) => p.length > 0);
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const status = parts[i]!;
        const p = parts[i + 1]!.normalize("NFC");
        const kind: ChangeKind = status.startsWith("A") ? "added" : status.startsWith("D") ? "deleted" : "modified";
        // Only ignore rules changed for this file (it is byte-for-byte the same file on disk):
        // the ignore-file edit itself is reported, the file is not.
        const sigBefore = before.files.get(p);
        if (kind !== "modified" && sigBefore !== undefined && sigBefore === after.files.get(p)) continue;
        changes.set(p, { path: p, kind, gitVisible: true });
      }
    }
    for (const [p, sig] of after.files) {
      if (changes.has(p)) continue;
      const old = before.files.get(p);
      if (old === undefined) changes.set(p, { path: p, kind: "added", gitVisible: false });
      else if (old !== sig) changes.set(p, { path: p, kind: "modified", gitVisible: false });
    }
    for (const p of before.files.keys()) {
      if (!changes.has(p) && !after.files.has(p)) changes.set(p, { path: p, kind: "deleted", gitVisible: false });
    }
    return [...changes.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Reverts every given change. Returns the paths that could not be restored. */
  async restore(before: TreeSnapshot, changes: readonly TreeChange[]): Promise<{ unrestorable: string[] }> {
    const unrestorable: string[] = [];
    // A git-visible path that git reports as added might still have existed as an
    // ignored file before; only paths absent from the before-snapshot are deleted.
    const toDelete = changes.filter((c) => c.kind === "added" && !before.files.has(c.path));
    const toCheckout = changes.filter((c) => c.gitVisible && c.kind !== "added");
    for (const c of changes) {
      if (!c.gitVisible && c.kind !== "added") unrestorable.push(c.path);
      if (c.gitVisible && c.kind === "added" && before.files.has(c.path)) unrestorable.push(c.path);
    }

    for (const c of toDelete) {
      const abs = path.join(this.repoRoot, c.path);
      await fs.rm(abs, { force: true, recursive: false }).catch(async () => {
        // A directory now sits where a file was created; remove it entirely.
        await fs.rm(abs, { force: true, recursive: true });
      });
      await this.pruneEmptyParents(path.dirname(c.path));
    }

    if (toCheckout.length > 0) {
      await this.withTempIndex(async (index) => {
        await this.git(["read-tree", before.treeId], index);
        await this.git(["checkout-index", "-f", "-z", "--stdin"], index, toCheckout.map((c) => c.path).join("\0") + "\0");
      });
    }
    return { unrestorable: [...new Set(unrestorable)].sort() };
  }

  private async pruneEmptyParents(relDir: string): Promise<void> {
    let dir = relDir;
    while (dir && dir !== "." && dir !== "/") {
      try {
        await fs.rmdir(path.join(this.repoRoot, dir));
      } catch {
        return;
      }
      dir = path.dirname(dir);
    }
  }
}
