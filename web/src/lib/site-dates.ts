/**
 * The one rule for content dates (pure; no Node or server-only imports).
 *
 * Dates in content (`publishedAt`, `updatedAt`, hub `updatedAt`, `pricing.asOf`,
 * `retrievedAt`) are calendar dates without a time zone. They are dates in the
 * publication's time zone, Europe/Istanbul (the owner's and the agent's day):
 * "2026-12-23" starts at 2026-12-23T00:00:00+03:00, which is 2026-12-22T21:00Z.
 *
 * - The content gate rejects a date after today in Europe/Istanbul
 *   (`isFutureDay`), so nothing dated tomorrow is published.
 * - Every machine-readable date the site emits (sitemap `lastmod`, JSON-LD
 *   `datePublished`/`dateModified`, `article:*_time`, RSS `pubDate` and
 *   `lastBuildDate`) is that day's start in Istanbul with an explicit offset
 *   (`emitDateTime`, `emitRfc822`), so "today in Istanbul" is never read as a
 *   future date by a client in UTC. As a backstop, a date after the build's
 *   Istanbul day is clamped to the build instant (never emitted in the future).
 * - Visible dates show the calendar date as written (format.ts formats
 *   date-only values without shifting the day).
 */

export const SITE_TIME_ZONE = "Europe/Istanbul";

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: SITE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: SITE_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Today's calendar date (`YYYY-MM-DD`) in Europe/Istanbul at instant `now` (ms). */
export function siteToday(now: number = Date.now()): string {
  return dayFormat.format(new Date(now));
}

/** UTC offset of Europe/Istanbul at instant `ms`, in minutes (180 since 2016). */
function offsetMinutes(ms: number): number {
  const p = Object.fromEntries(partsFormat.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000);
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** Whether `value` is a date-only `YYYY-MM-DD` string. */
export const isDayOnly = (value: string): boolean => ISO_DAY.test(value);

/** Instant (ms) at which calendar day `day` starts in Europe/Istanbul. */
const dayStartCache = new Map<string, number>();

export function dayStartMs(day: string): number {
  const hit = dayStartCache.get(day);
  if (hit !== undefined) return hit;
  if (!ISO_DAY.test(day)) throw new Error(`site-dates: not a YYYY-MM-DD date \`${day}\``);
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // The offset at local midnight; evaluated twice so a DST change near midnight resolves.
  const first = utcMidnight - offsetMinutes(utcMidnight) * 60_000;
  const start = utcMidnight - offsetMinutes(first) * 60_000;
  dayStartCache.set(day, start);
  return start;
}

/** True when calendar day `day` is after today in Europe/Istanbul (a future date for the site). */
export function isFutureDay(day: string, now: number = Date.now()): boolean {
  return day.slice(0, 10) > siteToday(now);
}

/**
 * The content gate's "not in the future" rule for any content date: a bare date
 * after today in Europe/Istanbul, or a full date-time after `now`.
 */
export function isFutureDate(value: string, now: number = Date.now()): boolean {
  if (isDayOnly(value)) return isFutureDay(value, now);
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > now;
}

/** `YYYY-MM-DDT00:00:00+03:00` for a date-only value. */
const dayIsoCache = new Map<string, string>();
function dayStartIso(day: string): string {
  let iso = dayIsoCache.get(day);
  if (iso === undefined) {
    iso = `${day}T00:00:00${formatOffset(offsetMinutes(dayStartMs(day)))}`;
    dayIsoCache.set(day, iso);
  }
  return iso;
}

/** An instant as an ISO date-time in Istanbul local time with its offset, to the second. */
function instantIso(ms: number): string {
  const p = Object.fromEntries(partsFormat.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${formatOffset(offsetMinutes(ms))}`;
}

/**
 * Machine-readable form of a content date (sitemap, JSON-LD, Open Graph): the
 * start of that day in Europe/Istanbul with its offset. Never in the future
 * relative to `now`: a date after today (Istanbul) is clamped to `now`.
 * A value that already carries a time is parsed and clamped the same way.
 */
export function emitDateTime(value: string, now: number = Date.now()): string {
  if (isDayOnly(value)) return dayStartMs(value) > now ? instantIso(now) : dayStartIso(value);
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`site-dates: invalid date \`${value}\``);
  return ms > now ? instantIso(now) : value;
}

/** RFC 822 date (RSS) of a content date: the start of that day in Istanbul, in GMT; clamped to `now`. */
export function emitRfc822(value: string, now: number = Date.now()): string {
  const ms = isDayOnly(value) ? dayStartMs(value) : Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`site-dates: invalid date \`${value}\``);
  return new Date(Math.min(ms, Math.floor(now / 1000) * 1000)).toUTCString();
}
