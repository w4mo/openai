/**
 * 4.R2: dry-run archive index: torn last line (reported, never swallowing the next record),
 * unusable index as its own NO-GO condition (Turkish), integer-micro cap comparison.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DryRunArchive, type ArchiveEntry, type IndexLine } from "../src/dryrun/archive.js";
import { renderDryRunSummary, summarizeDryRun, type SummaryInput } from "../src/dryrun/summary.js";
import type { RunRecord } from "../src/store/types.js";
import { ZERO_USAGE } from "../src/store/types.js";

const NOW = new Date("2026-12-22T10:00:00Z");
const FROM = new Date(NOW.getTime() - 7 * 86_400_000);
const POST = "content/posts/en/gpt-9-launch.mdx";
const CAPS: SummaryInput["caps"] = { dailyUsd: 15, monthlyUsd: 250, perRunUsd: { scout: 0.5, writer: 3, verifier: 1, auditor: 8 } };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2-arch-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const entry = (i: number): ArchiveEntry => ({ status: "dry_run", action: "new", topicId: i, title: `t${i}`, reason: null, startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), paths: [POST], languages: ["en"], runs: [], rounds: [] });
const summarize = (lines: IndexLine[]) => summarizeDryRun({ lines, runs: [], checks: [], sources: [], caps: CAPS, from: FROM, to: new Date(NOW.getTime() + 1), timeZone: "UTC" });

describe("index.jsonl", () => {
  it("a torn last line is reported as torn, the next record is intact, and later reads still report the torn line", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, '{"id":"x","status":"dry_r');
    const torn = a.readIndex();
    expect(torn.map((l) => l.topicId)).toEqual([1]);
    expect(torn.problems).toEqual([{ line: 2, kind: "torn" }]);
    a.record(entry(2), [], [], "2026-12-22");
    const after = a.readIndex();
    expect(after.map((l) => l.topicId)).toEqual([1, 2]);
    // The fragment is now a complete (garbage) line in the middle: reported as unparsable, not swallowed into record 2.
    expect(after.problems).toEqual([{ line: 2, kind: "unparsable" }]);
    expect(fs.readFileSync(a.indexPath, "utf8").endsWith("\n")).toBe(true);
  });

  it("every record is one newline-terminated line", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    for (let i = 1; i <= 3; i++) a.record(entry(i), [], [], "2026-12-22");
    const raw = fs.readFileSync(a.indexPath, "utf8");
    expect(raw.split("\n")).toHaveLength(4);
    expect(raw.split("\n").slice(0, 3).every((l) => JSON.parse(l).topicId)).toBe(true);
  });

  it("null, numbers, arrays, strings and objects without the record shape are problems, not records", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, 'null\n42\n[]\n"s"\n{"status":5}\n{"status":"dry_run","finishedAt":"2026-12-22T00:00:00Z","paths":"x"}\n');
    const r = a.readIndex();
    expect(r).toHaveLength(1);
    expect(r.problems.map((p) => p.kind)).toEqual(Array(6).fill("not_a_record"));
    expect(r.corrupt).toBeNull();
    expect(() => summarize(r)).not.toThrow();
  });
});

describe("a corrupt index is its own NO-GO condition", () => {
  it("content but no usable record: NO-GO with a Turkish message", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    fs.writeFileSync(a.indexPath, "null\n{garbage\n");
    const s = summarize(a.readIndex());
    expect(s.go).toBe(false);
    const item = s.checklist.find((c) => c.name.includes("indeks"))!;
    expect(item.pass).toBe(false);
    expect(item.evidence).toMatch(/Arşiv indeksi \(index\.jsonl\) bozuk/);
    expect(renderDryRunSummary(s)).toContain("NO-GO");
  });

  it("an unreadable index (a directory in its place) is corrupt, not a crash", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    fs.mkdirSync(a.indexPath);
    const r = a.readIndex();
    expect(r.corrupt).toMatch(/okunamadı/);
    expect(summarize(r).go).toBe(false);
  });

  it("a missing or empty index is not corrupt (it is just an empty week); skipped lines are noted in Turkish without changing the verdict", () => {
    const a = new DryRunArchive(dir, 50e6, () => NOW);
    expect(a.readIndex().corrupt).toBeNull();
    fs.writeFileSync(a.indexPath, "\n\n");
    expect(a.readIndex().corrupt).toBeNull();
    a.record(entry(1), [], [], "2026-12-22");
    fs.appendFileSync(a.indexPath, "null\n");
    const s = summarize(a.readIndex());
    expect(s.indexNotes).toEqual(["indekste okunamayan satır atlandı: satır 4 (kayıt değil)"]);
    expect(s.checklist.some((c) => c.name.includes("indeks"))).toBe(false);
    expect(renderDryRunSummary(s)).toContain("Arşiv indeksi uyarıları:");
  });
});

describe("cap comparison in integer micro-dollars", () => {
  const run = (usd: number, at: string): RunRecord =>
    ({ id: `r-${at}-${usd}`, role: "scout", model: "m", status: "succeeded", dryRun: true, startedAt: new Date(at), finishedAt: new Date(at), reservedMicros: 0, costMicros: Math.round(usd * 1e6), usage: ZERO_USAGE, inputSummary: "", outcome: null, error: null, refusalReason: null }) as unknown as RunRecord;

  it("$4.15 a day x 30 = $124.50 passes a cap of exactly $124.50 (the float product is 124.50000000000001)", () => {
    expect(4.15 * 30).not.toBe(124.5);
    const runs = [run(0.4, "2026-12-20T09:00:00Z"), run(0.4, "2026-12-20T10:00:00Z"), run(3.35, "2026-12-20T11:00:00Z"), run(4.15, "2026-12-21T09:00:00Z")];
    const at = (monthlyUsd: number) => summarizeDryRun({ lines: [], runs, checks: [], sources: [], caps: { ...CAPS, monthlyUsd, perRunUsd: { ...CAPS.perRunUsd, scout: 5 } }, from: FROM, to: NOW, timeZone: "UTC" }).checklist.find((c) => c.name === "costs within caps")!;
    expect(at(124.5).pass).toBe(true);
    expect(at(124.49).pass).toBe(false);
  });

  it("a day exactly at the daily cap and a run exactly at its cap pass, one micro-dollar more fails", () => {
    const at = (usd: number, dailyUsd: number) => summarizeDryRun({ lines: [], runs: [run(usd, "2026-12-21T09:00:00Z")], checks: [], sources: [], caps: { ...CAPS, dailyUsd, monthlyUsd: 1e6, perRunUsd: { ...CAPS.perRunUsd, scout: 0.3 } }, from: FROM, to: NOW, timeZone: "UTC" }).checklist.find((c) => c.name === "costs within caps")!.pass;
    expect(at(0.3, 0.3)).toBe(true);
    expect(at(0.300001, 5)).toBe(false);
    expect(at(0.1 + 0.2, 0.3)).toBe(true);
  });
});
