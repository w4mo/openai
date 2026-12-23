/**
 * Search Console dates. Google documents that the Search Analytics `startDate`/`endDate` are
 * "interpreted in PT time (UTC - 7:00/8:00)" (https://developers.google.com/webmaster-tools/v1/searchanalytics/query),
 * i.e. America/Los_Angeles calendar days including daylight saving. All days in this module and in
 * the search_* tables are such days; the agent's own AGENT_TIMEZONE is not used for them.
 */
import { addDays, dayKeyOf, isDayKey } from "../reports/time.js";

export const GSC_TIME_ZONE = "America/Los_Angeles";
export { addDays, isDayKey };

/** The Search Console (Pacific) day containing the instant. */
export const gscDayOf = (t: Date): string => dayKeyOf(t, GSC_TIME_ZONE);

/** Inclusive list of days from..to (empty when from > to). */
export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
