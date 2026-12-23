/**
 * Report files: atomic, idempotent, confined to <root>/reports/ (or, with `confine: ""`, to
 * <root> itself). Full reports go to the agent's private state directory (AGENT_REPORTS_DIR,
 * outside the clone: security audit C2); only the opt-in redacted public summaries are
 * written into the clone, under reports/public/. Never calls git; whether files are committed
 * is the publishing task's concern.
 */
import fs from "node:fs";
import path from "node:path";
import { isDayKey, isMonthKey } from "./time.js";

export interface WrittenReport {
  /** Absolute path of the report file. */
  path: string;
  /** Path relative to the repo root, with forward slashes (what a publisher would stage). */
  relativePath: string;
  /** False when the file already held identical content and was left untouched. */
  changed: boolean;
}

export function dailyReportRelPath(day: string): string {
  if (!isDayKey(day)) throw new Error(`invalid report date: ${day}`);
  return `reports/daily/${day}.md`;
}

export function monthlyReportRelPath(month: string): string {
  if (!isMonthKey(month)) throw new Error(`invalid report month: ${month}`);
  return `reports/monthly/${month}.md`;
}

/** Repo-relative path of the opt-in public daily summary. */
export function publicDailyRelPath(day: string): string {
  return dailyReportRelPath(day).replace(/^reports\//, "reports/public/");
}

/** Repo-relative path of the opt-in public monthly summary. */
export function publicMonthlyRelPath(month: string): string {
  return monthlyReportRelPath(month).replace(/^reports\//, "reports/public/");
}

/**
 * Writes a full (private) report into the state directory `dir`: <dir>/daily/<day>.md or
 * <dir>/monthly/<month>.md (`relPath` is the reports/... form). The directory is created.
 */
export function writePrivateReport(dir: string, relPath: string, content: string): WrittenReport {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return writeReportFile(dir, relPath.replace(/^reports\//, ""), content, { confine: "" });
}

/** Writes `content` to root/relPath, which must resolve inside root/reports (or inside root with `confine: ""`). */
export function writeReportFile(repoDir: string, relPath: string, content: string, opts: { confine?: string } = {}): WrittenReport {
  const root = fs.realpathSync.native(repoDir);
  const confine = opts.confine ?? "reports";
  const reportsRoot = confine ? path.join(root, confine) : root;
  const target = path.resolve(root, relPath);
  if (!target.startsWith(reportsRoot + path.sep) || !/\.md$/.test(target)) throw new Error(`refusing to write outside reports/: ${relPath}`);

  // Create reports/ and its subdirectories one level at a time, refusing symlinks, so nothing is
  // ever created or written through a link that leads outside reports/.
  const dir = path.dirname(target);
  let current = root;
  for (const segment of path.relative(root, dir).split(path.sep)) {
    current = path.join(current, segment);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st) fs.mkdirSync(current);
    else if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`report directory ${path.relative(root, current)} is a symlink or not a directory`);
  }
  const realDir = fs.realpathSync.native(dir);
  if (realDir !== reportsRoot && !realDir.startsWith(reportsRoot + path.sep)) throw new Error("report directory resolves outside reports/ (symlink?)");

  const finalPath = path.join(realDir, path.basename(target));
  const rel = path.relative(root, target).split(path.sep).join("/");
  try {
    if (fs.readFileSync(finalPath, "utf8") === content) return { path: finalPath, relativePath: rel, changed: false };
  } catch {
    // missing file: write it
  }
  const tmp = path.join(realDir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, "wx", 0o644);
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, finalPath);
  } catch (e) {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return { path: finalPath, relativePath: rel, changed: true };
}
