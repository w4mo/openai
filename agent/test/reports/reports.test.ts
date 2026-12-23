import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateDailyReport, generateMonthlyReport, writeDailyReport, writeMonthlyReport, type ReportDeps } from "../../src/reports/index.js";
import { reportJobs } from "../../src/reports/jobs.js";
import { dayStart, monthStart } from "../../src/reports/time.js";
import { dailyReportRelPath, writeReportFile } from "../../src/reports/write.js";
import { Scheduler } from "../../src/scheduler.js";
import { registerSecret } from "../../src/util/redact.js";
import { MemoryStore } from "../../src/store/memory.js";
import { busyDay, DAY, haltedDay } from "./scenarios.js";
import { at, config, event, expectGolden, FULL_EXTRAS, NOW, seedRun, TZ } from "./seed.js";

// Full reports go to a private directory outside the clone (security audit C2): <repo>-reports here.
const deps = (store: MemoryStore, extras = FULL_EXTRAS(), repoDir = "/nonexistent", tz = TZ): ReportDeps => ({ store, extras, config: { ...config(repoDir, tz), reportsDir: `${repoDir}-reports` }, clock: () => NOW });

describe("golden reports", () => {
  it("busy day", async () => {
    const { store, extras } = await busyDay();
    const { markdown } = await generateDailyReport(deps(store, extras), DAY);
    expectGolden("busy-day.md", markdown);
  });

  it("empty day says so in every section and nothing needs attention", async () => {
    const { markdown } = await generateDailyReport(deps(new MemoryStore()), DAY);
    expectGolden("empty-day.md", markdown);
    expect(markdown).toContain("Şu an sizden bir işlem gerektiren bir durum yok.");
    expect(markdown).toContain("Bu gün hiç çalıştırma kaydı yok.");
  });

  it("halted day", async () => {
    const { store, extras } = await haltedDay();
    const { markdown } = await generateDailyReport(deps(store, extras), DAY);
    expectGolden("halted-day.md", markdown);
    expect(markdown).toContain("**Sistem durduruldu.**");
  });

  it("monthly report", async () => {
    const { store, extras } = await busyDay();
    await store.setHalted(true, "x", at("2026-12-03", "10:00:00"));
    await event(store, "system_halted", "critical", "x", at("2026-12-03", "10:00:00"));
    await event(store, "system_resumed", "info", "resumed", at("2026-12-04", "09:00:00"));
    await store.setHalted(false, null, at("2026-12-04", "09:00:00"));
    const { markdown } = await generateMonthlyReport(deps(store, { ...extras, posts: async () => [
      { slug: "a", language: "en", type: "analysis", status: "published", at: at("2026-12-02", "10:00:00") },
      { slug: "b", language: "tr", type: "analysis", status: "published", at: at("2026-12-02", "10:00:00") },
      { slug: "c", language: "en", type: "analysis", status: "published", at: at("2026-12-09", "10:00:00") },
      { slug: "d", language: "en", type: "analysis", status: "drafted", at: at("2026-12-10", "10:00:00") },
      { slug: "other-month", language: "en", type: "analysis", status: "published", at: at("2026-11-30", "10:00:00") },
    ] }), "2026-12");
    expectGolden("monthly.md", markdown);
    expect(markdown).toContain("2026-12-03, 2026-12-04");
  });
});

describe("content of the busy day", () => {
  it("lists every security event with a zero-count line absent only when there are events, and the right attention items", async () => {
    const { store, extras } = await busyDay();
    const { report, markdown } = await generateDailyReport(deps(store, extras), DAY);
    expect(report.attention.map((a) => a.code).sort()).toEqual(["monthly_cap", "repeated_rejection", "source_broken"]);
    expect(report.security.counts).toEqual({ permission_denied: 2, tree_violation: 1, budget_stop: 2, halt: 0, code_pause: 0, revert: 1 });
    expect(markdown).not.toContain("abcdefghijklmnop12345");
    expect(markdown).toContain("Bearer ***");
    expect(markdown).toContain("gece yarısını aştı");
    expect(report.spend.day.spentMicros).toBe(report.runs.reduce((s, r) => s + r.costMicros, 0));
    // a run that started the previous day is not in this day, even if it ended inside it
    expect(report.runs.every((r) => r.startedAt >= report.windowStart && r.startedAt < report.windowEnd)).toBe(true);
  });

  it("a day with only refused runs", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "writer", start: at(DAY, "09:00:00"), status: "refused" });
    await seedRun(store, { role: "scout", start: at(DAY, "10:00:00"), status: "refused" });
    const { report, markdown } = await generateDailyReport(deps(store), DAY);
    expect(report.runs).toHaveLength(2);
    expect(report.spend.day.spentMicros).toBe(0);
    expect(markdown).toContain("Bu günün tüm çalıştırmaları reddedildi");
  });

  it("every data category comes from the store: no section says the data is not recorded", async () => {
    const { markdown } = await generateDailyReport({ ...deps(new MemoryStore()), extras: {} }, DAY);
    expect(markdown).not.toContain("Bu veri henüz kaydedilmiyor");
    const { store } = await busyDay();
    const busy = await generateDailyReport({ ...deps(store), extras: {} }, DAY);
    expect(busy.markdown).not.toContain("Bu veri henüz kaydedilmiyor");
    expect(busy.report.content.queueLength).toEqual({ available: true, value: 4 });
    expect(busy.report.sources.scans).toEqual({ available: true, value: 18 });
    expect(busy.report.sources.newItems).toEqual({ available: true, value: 11 });
    const monthly = await generateMonthlyReport({ ...deps(store), extras: {} }, "2026-12");
    expect(monthly.markdown).not.toContain("Bu veri henüz kaydedilmiyor");
  });

  it("refused runs show the reason from the run row", async () => {
    const { store } = await haltedDay();
    const { report } = await generateDailyReport(deps(store), DAY);
    expect(report.security.refusedWhileHalted).toBe(2);
    expect(report.runs.filter((r) => r.status === "refused").map((r) => r.summary)).toEqual([
      "sistem durdurulmuş olduğu için reddedildi",
      "sistem durdurulmuş olduğu için reddedildi",
    ]);
  });

  it("states zero counts explicitly when there were no security events", async () => {
    const { markdown } = await generateDailyReport(deps(new MemoryStore()), DAY);
    expect(markdown).toContain("- Yetki reddi (reddedilen araç çağrısı): 0");
    expect(markdown).toContain("- Geri alma (revert): 0");
  });
});

describe("determinism", () => {
  it("same data gives byte-identical output, also from an independently built store", async () => {
    const a = await busyDay();
    const b = await busyDay();
    const r1 = await generateDailyReport(deps(a.store, a.extras), DAY);
    const r2 = await generateDailyReport(deps(a.store, a.extras), DAY);
    const r3 = await generateDailyReport(deps(b.store, b.extras), DAY);
    expect(r2.markdown).toBe(r1.markdown);
    expect(r3.markdown).toBe(r1.markdown);
    expect(JSON.stringify(r3.report)).toBe(JSON.stringify(r1.report));
    const m1 = await generateMonthlyReport(deps(a.store, a.extras), "2026-12");
    const m2 = await generateMonthlyReport(deps(b.store, b.extras), "2026-12");
    expect(m2.markdown).toBe(m1.markdown);
  });

  it("does not depend on the generation time", async () => {
    const { store, extras } = await busyDay();
    const later = { ...deps(store, extras), clock: () => new Date("2027-03-01T00:00:00Z") };
    expect((await generateDailyReport(later, DAY)).markdown).toBe((await generateDailyReport(deps(store, extras), DAY)).markdown);
  });
});

describe("time zones", () => {
  it("day boundaries follow the zone, including 23 and 25 hour DST days", () => {
    expect(dayStart("2026-12-22", "Europe/Istanbul").toISOString()).toBe("2026-12-21T21:00:00.000Z");
    expect(dayStart("2026-12-22", "UTC").toISOString()).toBe("2026-12-22T00:00:00.000Z");
    expect(dayStart("2026-12-22", "America/Los_Angeles").toISOString()).toBe("2026-12-22T08:00:00.000Z");
    expect(dayStart("2026-12-22", "Pacific/Kiritimati").toISOString()).toBe("2026-12-21T10:00:00.000Z");
    const hours = (d: string, n: string, tz: string) => (dayStart(n, tz).getTime() - dayStart(d, tz).getTime()) / 3_600_000;
    expect(hours("2026-03-29", "2026-03-30", "Europe/Berlin")).toBe(23);
    expect(hours("2026-10-25", "2026-10-26", "Europe/Berlin")).toBe(25);
    expect(hours("2026-03-28", "2026-03-29", "Europe/Berlin")).toBe(24);
    expect(monthStart("2026-03", "Europe/Berlin").toISOString()).toBe("2026-02-28T23:00:00.000Z");
    // Zone whose midnight is skipped on the DST day (Havana springs forward at 00:00).
    const d = dayStart("2026-03-08", "America/Havana");
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Havana", dateStyle: "short" }).format(d)).toBe("2026-03-08");
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Havana", dateStyle: "short" }).format(new Date(d.getTime() - 1))).toBe("2026-03-07");
  });

  it("attributes runs by start time at the local midnight edges", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "scout", start: new Date("2026-12-21T20:59:59Z"), status: "succeeded", id: "before" }); // 23:59:59 on the 21st
    await seedRun(store, { role: "scout", start: new Date("2026-12-21T21:00:00Z"), status: "succeeded", id: "first" }); // 00:00:00 on the 22nd
    await seedRun(store, { role: "scout", start: new Date("2026-12-22T20:59:59Z"), status: "succeeded", id: "last" }); // 23:59:59
    await seedRun(store, { role: "scout", start: new Date("2026-12-22T21:00:00Z"), status: "succeeded", id: "after" });
    const { report } = await generateDailyReport(deps(store), DAY);
    expect(report.runs.map((r) => r.id)).toEqual(["first", "last"]);
  });

  it("DST day: 25 hours, local times carry the UTC offset, runs in the repeated hour stay distinct", async () => {
    const tz = "Europe/Berlin";
    const store = new MemoryStore();
    await seedRun(store, { role: "scout", start: new Date("2026-10-24T22:00:00Z"), status: "succeeded", id: "a", timeZone: tz });
    await seedRun(store, { role: "scout", start: new Date("2026-10-25T00:30:00Z"), status: "succeeded", id: "b", timeZone: tz }); // 02:30 CEST
    await seedRun(store, { role: "scout", start: new Date("2026-10-25T01:30:00Z"), status: "succeeded", id: "c", timeZone: tz }); // 02:30 CET
    await seedRun(store, { role: "scout", start: new Date("2026-10-25T23:00:00Z"), status: "succeeded", id: "d", timeZone: tz }); // next day
    const { report, markdown } = await generateDailyReport(deps(store, FULL_EXTRAS(), "/x", tz), "2026-10-25");
    expect(report.dayLengthHours).toBe(25);
    expect(report.runs.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(markdown).toContain("02:30:00 UTC+02:00");
    expect(markdown).toContain("02:30:00 UTC+01:00");
    expect(markdown).toContain("25 saat sürdü");
    const spring = await generateDailyReport(deps(store, FULL_EXTRAS(), "/x", tz), "2026-03-29");
    expect(spring.report.dayLengthHours).toBe(23);
  });

  it("a run spanning midnight belongs to its start day and says so", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "auditor", start: at(DAY, "23:50:00"), end: at("2026-12-23", "00:20:00"), status: "succeeded", cost: 1, id: "span" });
    const day1 = await generateDailyReport(deps(store), DAY);
    const day2 = await generateDailyReport(deps(store), "2026-12-23");
    expect(day1.report.runs[0]?.spansMidnight).toBe(true);
    expect(day1.markdown).toContain("başladığı günün raporuna yazılır");
    expect(day2.report.runs).toHaveLength(0);
  });
});

describe("redaction and truncation", () => {
  it("masks secret-looking text everywhere it can appear", async () => {
    registerSecret("hunter2-registered-secret");
    const store = new MemoryStore();
    await seedRun(store, {
      role: "writer",
      start: at(DAY, "10:00:00"),
      status: "failed",
      error: "boom ANTHROPIC_API_KEY=sk-ant-abcdefgh12345678 and postgres://u:pw0rdpw0rd@db:5432/x and hunter2-registered-secret",
    });
    await event(store, "permission_denied", "warning", "m", at(DAY, "10:01:00"), null, { tool: "Bash", code: "c", reason: "r", input: { command: "echo sk-ant-zzzzzzzzzzzz" } });
    await event(store, "system_halted", "critical", "halted with Bearer abcdefghijklmnopqrst", at(DAY, "10:02:00"));
    await store.setHalted(true, "reason sk-ant-halted123456", at(DAY, "10:02:00"));
    const { markdown } = await generateDailyReport(deps(store), DAY);
    for (const secret of ["sk-ant-abcdefgh12345678", "pw0rdpw0rd", "hunter2-registered-secret", "sk-ant-zzzzzzzzzzzz", "abcdefghijklmnopqrst", "sk-ant-halted123456"]) {
      expect(markdown).not.toContain(secret);
    }
    expect(markdown).toContain("sk-ant-***");
  });

  it("truncates very long errors with a marker and keeps the table intact", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "writer", start: at(DAY, "10:00:00"), status: "failed", error: `${"x".repeat(5000)}\n| injected | row |` });
    const { report, markdown } = await generateDailyReport(deps(store), DAY);
    expect(report.runs[0]!.summary.length).toBeLessThan(400);
    expect(report.runs[0]!.summary).toContain("[kısaltıldı, toplam 5.0");
    const rows = markdown.split("\n").filter((l) => l.startsWith("| ") && l.includes("başarısız"));
    expect(rows).toHaveLength(1);
  });

  it("does not split a secret by truncating", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "writer", start: at(DAY, "10:00:00"), status: "failed", error: `${"y".repeat(290)} sk-ant-abcdefghijklmnop` });
    const { markdown } = await generateDailyReport(deps(store), DAY);
    expect(markdown).not.toMatch(/sk-ant-abc/);
  });
});

describe("attention rules", () => {
  it("monthly cap alert only above 80 percent", async () => {
    const store = new MemoryStore();
    await seedRun(store, { role: "writer", start: at(DAY, "10:00:00"), status: "succeeded", cost: 160 });
    expect((await generateDailyReport(deps(store), DAY)).report.attention).toEqual([]);
    await seedRun(store, { role: "writer", start: at(DAY, "11:00:00"), status: "succeeded", cost: 0.5, id: "more" });
    const { report } = await generateDailyReport(deps(store), DAY);
    expect(report.attention.map((a) => a.code)).toEqual(["monthly_cap"]);
  });

  it("a source is flagged only after 3 full days of failure, measured from the check log", async () => {
    const store = new MemoryStore();
    const s = await store.upsertSource({ kind: "rss", url: "https://a.example/f", name: "A" });
    await store.recordSourceCheck(s.id, { ok: true }, at("2026-12-20", "10:00:00"));
    await store.recordSourceCheck(s.id, { ok: false, error: "x" }, at("2026-12-21", "10:00:00"));
    await store.recordSourceCheck(s.id, { ok: false, error: "x" }, at("2026-12-23", "10:00:00"));
    const later = (_day: string) => ({ ...deps(store), clock: () => new Date("2027-01-10T00:00:00Z") });
    expect((await generateDailyReport(later(DAY), DAY)).report.sources.failing).toEqual([]);
    // Calendar days since the last success would say 3 on the 23rd; the streak began on the 21st at 10:00, so 2.
    expect((await generateDailyReport(later("2026-12-23"), "2026-12-23")).report.sources.failing).toEqual([]);
    const flagged = (await generateDailyReport(later("2026-12-24"), "2026-12-24")).report.sources.failing;
    expect(flagged).toEqual([expect.objectContaining({ name: "A", daysFailing: 3, consecutiveFailures: 2 })]);
  });
});

describe("report files", () => {
  let repo: string;
  beforeEach(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "report-repo-")));
    fs.mkdirSync(path.join(repo, "content"));
    fs.writeFileSync(path.join(repo, "content", "keep.txt"), "keep");
  });
  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(`${repo}-reports`, { recursive: true, force: true });
  });

  const listAll = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listAll(path.join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]));

  it("writes daily and monthly files, returns their paths, leaves no temp files", async () => {
    const { store, extras } = await busyDay();
    const d = deps(store, extras, repo);
    const [daily] = await writeDailyReport(d, DAY);
    const [monthly] = await writeMonthlyReport(d, "2026-12");
    expect(daily).toMatchObject({ path: `${repo}-reports/daily/2026-12-22.md`, relativePath: "daily/2026-12-22.md", changed: true });
    expect(monthly).toMatchObject({ path: `${repo}-reports/monthly/2026-12.md`, relativePath: "monthly/2026-12.md", changed: true });
    expect(fs.readFileSync(daily!.path, "utf8")).toBe((await generateDailyReport(d, DAY)).markdown);
    expect(listAll(`${repo}-reports`).sort()).toEqual(["daily/2026-12-22.md", "monthly/2026-12.md"]);
    // nothing in the clone
    expect(listAll(repo)).toEqual(["content/keep.txt"]);
  });

  it("is idempotent: identical data leaves the file untouched, changed data replaces it", async () => {
    const { store, extras } = await busyDay();
    const d = deps(store, extras, repo);
    const [first] = await writeDailyReport(d, DAY);
    const before = fs.statSync(first!.path);
    await new Promise((r) => setTimeout(r, 20));
    const [second] = await writeDailyReport(d, DAY);
    expect(second!.changed).toBe(false);
    expect(fs.statSync(second!.path).mtimeMs).toBe(before.mtimeMs);
    await seedRun(store, { role: "scout", start: at(DAY, "12:00:00"), status: "succeeded", id: "late" });
    const [third] = await writeDailyReport(d, DAY);
    expect(third!.changed).toBe(true);
    expect(fs.readFileSync(third!.path, "utf8")).toContain("claude-haiku-5-5");
  });

  it("is atomic: a failed write keeps the old file and leaves no temp file", () => {
    const rel = dailyReportRelPath(DAY);
    writeReportFile(repo, rel, "old\n");
    const target = path.join(repo, rel);
    const realRename = fs.renameSync;
    fs.renameSync = () => {
      throw new Error("disk full");
    };
    try {
      expect(() => writeReportFile(repo, rel, "new\n")).toThrow("disk full");
    } finally {
      fs.renameSync = realRename;
    }
    expect(fs.readFileSync(target, "utf8")).toBe("old\n");
    expect(fs.readdirSync(path.dirname(target))).toEqual([path.basename(target)]);
  });

  it("refuses anything outside reports/", async () => {
    expect(() => writeReportFile(repo, "content/x.md", "x")).toThrow(/outside reports/);
    expect(() => writeReportFile(repo, "reports/../content/x.md", "x")).toThrow(/outside reports/);
    expect(() => writeReportFile(repo, "../escape.md", "x")).toThrow(/outside reports/);
    expect(() => writeReportFile(repo, "reports/daily/x.txt", "x")).toThrow(/outside reports/);
    expect(() => dailyReportRelPath("../../etc/passwd")).toThrow(/invalid report date/);
    await expect(writeDailyReport(deps(new MemoryStore(), FULL_EXTRAS(), repo), "2026-13-45")).rejects.toThrow(/invalid report date/);
    expect(fs.existsSync(path.join(repo, "reports"))).toBe(false);
  });

  it("refuses when reports/ or a subdirectory is a symlink leading elsewhere", () => {
    const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
    try {
      fs.symlinkSync(outside, path.join(repo, "reports"));
      expect(() => writeReportFile(repo, "reports/daily/2026-12-22.md", "x")).toThrow();
      expect(fs.readdirSync(outside)).toEqual([]);
      fs.rmSync(path.join(repo, "reports"));
      fs.mkdirSync(path.join(repo, "reports"));
      fs.symlinkSync(outside, path.join(repo, "reports", "daily"));
      expect(() => writeReportFile(repo, "reports/daily/2026-12-22.md", "x")).toThrow(/symlink/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("scheduled jobs", () => {
  it("registers with the scheduler and covers the previous day and month", async () => {
    const store = new MemoryStore();
    const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "report-job-")));
    try {
      const logs: string[] = [];
      const jobs = reportJobs(deps(store, FULL_EXTRAS(), repo), (l) => logs.push(l));
      expect(jobs.map((j) => j.name)).toEqual(["report:daily", "report:monthly"]);
      const scheduler = new Scheduler({ store, notifier: { notify: async () => undefined }, owner: "t", timeZone: TZ, clock: () => new Date("2026-12-22T20:00:00Z"), log: () => undefined });
      for (const j of jobs) scheduler.register(j);
      // 20:00Z is 23:00 Istanbul; 00:10 local is 70 minutes away.
      expect(scheduler.nextDelay(jobs[0]!)).toBe(70 * 60_000);
      await jobs[0]!.run(new AbortController().signal);
      await jobs[1]!.run(new AbortController().signal);
      expect(fs.existsSync(`${repo}-reports/daily/2026-12-22.md`)).toBe(true);
      expect(fs.existsSync(`${repo}-reports/monthly/2026-11.md`)).toBe(true);
      expect(fs.existsSync(path.join(repo, "reports"))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(`${repo}-reports`, { recursive: true, force: true });
    }
  });

  it("with a commit step (opt-in), the public summary is written inside it and committed; a busy workspace is retried", async () => {
    const store = new MemoryStore();
    const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "report-job-")));
    try {
      const calls: Array<{ label: string; paths: string[]; existedBefore: boolean }> = [];
      let busy = false;
      const commit = async (write: () => Promise<string[]>, opts: { label: string }) => {
        if (busy) return null;
        const existedBefore = fs.existsSync(path.join(repo, "reports/public/daily/2026-12-21.md"));
        const paths = await write();
        calls.push({ label: opts.label, paths, existedBefore });
        return { status: "published" as const, runId: null, paths };
      };
      const jobs = reportJobs({ ...deps(store, FULL_EXTRAS(), repo), clock: () => new Date("2026-12-22T00:10:00Z") }, () => undefined, commit);
      await jobs[0]!.run(new AbortController().signal);
      expect(calls).toEqual([{ label: expect.stringMatching(/^daily 2026-12-2\d$/), paths: [expect.stringMatching(/^reports\/public\/daily\/2026-12-2\d\.md$/)], existedBefore: false }]);
      busy = true;
      await expect(jobs[0]!.run(new AbortController().signal)).rejects.toThrow(/workspace busy/);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(`${repo}-reports`, { recursive: true, force: true });
    }
  });
});
