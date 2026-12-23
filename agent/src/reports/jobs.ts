/**
 * Scheduled report jobs. They run in the orchestrator process and make no LLM call.
 * Daily: 00:10 in the configured zone, for the day that just ended. Monthly: 00:20
 * on the 1st, for the month that just ended.
 *
 * The full report is always written to the agent's private state directory (reportsDir,
 * outside the clone; it holds spend, halts, run summaries and Search Console data and must
 * never reach the public repository: security audit C2).
 *
 * With `commit` (passed only when the owner opted in with AGENT_COMMIT_PUBLIC_REPORTS=true and
 * publishing is on) a redacted public summary (reports/public/...) is additionally written
 * inside the workspace lock right after the clone is synced and committed by the publisher's
 * report flow. A busy workspace is retried by the scheduler.
 */
import type { PublishResult } from "../publish/types.js";
import { TransientError, type Job } from "../scheduler.js";
import { previousDay, previousMonth } from "./gather.js";
import { writeDailyReport, writeMonthlyReport, writePublicDailySummary, writePublicMonthlySummary, type ReportDeps, type WrittenReport } from "./index.js";

export const REPORT_SCHEDULES = {
  daily: { cron: "10 0 * * *" },
  monthly: { cron: "20 0 1 * *" },
} as const;

export type CommitReports = (write: () => Promise<string[]>, opts: { label: string }) => Promise<PublishResult | null>;

export function reportJobs(deps: ReportDeps, log: (line: string) => void = (l) => console.log(l), commit?: CommitReports): Job[] {
  const now = () => (deps.clock ?? (() => new Date()))();
  const run = async (kind: string, writePrivate: () => Promise<WrittenReport[]>, writePublic: () => Promise<WrittenReport[]>) => {
    const full = await writePrivate();
    log(`[report] ${kind}: ${full.map((w) => `${w.path}${w.changed ? "" : " (unchanged)"}`).join(", ")} (private)`);
    if (!commit) return;
    let written: WrittenReport[] = [];
    const doWrite = async () => {
      written = await writePublic();
      return written.map((w) => w.relativePath);
    };
    const res = await commit(doWrite, { label: kind });
    if (res === null) throw new TransientError(`report ${kind}: workspace busy`);
    log(`[report] ${kind}: ${written.map((w) => w.relativePath).join(", ")} -> ${res.status}${res.reason ? ` (${res.reason})` : ""}`);
    if (res.status === "failed") throw new TransientError(`report ${kind}: publish failed (${res.reason ?? "unknown"})`);
  };
  return [
    {
      name: "report:daily",
      schedule: REPORT_SCHEDULES.daily,
      lockTtlMs: 5 * 60_000,
      retry: { attempts: 3, baseDelayMs: 60_000 },
      async run() {
        const day = previousDay(now(), deps.config.timeZone);
        await run(`daily ${day}`, () => writeDailyReport(deps, day), () => writePublicDailySummary(deps, day));
      },
    },
    {
      name: "report:monthly",
      schedule: REPORT_SCHEDULES.monthly,
      lockTtlMs: 5 * 60_000,
      retry: { attempts: 3, baseDelayMs: 60_000 },
      async run() {
        const month = previousMonth(now(), deps.config.timeZone);
        await run(`monthly ${month}`, () => writeMonthlyReport(deps, month), () => writePublicMonthlySummary(deps, month));
      },
    },
  ];
}
