/**
 * P4 area 8b: `dry-run-summary --days N` and the archive behind it. The go/no-go checklist
 * from each side of every item, empty and partial weeks, corrupt index lines, window edges,
 * the CLI's exit codes (real subprocess, in-memory store), the archive's size cap and pruning,
 * and the "archive outside the clone" rule.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config/env.js";
import { DryRunArchive, type ArchiveEntry, type IndexLine } from "../../src/dryrun/archive.js";
import { renderDryRunSummary, summarizeDryRun, type SummaryInput } from "../../src/dryrun/summary.js";
import type { RunRecord, SourceCheckRecord, SourceRecord } from "../../src/store/types.js";
import { ZERO_USAGE } from "../../src/store/types.js";

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOW = new Date("2026-12-22T10:00:00Z");
const FROM = new Date(NOW.getTime() - 7 * 86_400_000);
const CAPS: SummaryInput["caps"] = { dailyUsd: 15, monthlyUsd: 250, perRunUsd: { scout: 0.5, writer: 3, verifier: 1, auditor: 8 } };
const POST = "content/posts/en/gpt-9-launch.mdx";
const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";

let n = 0;
function line(over: Partial<IndexLine> = {}): IndexLine {
  n += 1;
  return {
    id: `2026-12-21/100000-${n}-topic-${n}`,
    day: "2026-12-21",
    dir: `2026-12-21/100000-${n}-topic-${n}`,
    status: "dry_run",
    action: "new",
    topicId: n,
    title: `t${n}`,
    reason: null,
    startedAt: "2026-12-21T10:00:00.000Z",
    finishedAt: "2026-12-21T10:05:00.000Z",
    paths: [POST, POST_TR],
    languages: ["en", "tr"],
    runs: [],
    bookedUsd: 0.7,
    reportedUsd: 0.6,
    brokenDraftCheck: { verdict: "rejected", expected: "rejected", mutation: `${POST}: "$2" -> "$3"`, reasons: [] },
    claimChecks: { supported: 3 },
    quoteIssues: 0,
    ...over,
  };
}

function run(role: RunRecord["role"], usd: number, at: Date): RunRecord {
  return {
    id: `r-${role}-${at.toISOString()}-${usd}`,
    role,
    model: "m",
    status: "succeeded",
    dryRun: true,
    startedAt: at,
    finishedAt: at,
    reservedMicros: 0,
    costMicros: Math.round(usd * 1e6),
    usage: ZERO_USAGE,
    inputSummary: "",
    outcome: null,
    error: null,
    refusalReason: null,
  } as unknown as RunRecord;
}

const summarize = (over: Partial<SummaryInput> = {}) =>
  summarizeDryRun({ lines: [line()], runs: [], checks: [], sources: [], caps: CAPS, from: FROM, to: NOW, timeZone: "UTC", ...over });
const item = (s: ReturnType<typeof summarize>, prefix: string) => s.checklist.find((c) => c.name.startsWith(prefix))!;

describe("go / no-go checklist, each item from both sides", () => {
  it("baseline: one complete, supported, bilingual draft with a rejected broken copy and no cost is GO", () => {
    const s = summarize();
    expect(s.checklist.map((c) => c.pass)).toEqual([true, true, true, true, true]);
    expect(s.go).toBe(true);
    expect(renderDryRunSummary(s)).toMatch(/^GO: every item passed/m);
  });

  it("empty archive: NO-GO, and the rendering says so without crashing", () => {
    const s = summarize({ lines: [] });
    expect(s.go).toBe(false);
    expect(s.checklist.filter((c) => !c.pass).map((c) => c.name)).toEqual([
      "at least one draft would have been published",
      "every number traceable to a source",
      "the verifier rejects a deliberately broken draft",
      "both languages complete",
    ]);
    const text = renderDryRunSummary(s);
    expect(text).toContain("Would have been published (0):\n  none");
    expect(text).toMatch(/^NO-GO/m);
  });

  it("only abandoned / rejected runs in the week: NO-GO on the precondition, the reasons are listed", () => {
    const s = summarize({ lines: [line({ status: "rejected", reason: "rejected twice: figure not on page" }), line({ status: "abandoned", reason: "thin topic" }), line({ status: "no_topic" })] });
    expect(item(s, "at least one").pass).toBe(false);
    expect(s.notPublished.map((l) => l.status)).toEqual(["rejected", "abandoned"]);
    expect(renderDryRunSummary(s)).toContain("rejected: rejected twice: figure not on page");
  });

  it("traceability: an open quotation finding, a contradicted / unverifiable / not_primary check, or no claim checks at all each fail it", () => {
    for (const bad of [{ quoteIssues: 1 }, { claimChecks: { supported: 3, contradicted: 1 } }, { claimChecks: { supported: 2, unverifiable: 1 } }, { claimChecks: { not_primary: 1 } }, { claimChecks: {} }, { claimChecks: undefined }]) {
      const s = summarize({ lines: [line(), line(bad as Partial<IndexLine>)] });
      expect(item(s, "every number").pass, JSON.stringify(bad)).toBe(false);
      expect(s.go).toBe(false);
    }
    // Unknown statuses (e.g. "partially_supported") are not counted against the draft.
    expect(item(summarize({ lines: [line({ claimChecks: { supported: 1, partially_supported: 2 } })] }), "every number").pass).toBe(true);
  });

  it("broken-draft check: none ran, one approved, one crashed, or one rejected and one approved: NO-GO; every check rejected: pass", () => {
    expect(item(summarize({ lines: [line({ brokenDraftCheck: null })] }), "the verifier rejects").pass).toBe(false);
    expect(item(summarize({ lines: [line({ brokenDraftCheck: { verdict: "approved", expected: "rejected", mutation: "m", reasons: [] } })] }), "the verifier rejects").pass).toBe(false);
    expect(item(summarize({ lines: [line({ brokenDraftCheck: { verdict: "run failed", expected: "rejected", mutation: "m", reasons: [] } })] }), "the verifier rejects").pass).toBe(false);
    const mixed = summarize({ lines: [line(), line({ brokenDraftCheck: { verdict: "approved", expected: "rejected", mutation: "m2", reasons: [] } })] });
    expect(item(mixed, "the verifier rejects").pass).toBe(false);
    expect(item(mixed, "the verifier rejects").evidence).toContain("m2: approved");
    // A check that ran on a run that did not end in dry_run still counts (it is the verifier's behaviour that matters).
    const onRequeued = summarize({ lines: [line({ brokenDraftCheck: null }), line({ status: "requeued", brokenDraftCheck: { verdict: "approved", expected: "rejected", mutation: "m3", reasons: [] } })] });
    expect(item(onRequeued, "the verifier rejects").pass).toBe(false);
  });

  it("both languages: an EN-only or TR-only post, or a hub change in one language, fails; entity-only drafts are not judged", () => {
    expect(item(summarize({ lines: [line({ paths: [POST], languages: ["en"] })] }), "both languages").pass).toBe(false);
    expect(item(summarize({ lines: [line({ paths: [POST_TR], languages: ["tr"] })] }), "both languages").pass).toBe(false);
    expect(item(summarize({ lines: [line({ paths: ["content/hubs/en/openai.mdx"], languages: ["en"], action: "hub_refresh" })] }), "both languages").pass).toBe(false);
    const withEntity = summarize({ lines: [line(), line({ paths: ["content/entities/models/gpt-9.json"], languages: [], action: "entity_only" })] });
    expect(item(withEntity, "both languages").pass).toBe(true);
  });

  it("a week of only entity-only updates is NO-GO ('no approved post or hub change'): documents that real publishing needs at least one post", () => {
    const s = summarize({ lines: [line({ paths: ["content/entities/models/gpt-9.json"], languages: [], action: "entity_only" })] });
    expect(item(s, "both languages")).toMatchObject({ pass: false, evidence: "no approved post or hub change" });
  });

  it("costs: one day above the daily cap, one run above its per-run cap, or a projected month above the cap each fail; exactly at the caps passes", () => {
    const day = (d: number, h = 12) => new Date(Date.UTC(2026, 11, d, h));
    // Monthly cap high enough that only the daily / per-run items can fail here.
    const over = (runs: RunRecord[], monthlyUsd = 1000) => item(summarize({ runs, caps: { ...CAPS, monthlyUsd } }), "costs within caps").pass;
    expect(over([run("writer", 3, day(20)), run("writer", 3, day(20, 13)), run("writer", 3, day(20, 14)), run("writer", 3, day(20, 15)), run("writer", 3, day(20, 16))])).toBe(true); // 15.00 == daily cap
    expect(over([run("writer", 3, day(20)), run("writer", 3, day(20, 13)), run("writer", 3, day(20, 14)), run("writer", 3, day(20, 15)), run("writer", 3, day(20, 16)), run("scout", 0.01, day(20, 17))])).toBe(false);
    expect(over([run("writer", 3.01, day(20))])).toBe(false); // per-run cap 3
    expect(over([run("writer", 3, day(20))])).toBe(true);
    // A run outside the window is ignored, even if huge.
    expect(over([run("writer", 99, new Date(FROM.getTime() - 1))])).toBe(true);
    // Projected month: 2 days at $4.50 average x 30 = 135; at a 135 cap it passes, at 134.99 it fails.
    // (Sums are plain floats: with cents such as 4.15 x 30 = 124.50000000000001 the exact-cap case fails.)
    const two = [run("writer", 3, day(20)), run("verifier", 1, day(20, 13)), run("writer", 3, day(21)), run("verifier", 1, day(21, 13)), run("scout", 0.5, day(21, 14)), run("scout", 0.5, day(21, 15))];
    expect(over(two, 135)).toBe(true);
    expect(over(two, 134.99)).toBe(false);
  });

  it("partial week: the projected month is the average ACTIVE day x 30 (days without runs do not lower it)", () => {
    // One active day at $9 in a 7-day window: projection 9 x 30 = 270 > 250, NO-GO,
    // although the calendar-day average (9 / 7 x 30 = 38.6) is far below the cap.
    const s = summarize({ runs: [run("writer", 3, new Date("2026-12-21T09:00:00Z")), run("writer", 3, new Date("2026-12-21T10:00:00Z")), run("writer", 3, new Date("2026-12-21T11:00:00Z"))] });
    expect(item(s, "costs within caps").pass).toBe(false);
    expect(item(s, "costs within caps").evidence).toContain("projected month $270.00");
    expect(s.window.days).toHaveLength(7);
  });

  it("window edges: a line finished exactly at `from` counts, one finished exactly at `to` does not", () => {
    const s = summarize({ lines: [line({ finishedAt: FROM.toISOString(), topicId: 101 }), line({ finishedAt: NOW.toISOString(), topicId: 102 })] });
    expect(s.wouldPublish.map((l) => l.topicId)).toEqual([101]);
  });

  it("pruned lines still count (the archive keeps their index lines); a line without reportedUsd averages only the known ones", () => {
    const s = summarize({ lines: [line({ pruned: true, bookedUsd: 1 }), line({ bookedUsd: 2, reportedUsd: null })] });
    expect(s.costPerArticle).toMatchObject({ count: 2, averageBookedUsd: 1.5, averageReportedUsd: 0.6 });
    expect(renderDryRunSummary(s)).toContain("(pruned)");
  });

  it("source failures in the window are grouped per source, most failures first, with the latest error", () => {
    const src = (id: number, name: string) => ({ id, name } as unknown as SourceRecord);
    const chk = (sourceId: number, at: string, error: string) => ({ sourceId, ok: false, checkedAt: new Date(at), error } as unknown as SourceCheckRecord);
    const s = summarize({
      sources: [src(1, "openai: pricing"), src(2, "moonshot: blog")],
      checks: [chk(1, "2026-12-20T00:00:00Z", "HTTP 403"), chk(1, "2026-12-21T00:00:00Z", "HTTP 503"), chk(2, "2026-12-21T00:00:00Z", "timeout"), chk(3, "2026-12-21T00:00:00Z", "gone"), chk(1, "2026-12-01T00:00:00Z", "old")],
    });
    expect(s.sourceFailures.map((f) => [f.source, f.failures, f.lastError])).toEqual([
      ["openai: pricing", 2, "HTTP 503"],
      ["moonshot: blog", 1, "timeout"],
      ["source #3", 1, "gone"],
    ]);
  });
});

describe("corrupt index", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "p4-index-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const entry = (i: number): ArchiveEntry => ({ status: "dry_run", action: "new", topicId: i, title: `t${i}`, reason: null, startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), paths: [POST], languages: ["en"], runs: [], rounds: [] });

  it("unparsable lines are skipped, the rest is read in order", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, "{not json\n\n   \n");
    a.record(entry(2), [], [], "2026-12-22");
    expect(a.readIndex().map((l) => l.topicId)).toEqual([1, 2]);
  });

  it("P4-62 (medium): a line cut off by a crash mid-append swallows the NEXT run's line (no newline repair before appending)", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, '{"id":"2026-12-22/x","status":"dry_r'); // the process died here
    a.record(entry(2), [], [], "2026-12-22");
    // The run recorded after the crash must still be in the index (it may be a failed broken-draft check).
    expect(a.readIndex().map((l) => l.topicId)).toContain(2);
  });

  it("P4-63 (low): a line that is valid JSON but not an object (null, a number, an array) makes the summary throw instead of skipping it", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, "null\n42\n[]\n");
    expect(() => summarizeDryRun({ lines: a.readIndex(), runs: [], checks: [], sources: [], caps: CAPS, from: FROM, to: new Date(NOW.getTime() + 1), timeZone: "UTC" })).not.toThrow();
  });

  it("pruning rewrites the index from the parsed lines: unparsable lines are dropped then (documented; they were unreadable anyway)", () => {
    const a = new DryRunArchive(dir, 2_000, () => NOW);
    a.record(entry(1), [{ path: POST, before: null, after: "x".repeat(100) }], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, "{garbage\n");
    a.record(entry(2), [{ path: POST, before: null, after: "y".repeat(3_000) }], [], "2026-12-22");
    const raw = fs.readFileSync(a.indexPath, "utf8");
    expect(raw).not.toContain("{garbage");
    expect(a.readIndex().map((l) => [l.topicId, Boolean(l.pruned)])).toEqual([
      [1, true],
      [2, true],
    ]);
  });
});

describe("archive size cap", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "p4-cap-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const entry = (i: number): ArchiveEntry => ({ status: "dry_run", action: "new", topicId: i, title: `t${i}`, reason: null, startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), paths: [POST], languages: ["en"], runs: [], rounds: [] });
  const size = (p: string): number => (fs.lstatSync(p).isDirectory() ? fs.readdirSync(p).reduce((a, e) => a + size(path.join(p, e)), 0) : fs.lstatSync(p).size);

  it("a single run larger than the whole cap is pruned right after it is written; its line stays, marked pruned", () => {
    const a = new DryRunArchive(dir, 5_000, () => NOW);
    const l = a.record(entry(1), [{ path: POST, before: "b".repeat(4_000), after: "a".repeat(4_000) }], [], "2026-12-22", [{ url: "https://x.example/", text: "p".repeat(4_000) }]);
    expect(fs.existsSync(path.join(dir, l.dir))).toBe(false);
    expect(a.readIndex()[0]).toMatchObject({ topicId: 1, pruned: true });
  });

  it("the total stays under the cap after many runs (index included), oldest pruned first", () => {
    const cap = 30_000;
    const a = new DryRunArchive(dir, cap, () => NOW);
    for (let i = 1; i <= 12; i++) a.record(entry(i), [{ path: POST, before: null, after: String(i).repeat(6_000) }], [], "2026-12-22");
    expect(size(dir)).toBeLessThanOrEqual(cap);
    const idx = a.readIndex();
    expect(idx).toHaveLength(12);
    const firstKept = idx.findIndex((l) => !l.pruned);
    expect(idx.slice(firstKept).every((l) => !l.pruned)).toBe(true);
    expect(firstKept).toBeGreaterThan(0);
  });

  it("copied report files count toward the cap but are never pruned: when reports alone exceed it, every run directory goes (documented)", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "p4-repo-"));
    try {
      const a = new DryRunArchive(dir, 10_000, () => NOW);
      a.record(entry(1), [{ path: POST, before: null, after: "x".repeat(1_000) }], [], "2026-12-22");
      fs.mkdirSync(path.join(repo, "reports/daily"), { recursive: true });
      fs.writeFileSync(path.join(repo, "reports/daily/2026-12-22.md"), "r".repeat(12_000));
      a.copyReports(repo, ["reports/daily/2026-12-22.md", "../etc/passwd", "content/posts/en/x.mdx"]);
      expect(fs.existsSync(path.join(dir, "reports/daily/2026-12-22.md"))).toBe(true);
      expect(fs.existsSync(path.join(dir, "content"))).toBe(false);
      expect(a.readIndex()[0]!.pruned).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("the 500 MB default is 500 MiB in bytes, and the env bounds are enforced", () => {
    const base = { AGENT_MODE: "development", ANTHROPIC_API_KEY: "sk-ant-api03-p4test", AGENT_REPO_DIR: "/srv/clone" };
    expect(loadConfig({ ...base, AGENT_DRY_RUN_ARCHIVE_DIR: "/data/a" }).dryRunArchive.maxBytes).toBe(500 * 1024 * 1024);
    expect(() => loadConfig({ ...base, AGENT_DRY_RUN_ARCHIVE_MAX_MB: "5" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, AGENT_DRY_RUN_ARCHIVE_MAX_MB: "abc" })).toThrow(ConfigError);
  });
});

describe("the archive lives outside the clone", () => {
  const base = { AGENT_MODE: "development", ANTHROPIC_API_KEY: "sk-ant-api03-p4test" };

  it("refused inside the clone, equal to it, or via '..' segments; a sibling with the same prefix is accepted", () => {
    const at = (repo: string, archive: string) => () => loadConfig({ ...base, AGENT_REPO_DIR: repo, AGENT_DRY_RUN_ARCHIVE_DIR: archive });
    expect(at("/srv/clone", "/srv/clone")).toThrow(/outside AGENT_REPO_DIR/);
    expect(at("/srv/clone", "/srv/clone/archive")).toThrow(/outside AGENT_REPO_DIR/);
    expect(at("/srv/clone/", "/srv/x/../clone/a")).toThrow(/outside AGENT_REPO_DIR/);
    expect(at("/srv/clone", "/srv/clone-archive")().dryRunArchive.dir).toBe("/srv/clone-archive");
  });

  it("P4-64 (low): a symlink that points into the clone passes the check (paths are compared without resolving links)", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p4-link-")));
    try {
      const clone = path.join(root, "clone");
      fs.mkdirSync(path.join(clone, "archive"), { recursive: true });
      fs.symlinkSync(path.join(clone, "archive"), path.join(root, "archive-link"));
      expect(() => loadConfig({ ...base, AGENT_REPO_DIR: clone, AGENT_DRY_RUN_ARCHIVE_DIR: path.join(root, "archive-link") })).toThrow(/outside AGENT_REPO_DIR/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("dry-run-summary CLI (subprocess, in-memory store)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "p4-cli-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cli = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(path.join(AGENT_DIR, "node_modules/.bin/tsx"), ["src/cli.ts", "dry-run-summary", ...args], {
      cwd: AGENT_DIR,
      env: { PATH: process.env.PATH!, HOME: process.env.HOME!, AGENT_MODE: "development", ANTHROPIC_API_KEY: "sk-ant-api03-p4test", AGENT_REPO_DIR: path.join(dir, "clone"), ...env },
      encoding: "utf8",
      timeout: 60_000,
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const writeIndex = (lines: Array<IndexLine | string>) => {
    fs.mkdirSync(path.join(dir, "archive"), { recursive: true });
    fs.writeFileSync(path.join(dir, "archive", "index.jsonl"), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  };
  // Lines finished an hour ago (the CLI's window ends at the real "now").
  const recent = (over: Partial<IndexLine> = {}) => line({ finishedAt: new Date(Date.now() - 3_600_000).toISOString(), ...over });
  const ARCHIVE = () => ({ AGENT_DRY_RUN_ARCHIVE_DIR: path.join(dir, "archive") });

  it("exit 2 without an archive directory, and for --days outside 1..90 or not a whole number", () => {
    expect(cli(["--days", "7"]).code).toBe(2);
    for (const d of ["0", "91", "1.5", "seven"]) expect(cli(["--days", d], ARCHIVE()).code, d).toBe(2);
  });

  it("exit 0 for GO, 1 for NO-GO (empty archive, a broken-draft approval), --json carries the same verdict", () => {
    writeIndex([recent()]);
    const go = cli(["--days", "7"], ARCHIVE());
    expect(go.code).toBe(0);
    expect(go.out).toMatch(/^GO: every item passed/m);
    const json = cli(["--days", "7", "--json"], ARCHIVE());
    expect(JSON.parse(json.out)).toMatchObject({ go: true });

    fs.rmSync(path.join(dir, "archive"), { recursive: true, force: true });
    const empty = cli(["--days", "7"], ARCHIVE());
    expect(empty.code).toBe(1);
    expect(empty.out).toMatch(/^NO-GO/m);

    writeIndex([recent(), recent({ brokenDraftCheck: { verdict: "approved", expected: "rejected", mutation: "m", reasons: [] } })]);
    expect(cli(["--days", "7"], ARCHIVE()).code).toBe(1);
    // --days 1 keeps only the last day: a line from 3 days ago no longer counts.
    writeIndex([recent(), line({ finishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), brokenDraftCheck: { verdict: "approved", expected: "rejected", mutation: "m", reasons: [] } })]);
    expect(cli(["--days", "1"], ARCHIVE()).code).toBe(0);
    expect(cli(["--days", "7"], ARCHIVE()).code).toBe(1);
  });

  it("a corrupt (unparsable) line does not change the verdict", () => {
    writeIndex([recent(), "{oops", ""]);
    expect(cli(["--days", "7"], ARCHIVE()).code).toBe(0);
  });

  it("P4-63b (low): a 'null' line in the index crashes the command (exit 1 with a TypeError, indistinguishable from NO-GO by exit code)", () => {
    writeIndex([recent(), "null"]);
    const r = cli(["--days", "7"], ARCHIVE());
    expect(r.code).toBe(0);
  });
});
