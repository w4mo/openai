/** `agent report [--date YYYY-MM-DD | --month YYYY-MM] [--write]` */
import { generateDailyReport, generateMonthlyReport, writeDailyReport, writeMonthlyReport, type ReportDeps } from "./index.js";
import { dayKeyOf, isDayKey, isMonthKey } from "./time.js";

export interface ReportCommandOptions {
  date?: string;
  month?: string;
  write?: boolean;
}

/** Prints the report to stdout; with --write also writes the file. Returns the process exit code. */
export async function reportCommand(deps: ReportDeps, opts: ReportCommandOptions): Promise<number> {
  if (opts.date && opts.month) {
    console.error("use either --date or --month, not both");
    return 2;
  }
  if (opts.month) {
    if (!isMonthKey(opts.month)) {
      console.error("--month must look like YYYY-MM");
      return 2;
    }
    process.stdout.write((await generateMonthlyReport(deps, opts.month)).markdown);
    if (opts.write) for (const w of await writeMonthlyReport(deps, opts.month)) console.error(`[report] ${w.changed ? "wrote" : "unchanged"} ${w.relativePath}`);
    return 0;
  }
  const day = opts.date ?? dayKeyOf((deps.clock ?? (() => new Date()))(), deps.config.timeZone);
  if (!isDayKey(day)) {
    console.error("--date must look like YYYY-MM-DD");
    return 2;
  }
  process.stdout.write((await generateDailyReport(deps, day)).markdown);
  if (opts.write) for (const w of await writeDailyReport(deps, day)) console.error(`[report] ${w.changed ? "wrote" : "unchanged"} ${w.relativePath}`);
  return 0;
}
