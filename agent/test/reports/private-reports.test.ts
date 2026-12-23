/**
 * Security audit C2: the repository is public, so the agent's operational reports (spend,
 * halts, run summaries, Search Console queries, clicks, impressions, positions) are written
 * to the agent's own state directory, never into the clone. Committing anything is an
 * explicit opt-in (AGENT_COMMIT_PUBLIC_REPORTS) and then only a redacted public summary under
 * reports/public/: published articles and review counts, no search data, no costs, no halt
 * details, no run log.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config/env.js";
import { generateMonthlyReport, writeDailyReport, writeMonthlyReport, writePublicDailySummary, writePublicMonthlySummary, type ReportDeps } from "../../src/reports/index.js";
import { reportJobs } from "../../src/reports/jobs.js";
import { renderPublicDaily, renderPublicMonthly } from "../../src/reports/public.js";
import { MemoryStore } from "../../src/store/memory.js";
import { busyDay, DAY, haltedDay } from "./scenarios.js";
import { at, config, FULL_EXTRAS, NOW } from "./seed.js";
import { generateDailyReport } from "../../src/reports/index.js";

const listAll = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listAll(path.join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name])) : [];

let repo: string;
let state: string;
beforeEach(() => {
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "c2-repo-")));
  state = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "c2-state-")));
});
afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(state, { recursive: true, force: true });
});

const deps = (store: MemoryStore, extras = FULL_EXTRAS()): ReportDeps => ({ store, extras, config: { ...config(repo), reportsDir: path.join(state, "reports") }, clock: () => NOW });

describe("full reports go to the private state directory", () => {
  it("daily and monthly reports are written under reportsDir and nothing is written into the clone", async () => {
    const { store, extras } = await busyDay();
    const [daily] = await writeDailyReport(deps(store, extras), DAY);
    const [monthly] = await writeMonthlyReport(deps(store, extras), "2026-12");
    expect(daily!.path).toBe(path.join(state, "reports", "daily", `${DAY}.md`));
    expect(monthly!.path).toBe(path.join(state, "reports", "monthly", "2026-12.md"));
    expect(fs.readFileSync(daily!.path, "utf8")).toBe((await generateDailyReport(deps(store, extras), DAY)).markdown);
    expect(listAll(repo)).toEqual([]);
  });

  it("refuses to write a full report without a private directory", async () => {
    await expect(writeDailyReport({ store: new MemoryStore(), extras: FULL_EXTRAS(), config: config(repo), clock: () => NOW }, DAY)).rejects.toThrow(/reportsDir/);
    expect(listAll(repo)).toEqual([]);
  });

  it("the scheduled jobs without a commit step write privately only", async () => {
    const { store } = await busyDay();
    const jobs = reportJobs({ ...deps(store), clock: () => new Date("2026-12-23T00:10:00+03:00") }, () => undefined);
    for (const j of jobs) await j.run(new AbortController().signal);
    expect(listAll(path.join(state, "reports")).sort()).toEqual(["daily/2026-12-22.md", "monthly/2026-11.md"]);
    expect(listAll(repo)).toEqual([]);
  });

  it("with the opt-in commit step, the private full report is still written and only the public summary is handed to the publisher", async () => {
    const { store } = await haltedDay();
    const committed: string[][] = [];
    const commit = async (write: () => Promise<string[]>) => {
      const paths = await write();
      committed.push(paths);
      return { status: "published" as const, runId: null, paths };
    };
    const jobs = reportJobs({ ...deps(store), clock: () => new Date("2026-12-23T00:10:00+03:00") }, () => undefined, commit);
    await jobs[0]!.run(new AbortController().signal);
    expect(committed).toEqual([["reports/public/daily/2026-12-22.md"]]);
    expect(listAll(path.join(state, "reports"))).toEqual(["daily/2026-12-22.md"]);
    const pub = fs.readFileSync(path.join(repo, "reports/public/daily/2026-12-22.md"), "utf8");
    expect(pub).not.toMatch(/bütçe|\$|durduruldu|health check/i);
    expect(fs.readFileSync(path.join(state, "reports/daily/2026-12-22.md"), "utf8")).toContain("health check failed after deploy");
  });
});

describe("the public summary is an allow-list", () => {
  it("daily: articles and counts only; no costs, no halt reason, no run log, no rejection reasons, no source errors", async () => {
    const { store, extras } = await haltedDay();
    const { report } = await generateDailyReport(deps(store, { ...extras, ...FULL_EXTRAS({ posts: async () => [{ slug: "gpt-6-pricing", language: "en", type: "analysis", status: "published", at: at(DAY, "10:00:00") }] }) }), DAY);
    const md = renderPublicDaily(report);
    expect(md).toContain("gpt-6-pricing");
    for (const leak of ["$", "bütçe", "health check", "claude-", "refused", "Durduruldu", "durduruldu", "token"]) expect(md, leak).not.toContain(leak);
  });

  it("monthly: no search queries, pages, clicks, impressions or positions, no spend, no halted days", async () => {
    const { store } = await busyDay();
    const { report } = await generateMonthlyReport(deps(store), "2026-12");
    const withSecrets = {
      ...report,
      haltedDays: ["2026-12-03"],
      currentlyHalted: true,
      failureReasons: [{ reason: "CANARY-FAILURE", count: 2 }],
      spend: { ...report.spend, spentMicros: 123_456_789 },
      search: {
        available: true as const,
        value: {
          markets: [{ country: "TUR", label: "Türkiye", topQueries: [{ key: "CANARY-QUERY", clicks: 77, impressions: 9999, position: 3.3 }] }],
          topPages: [{ key: "https://openai.com.tr/CANARY-PAGE", clicks: 1, impressions: 2, position: 1 }],
        },
      },
    } as unknown as Parameters<typeof renderPublicMonthly>[0];
    const md = renderPublicMonthly(withSecrets);
    for (const leak of ["CANARY", "9999", "$", "123", "2026-12-03", "Türkiye", "openai\""]) expect(md, leak).not.toContain(leak);
    expect(md).toContain("2026-12");
  });

  it("public summaries land only under reports/public/ in the clone", async () => {
    const { store } = await busyDay();
    const [d] = await writePublicDailySummary(deps(store), DAY);
    const [m] = await writePublicMonthlySummary(deps(store), "2026-12");
    expect([d!.relativePath, m!.relativePath]).toEqual(["reports/public/daily/2026-12-22.md", "reports/public/monthly/2026-12.md"]);
    expect(listAll(state)).toEqual([]);
  });
});

describe("configuration", () => {
  const base = { AGENT_MODE: "development", AGENT_ALLOW_LOCAL_LOGIN: "true" };
  it("defaults: reports outside the clone, no public commit", () => {
    const c = loadConfig({ ...base, AGENT_REPO_DIR: repo });
    expect(c.reports.commitPublicSummary).toBe(false);
    expect(c.reports.dir.startsWith(repo + path.sep)).toBe(false);
    expect(c.reports.dir).not.toBe(repo);
  });
  it("AGENT_REPORTS_DIR inside the clone is refused; the opt-in is explicit", () => {
    expect(() => loadConfig({ ...base, AGENT_REPO_DIR: repo, AGENT_REPORTS_DIR: path.join(repo, "reports") })).toThrow(ConfigError);
    const c = loadConfig({ ...base, AGENT_REPO_DIR: repo, AGENT_REPORTS_DIR: path.join(state, "r"), AGENT_COMMIT_PUBLIC_REPORTS: "true" });
    expect(c.reports).toEqual({ dir: path.join(state, "r"), commitPublicSummary: true });
  });
});

describe("the publisher's report flow", () => {
  it("accepts only public summary paths", async () => {
    const { isPublishableReportPath } = await import("../../src/publish/publisher.js");
    for (const p of ["reports/public/daily/2026-12-22.md", "reports/public/monthly/2026-12.md"]) expect(isPublishableReportPath(p), p).toBe(true);
    for (const p of ["reports/daily/2026-12-22.md", "reports/monthly/2026-12.md", "reports/audit/2026-12-22.md", "reports/public/audit/2026-12-22.md", "reports/public/daily/../x.md", "content/x.md"]) {
      expect(isPublishableReportPath(p), p).toBe(false);
    }
  });
});

describe("the repository ignores private report paths", () => {
  const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  const ignored = (p: string) => {
    try {
      execFileSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: ROOT });
      return true;
    } catch {
      return false;
    }
  };
  it("reports/daily, monthly and audit are ignored; reports/public is not", () => {
    for (const p of ["reports/daily/2026-12-22.md", "reports/monthly/2026-12.md", "reports/audit/2026-12-22.md", "reports/anything.md"]) expect(ignored(p), p).toBe(true);
    for (const p of ["reports/public/daily/2026-12-22.md", "reports/public/monthly/2026-12.md"]) expect(ignored(p), p).toBe(false);
  });
  it("no report file is tracked", () => {
    expect(execFileSync("git", ["ls-files", "reports"], { cwd: ROOT, encoding: "utf8" }).trim()).toBe("");
  });
});
