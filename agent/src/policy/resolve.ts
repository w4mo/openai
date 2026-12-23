/**
 * Canonicalises a model-supplied path into a repo-relative path.
 *
 * `path.resolve` removes `..`; `realpath` on the deepest existing ancestor resolves
 * symlinks and, on case-insensitive file systems (macOS), restores the on-disk case,
 * so `AGENT/x` and `content/link-to-agent/x` both become `agent/x`. A dangling
 * symlink anywhere on the way is refused, since its target could be created later.
 * File system access is injected so the logic can be tested with fakes as well as
 * with real symlinks.
 */
import fs from "node:fs";
import path from "node:path";
import { validateRawPath } from "./paths.js";

export interface FsProbe {
  /** Like fs.realpathSync.native; throws with code ENOENT/ENOTDIR when missing. */
  realpath(p: string): string;
  /** Like fs.lstatSync; returns null when nothing exists at p. */
  lstat(p: string): { isSymbolicLink(): boolean; isFile(): boolean; nlink: number } | null;
}

export const nodeFs: FsProbe = {
  realpath: (p) => fs.realpathSync.native(p),
  lstat: (p) => {
    try {
      return fs.lstatSync(p);
    } catch {
      return null;
    }
  },
};

export type Resolved =
  | { ok: true; abs: string; rel: string; exists: boolean; nlink: number }
  | { ok: false; code: "invalid_path" | "outside_repo" | "symlink_escape"; reason: string };

function errCode(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : undefined;
}

/**
 * @param raw     path as given by the model (absolute or relative to cwd)
 * @param cwd     the session working directory (absolute)
 * @param repoRoot canonical (realpath'd) repository root
 */
export function resolveRepoPath(raw: unknown, cwd: string, repoRoot: string, probe: FsProbe = nodeFs): Resolved {
  const valid = validateRawPath(raw);
  if (!valid.ok) return { ok: false, code: "invalid_path", reason: valid.reason };

  const abs = path.resolve(cwd, valid.value);
  const tail: string[] = [];
  let current = abs;
  let canonical: string | null = null;
  for (;;) {
    try {
      canonical = path.join(probe.realpath(current), ...tail.slice().reverse());
      break;
    } catch (e) {
      const code = errCode(e);
      if (code === "ELOOP") return { ok: false, code: "symlink_escape", reason: "symlink loop" };
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return { ok: false, code: "invalid_path", reason: `cannot resolve path (${code ?? "unknown error"})` };
      }
      if (probe.lstat(current)?.isSymbolicLink()) {
        return { ok: false, code: "symlink_escape", reason: "path goes through a dangling symlink" };
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      tail.push(path.basename(current));
      current = parent;
    }
  }
  if (canonical === null) return { ok: false, code: "invalid_path", reason: "path cannot be resolved" };

  canonical = canonical.normalize("NFC");
  const rel = path.relative(repoRoot, canonical);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return { ok: false, code: "outside_repo", reason: "path resolves outside the repository" };
  }
  const relPosix = rel.split(path.sep).join("/");
  const stat = probe.lstat(canonical);
  return { ok: true, abs: canonical, rel: relPosix, exists: stat !== null, nlink: stat?.isFile() ? stat.nlink : 1 };
}
