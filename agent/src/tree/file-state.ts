/**
 * What is really at a repo-relative path, judged by lstat (never following a link), and
 * the content hash a verdict is bound to.
 *
 * The hash is the git blob id (sha1 of "blob <size>\0<bytes>"), so the publisher can
 * compare it directly with what `git add` put into the index: an approval covers exactly
 * the bytes that get committed.
 *
 * Only regular files with a normal mode may be added or changed by a run: no symlinks,
 * no directories where a file is expected (a nested repository becomes a gitlink), no
 * device files, FIFOs or sockets, no executable bits (unless the file already had them in
 * HEAD), and nothing whose real path leaves the repository or differs from its own path
 * (a parent directory that is a symlink).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type FileKind = "file" | "symlink" | "directory" | "other" | "absent";

export interface FileState {
  kind: FileKind;
  size: number;
  mode: number;
  nlink: number;
  /** Git blob id of a regular file's bytes; for a symlink, of its target text; else null. */
  hash: string | null;
}

export function gitBlobHash(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function fileState(repoRoot: string, rel: string): FileState {
  const abs = path.join(repoRoot, rel);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return { kind: "absent", size: 0, mode: 0, nlink: 0, hash: null };
  }
  if (st.isSymbolicLink()) {
    let target = "";
    try {
      target = fs.readlinkSync(abs);
    } catch {
      // unreadable link: still a link
    }
    return { kind: "symlink", size: st.size, mode: st.mode, nlink: st.nlink, hash: gitBlobHash(Buffer.from(target)) };
  }
  if (st.isDirectory()) return { kind: "directory", size: 0, mode: st.mode, nlink: st.nlink, hash: null };
  if (!st.isFile()) return { kind: "other", size: st.size, mode: st.mode, nlink: st.nlink, hash: null };
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(abs);
  } catch {
    return { kind: "other", size: st.size, mode: st.mode, nlink: st.nlink, hash: null };
  }
  return { kind: "file", size: bytes.length, mode: st.mode, nlink: st.nlink, hash: gitBlobHash(bytes) };
}

/** Content hash recorded with a verdict, or null when there is no regular file. */
export function contentHashOf(repoRoot: string, rel: string): string | null {
  const s = fileState(repoRoot, rel);
  return s.kind === "file" ? s.hash : null;
}

/**
 * Reasons why an added or changed path is not an acceptable regular file (empty when it
 * is). `wasExecutable` says whether HEAD already had the file with mode 100755.
 */
export function unsafeFileReasons(repoRoot: string, rel: string, opts: { wasExecutable?: boolean } = {}): string[] {
  const s = fileState(repoRoot, rel);
  const reasons: string[] = [];
  if (s.kind === "symlink") reasons.push("is a symbolic link");
  else if (s.kind === "directory") reasons.push("is a directory (submodule or nested repository)");
  else if (s.kind === "other") reasons.push("is not a regular file (device, FIFO, socket or unreadable)");
  else if (s.kind === "file") {
    if ((s.mode & 0o111) !== 0 && !opts.wasExecutable) reasons.push("has an executable bit");
    if ((s.mode & 0o7000) !== 0) reasons.push("has a setuid, setgid or sticky bit");
    if (s.nlink > 1) reasons.push("has more than one hard link");
  }
  if (s.kind !== "absent") {
    try {
      const real = fs.realpathSync.native(path.join(repoRoot, path.dirname(rel)));
      const expected = path.join(fs.realpathSync.native(repoRoot), path.dirname(rel));
      if (real !== expected) reasons.push("its directory resolves through a symbolic link");
    } catch {
      reasons.push("its directory cannot be resolved");
    }
  }
  return reasons;
}
