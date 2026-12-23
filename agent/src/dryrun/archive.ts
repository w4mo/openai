/**
 * Dry-run archive (task 4.9, the dry-run week): while AGENT_DRY_RUN=true the scheduled system
 * runs for real (real sources, real models, the full pipeline) but never pushes, and every
 * content-pipeline run is kept here, on the agent's volume and outside the clone (the clone is
 * reset to origin/main before every run, which would otherwise wipe the drafts):
 *
 *   <dir>/index.jsonl                     one line per archived run (the summary command reads it)
 *   <dir>/<day>/<time>-<n>-topic-<id>/    one directory per pipeline run
 *       outcome.json                      status, action, topic and decision, every round's gate
 *                                         issues, quotation findings and verdicts, every model run
 *                                         with booked vs SDK-reported cost, tokens and duration
 *       files/<path>, files/<path>.before final state of every changed file, and its version before
 *       rounds/<n>-<label>/<path>         every writer round's drafts
 *       fetched/NNN.txt                   the pages the writer fetched, as the model saw them
 *   <dir>/reports/<daily|monthly>/...     the report files the scheduler wrote that day
 *
 * The archive is size-capped: after each write the oldest run directories are removed until the
 * total is under the cap; their index lines stay (marked `pruned`), so the summary keeps counting
 * them. Nothing here is ever committed, served or read by a model.
 */
import fs from "node:fs";
import path from "node:path";

export interface ArchivedRun {
  role: string;
  model: string | null;
  status: string;
  bookedUsd: number;
  reportedUsd: number | null;
  costBasis: string | null;
  durationMs: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  byModel?: Array<{ model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }>;
}

export interface ArchiveEntry {
  /** Pipeline outcome status (dry_run = would have published). */
  status: string;
  action: string | null;
  topicId: number | null;
  title: string | null;
  reason: string | null;
  startedAt: string;
  finishedAt: string;
  /** Changed files of the final state (posts, hubs, entities). */
  paths: string[];
  languages: string[];
  runs: ArchivedRun[];
  /** Per round: gate issues, quotation findings, verdicts (as recorded). */
  rounds: Array<Record<string, unknown>>;
  /** The deliberately broken draft check (dry run only), when it ran. */
  brokenDraftCheck?: { verdict: string; expected: "rejected"; mutation: string; reasons: string[] } | null;
  /** Claim checks the verifier reported for the approved round, by status. */
  claimChecks?: Record<string, number>;
  /** Quotation-check issues left at the end (should be 0 for an approved draft). */
  quoteIssues?: number;
  decision?: unknown;
}

export interface IndexLine extends Omit<ArchiveEntry, "rounds" | "decision"> {
  id: string;
  day: string;
  dir: string;
  bookedUsd: number;
  reportedUsd: number | null;
  pruned?: boolean;
}

export interface IndexProblem {
  /** 1-based line number in index.jsonl. */
  line: number;
  /** torn: the last line was cut off (a crash mid-append); unparsable: not JSON; not_a_record: JSON that is not an index record. */
  kind: "torn" | "unparsable" | "not_a_record";
}

/** What readIndex returns: the usable lines (an array), plus what was wrong with the file. */
export type IndexRead = IndexLine[] & { problems: IndexProblem[]; corrupt: string | null };

function isIndexRecord(v: unknown): v is IndexLine {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o.status === "string" && typeof o.finishedAt === "string" && (o.paths === undefined || Array.isArray(o.paths)) && (o.languages === undefined || Array.isArray(o.languages)) && (o.runs === undefined || Array.isArray(o.runs));
}

export interface ArchiveFile {
  path: string;
  before: string | null;
  after: string | null;
}

const SAFE_REL = /^(?:content|reports)\/[A-Za-z0-9._/-]+$/;

export class DryRunArchive {
  constructor(
    readonly dir: string,
    private readonly maxBytes: number,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get indexPath(): string {
    return path.join(this.dir, "index.jsonl");
  }

  /** Writes one pipeline run; returns its index line. Never throws for content problems (logs into the entry instead). */
  record(
    entry: ArchiveEntry,
    files: readonly ArchiveFile[],
    rounds: ReadonlyArray<{ label: string; files: ReadonlyArray<{ path: string; content: string | null }> }>,
    day: string,
    fetched: ReadonlyArray<{ url: string; text: string }> = [],
  ): IndexLine {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o750 });
    const now = this.clock();
    const stamp = now.toISOString().slice(11, 19).replace(/:/g, "");
    let n = 0;
    let rel: string;
    do {
      rel = path.posix.join(day, `${stamp}-${n}-topic-${entry.topicId ?? "none"}`);
      n += 1;
    } while (fs.existsSync(path.join(this.dir, rel)));
    const abs = path.join(this.dir, rel);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, "outcome.json"), `${JSON.stringify(entry, null, 1)}\n`);
    for (const f of files) {
      if (!SAFE_REL.test(f.path) || f.path.split("/").includes("..")) continue;
      if (f.after !== null) this.put(path.join(abs, "files", f.path), f.after);
      if (f.before !== null) this.put(path.join(abs, "files", `${f.path}.before`), f.before);
    }
    // The page texts the writer's runs fetched (as the model saw them), to check its evidence.
    fetched.forEach((f, i) => this.put(path.join(abs, "fetched", `${String(i + 1).padStart(3, "0")}.txt`), `URL: ${f.url.replace(/\s+/g, " ").slice(0, 2000)}\n\n${f.text}`));
    rounds.forEach((r, i) => {
      for (const f of r.files) {
        if (f.content === null || !SAFE_REL.test(f.path) || f.path.split("/").includes("..")) continue;
        this.put(path.join(abs, "rounds", `${i + 1}-${r.label.replace(/[^a-z0-9-]+/gi, "-")}`, f.path), f.content);
      }
    });
    const rest: Partial<ArchiveEntry> = { ...entry };
    delete rest.rounds;
    delete rest.decision;
    const line: IndexLine = {
      ...(rest as Omit<ArchiveEntry, "rounds" | "decision">),
      id: rel,
      day,
      dir: rel,
      bookedUsd: round6(entry.runs.reduce((a, r) => a + r.bookedUsd, 0)),
      reportedUsd: entry.runs.every((r) => r.reportedUsd === null) ? null : round6(entry.runs.reduce((a, r) => a + (r.reportedUsd ?? 0), 0)),
    };
    this.appendLine(`${JSON.stringify(line)}\n`);
    this.prune();
    return line;
  }

  /**
   * Appends one index record as a single write. When the file does not end in a newline (an
   * earlier process died mid-append), a newline goes first, so the torn fragment stays a line
   * of its own and cannot swallow this record.
   */
  private appendLine(text: string): void {
    const fd = fs.openSync(this.indexPath, "a+");
    try {
      const size = fs.fstatSync(fd).size;
      let prefix = "";
      if (size > 0) {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        if (last[0] !== 0x0a) prefix = "\n";
      }
      fs.writeSync(fd, `${prefix}${text}`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Copies report files (repo-relative reports/...) the scheduler just wrote. */
  copyReports(repoDir: string, paths: readonly string[]): void {
    for (const p of paths) {
      if (!SAFE_REL.test(p) || !p.startsWith("reports/")) continue;
      try {
        this.put(path.join(this.dir, p), fs.readFileSync(path.join(repoDir, p), "utf8"));
      } catch {
        // A report that could not be read is simply not archived.
      }
    }
    this.prune();
  }

  /**
   * Every usable index line (oldest first). Lines that are not JSON, or JSON that is not a
   * record (null, a number, an array), are skipped and listed in `problems` on the result;
   * a last line without its newline that does not parse is reported as a torn line. An index
   * that cannot be read at all, or that has content but no usable record, sets `corrupt`.
   */
  readIndex(): IndexRead {
    const out: IndexRead = Object.assign([] as IndexLine[], { problems: [] as IndexProblem[], corrupt: null as string | null });
    if (!fs.existsSync(this.indexPath)) return out;
    let raw: string;
    try {
      raw = fs.readFileSync(this.indexPath, "utf8");
    } catch (e) {
      out.corrupt = `indeks dosyası okunamadı (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`;
      return out;
    }
    const lines = raw.split("\n");
    const endsClean = raw.endsWith("\n") || raw === "";
    let nonBlank = 0;
    lines.forEach((text, i) => {
      if (!text.trim()) return;
      nonBlank += 1;
      const torn = i === lines.length - 1 && !endsClean;
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        out.problems.push({ line: i + 1, kind: torn ? "torn" : "unparsable" });
        return;
      }
      if (!isIndexRecord(value)) {
        out.problems.push({ line: i + 1, kind: "not_a_record" });
        return;
      }
      out.push({ ...value, paths: value.paths ?? [], languages: value.languages ?? [], runs: value.runs ?? [] });
    });
    if (nonBlank > 0 && out.length === 0) out.corrupt = `indekste ${nonBlank} satır var ama hiçbiri okunabilir bir kayıt değil`;
    return out;
  }

  private put(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  /** Removes the oldest run directories until the archive is under its cap; marks them pruned in the index. */
  prune(): void {
    let total = dirSize(this.dir);
    if (total <= this.maxBytes) return;
    const lines = this.readIndex();
    const pruned = new Set<string>();
    for (const l of lines) {
      if (total <= this.maxBytes) break;
      if (l.pruned) continue;
      const abs = path.join(this.dir, l.dir);
      const size = dirSize(abs);
      fs.rmSync(abs, { recursive: true, force: true });
      total -= size;
      pruned.add(l.id);
    }
    if (pruned.size === 0) return;
    const next = lines.map((l) => (pruned.has(l.id) ? { ...l, pruned: true } : l));
    const tmp = `${this.indexPath}.tmp`;
    fs.writeFileSync(tmp, next.map((l) => JSON.stringify(l)).join("\n") + "\n");
    fs.renameSync(tmp, this.indexPath);
  }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function dirSize(p: string): number {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const e of fs.readdirSync(p)) n += dirSize(path.join(p, e));
  return n;
}
