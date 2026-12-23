import type { Lang } from "@/lib/content/langs";
import { getDictionary } from "./dictionaries";

/** BCP 47 locale per site language (used for `Intl` and `og:locale`-style needs). */
export const LOCALES: Record<Lang, string> = { en: "en-US", tr: "tr-TR" };

/**
 * Content dates are `YYYY-MM-DD` or full ISO date-times. Date-only values are
 * calendar dates, so they are parsed and formatted in UTC: the build machine's
 * timezone can never shift "2026-12-22" to Dec 21.
 */
function toDate(iso: string): Date {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error(`format: invalid date \`${iso}\``);
  return date;
}

const cache = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat>();
function memo<T extends Intl.DateTimeFormat | Intl.NumberFormat>(key: string, make: () => T): T {
  let f = cache.get(key) as T | undefined;
  if (!f) {
    f = make();
    cache.set(key, f);
  }
  return f;
}

const dateFormat = (lang: Lang, style: string, options: Intl.DateTimeFormatOptions) =>
  memo(`date|${lang}|${style}`, () => new Intl.DateTimeFormat(LOCALES[lang], { timeZone: "UTC", ...options }));

/** "December 22, 2026" / "22 Aralık 2026" */
export function formatDateLong(lang: Lang, iso: string): string {
  return dateFormat(lang, "long", { year: "numeric", month: "long", day: "numeric" }).format(toDate(iso));
}

/** "December 2026" / "Aralık 2026" (archive month headings). */
export function formatMonthYear(lang: Lang, iso: string): string {
  return dateFormat(lang, "month", { year: "numeric", month: "long" }).format(toDate(iso));
}

/** "Dec 22, 2026" / "22 Ara 2026" (article meta line, sources). */
export function formatDateMedium(lang: Lang, iso: string): string {
  return dateFormat(lang, "medium", { year: "numeric", month: "short", day: "numeric" }).format(toDate(iso));
}

/** "Dec 22" / "22 Ara" (feed cards; no year). */
export function formatDateShort(lang: Lang, iso: string): string {
  return dateFormat(lang, "short", { month: "short", day: "numeric" }).format(toDate(iso));
}

/** Locale-grouped number: "1,048,576" / "1.048.576". */
export function formatNumber(lang: Lang, value: number, options: Intl.NumberFormatOptions = {}): string {
  const key = `num|${lang}|${JSON.stringify(options)}`;
  return memo(key, () => new Intl.NumberFormat(LOCALES[lang], options)).format(value);
}

/**
 * A US dollar amount in the site's house style: "$1.20" in English, "1,20 $" in Turkish (the
 * sign after the number, as the Turkish prose and tables write it; a no-break space keeps it on
 * the number's line). `Intl`'s tr-TR currency format puts the sign first ("$1,20"), so Turkish is
 * built from the number format. The one money formatter for pages, tables and charts.
 */
export function formatUsd(lang: Lang, value: number, digits: Pick<Intl.NumberFormatOptions, "minimumFractionDigits" | "maximumFractionDigits"> = {}): string {
  if (lang === "tr") return `${formatNumber(lang, value, digits)}\u00a0$`;
  return formatNumber(lang, value, { style: "currency", currency: "USD", ...digits });
}

/**
 * USD price per million tokens, as a bare amount: "$2.50", "$0.075" / "2,50 $", "0,075 $".
 * The unit ("/ 1M tokens") belongs in the column header or label (`dict.pricingTable`).
 */
export function formatUsdPerMTok(lang: Lang, value: number): string {
  return formatUsd(lang, value, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

/** "9 min read" / "9 dk okuma". */
export function formatReadingTime(lang: Lang, minutes: number): string {
  return getDictionary(lang).post.minRead(formatNumber(lang, Math.max(1, Math.round(minutes))));
}

/** "12 sources" / "12 kaynak". */
export function formatSourceCount(lang: Lang, count: number): string {
  return getDictionary(lang).post.sources(count);
}
