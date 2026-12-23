/** Public entry points of the reports module. No LLM calls, no git. */
import type { Store } from "../store/types.js";
import { buildDailyReport, buildMonthlyReport } from "./build.js";
import { gatherInputs, type ReportConfig } from "./gather.js";
import { renderDaily, renderMonthly } from "./render.js";
import { isDayKey, isMonthKey } from "./time.js";
import type { DailyReport, MonthlyReport, ReportExtras } from "./types.js";
import { renderPublicDaily, renderPublicMonthly } from "./public.js";
import { dailyReportRelPath, monthlyReportRelPath, publicDailyRelPath, publicMonthlyRelPath, writePrivateReport, writeReportFile, type WrittenReport } from "./write.js";

export { buildDailyReport, buildMonthlyReport } from "./build.js";
export { gatherInputs, previousDay, previousMonth, type ReportConfig } from "./gather.js";
export { renderDaily, renderMonthly } from "./render.js";
export { renderPublicDaily, renderPublicMonthly } from "./public.js";
export type * from "./types.js";
export { dailyReportRelPath, monthlyReportRelPath, publicDailyRelPath, publicMonthlyRelPath, writePrivateReport, writeReportFile, type WrittenReport } from "./write.js";

export interface ReportDeps {
  store: Store;
  config: ReportConfig;
  extras?: ReportExtras;
  clock?: () => Date;
}

export async function generateDailyReport(deps: ReportDeps, day: string): Promise<{ report: DailyReport; markdown: string }> {
  if (!isDayKey(day)) throw new Error(`invalid report date: ${day} (expected YYYY-MM-DD)`);
  const inputs = await gatherInputs(deps.store, deps.config, deps.extras ?? {}, { kind: "day", key: day }, (deps.clock ?? (() => new Date()))());
  const report = buildDailyReport(inputs);
  return { report, markdown: renderDaily(report) };
}

export async function generateMonthlyReport(deps: ReportDeps, month: string): Promise<{ report: MonthlyReport; markdown: string }> {
  if (!isMonthKey(month)) throw new Error(`invalid report month: ${month} (expected YYYY-MM)`);
  const inputs = await gatherInputs(deps.store, deps.config, deps.extras ?? {}, { kind: "month", key: month }, (deps.clock ?? (() => new Date()))());
  const report = buildMonthlyReport(inputs);
  return { report, markdown: renderMonthly(report) };
}

function privateDir(deps: ReportDeps): string {
  const dir = deps.config.reportsDir;
  if (!dir) throw new Error("no reportsDir configured: full reports are written only to the agent's private state directory (AGENT_REPORTS_DIR), never into the clone");
  return dir;
}

/** Writes the full daily report to <reportsDir>/daily/<day>.md (private; never into the clone). Does not touch git. */
export async function writeDailyReport(deps: ReportDeps, day: string): Promise<WrittenReport[]> {
  const dir = privateDir(deps);
  const { markdown } = await generateDailyReport(deps, day);
  return [writePrivateReport(dir, dailyReportRelPath(day), markdown)];
}

/** Writes the full monthly report to <reportsDir>/monthly/<month>.md (private). Does not touch git. */
export async function writeMonthlyReport(deps: ReportDeps, month: string): Promise<WrittenReport[]> {
  const dir = privateDir(deps);
  const { markdown } = await generateMonthlyReport(deps, month);
  return [writePrivateReport(dir, monthlyReportRelPath(month), markdown)];
}

/** Opt-in: writes the redacted public daily summary to <repo>/reports/public/daily/<day>.md (for the publisher to stage). */
export async function writePublicDailySummary(deps: ReportDeps, day: string): Promise<WrittenReport[]> {
  const { report } = await generateDailyReport(deps, day);
  return [writeReportFile(deps.config.repoDir, publicDailyRelPath(day), renderPublicDaily(report))];
}

/** Opt-in: writes the redacted public monthly summary to <repo>/reports/public/monthly/<month>.md. */
export async function writePublicMonthlySummary(deps: ReportDeps, month: string): Promise<WrittenReport[]> {
  const { report } = await generateMonthlyReport(deps, month);
  return [writeReportFile(deps.config.repoDir, publicMonthlyRelPath(month), renderPublicMonthly(report))];
}
