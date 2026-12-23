/**
 * Time zone helpers for reports. Day and month boundaries are computed in the
 * configured IANA zone and are DST-safe: a day is the half-open interval
 * [start of day, start of next day), which can be 23 or 25 hours long.
 */
import { periodsFor } from "../budget.js";

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function isDayKey(s: string): boolean {
  const m = DAY_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function isMonthKey(s: string): boolean {
  const m = MONTH_RE.exec(s);
  return Boolean(m) && Number(m![2]) >= 1 && Number(m![2]) <= 12;
}

export const dayKeyOf = (t: Date, timeZone: string): string => periodsFor(t, timeZone).day;
export const monthKeyOf = (t: Date, timeZone: string): string => periodsFor(t, timeZone).month;

export function addDays(day: string, n: number): string {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`invalid day ${day}`);
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return t.toISOString().slice(0, 10);
}

export function addMonths(month: string, n: number): string {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`invalid month ${month}`);
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + n, 1));
  return t.toISOString().slice(0, 7);
}

/** The first instant whose local date in the zone is `day` (found by bisection, so DST gaps cannot break it). */
export function dayStart(day: string, timeZone: string): Date {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`invalid day ${day}`);
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  let lo = base - 15 * 3_600_000; // local date is before `day` in every zone
  let hi = base + 15 * 3_600_000; // local date is on or after `day` in every zone
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (dayKeyOf(new Date(mid), timeZone) >= day) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

export const monthStart = (month: string, timeZone: string): Date => dayStart(`${month}-01`, timeZone);

export function daysInMonth(month: string): number {
  const [y, mo] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

const clockFormatters = new Map<string, Intl.DateTimeFormat>();
function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = clockFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" });
    clockFormatters.set(timeZone, f);
  }
  return f;
}

/** "HH:mm:ss" local time; with `withOffset` also the UTC offset, needed on DST days where a local time can repeat. */
export function clock(t: Date, timeZone: string, withOffset = false): string {
  const parts = clockFormatter(timeZone).formatToParts(t);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hms = `${get("hour")}:${get("minute")}:${get("second")}`;
  if (!withOffset) return hms;
  const off = get("timeZoneName").replace("GMT", "UTC");
  return `${hms} ${off === "UTC" ? "UTC+00:00" : off}`;
}

/** "2026-12-22 14:05:09" local date and time. */
export function dateTime(t: Date, timeZone: string, withOffset = false): string {
  return `${dayKeyOf(t, timeZone)} ${clock(t, timeZone, withOffset)}`;
}
