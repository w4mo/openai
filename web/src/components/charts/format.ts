/**
 * Number and date formats for charts, per site language, built on the site's formatters
 * (lib/i18n/format.ts): values read exactly as in the tables next to them.
 */
import type { Unit } from "@/lib/content/figures/spec";
import { formatDateMedium, formatNumber, formatUsd, formatUsdPerMTok, type Lang } from "@/lib/i18n";
import type { TimeTick } from "./geometry";

export const usd = (lang: Lang) => (v: number) => formatUsdPerMTok(lang, v);

/** Axis ticks: "$0.50", "$5", "$10" / "0,50 $", "5 $", "10 $" (the site's money formatter, fewer decimals). */
export const usdTick = (lang: Lang) => (v: number) =>
  formatUsd(lang, v, {
    minimumFractionDigits: v > 0 && v < 1 ? 2 : 0,
    maximumFractionDigits: v > 0 && v < 0.1 ? 3 : 2,
  });

export const tokens = (lang: Lang) => (v: number) => formatNumber(lang, v);
/** "128K", "1M" / "128 B", "1 Mn". */
export const tokensTick = (lang: Lang) => (v: number) => formatNumber(lang, v, { notation: "compact", maximumFractionDigits: 1 });

const MONTH_TICK = new Map<Lang, Intl.DateTimeFormat>();
/** Year ticks "2024"; month ticks "Mar 2026" / "Mar 2026". */
export const dateTick = (lang: Lang) => (t: TimeTick) => {
  if (t.kind === "year") return t.iso.slice(0, 4);
  let f = MONTH_TICK.get(lang);
  if (!f) {
    f = new Intl.DateTimeFormat(lang === "en" ? "en-US" : "tr-TR", { month: "short", year: "numeric", timeZone: "UTC" });
    MONTH_TICK.set(lang, f);
  }
  return f.format(new Date(`${t.iso}T00:00:00Z`));
};

export const dateMedium = (lang: Lang) => (iso: string) => formatDateMedium(lang, iso);

/** Formats an author-table value in its declared unit, keeping the precision the author wrote. */
export function unitFormat(lang: Lang, unit: Unit, decimals?: number) {
  const fd = (v: number) => {
    const d = decimals ?? (Number.isInteger(v) ? 0 : Math.min(3, String(v).split(".")[1]?.length ?? 0));
    return { minimumFractionDigits: d, maximumFractionDigits: d };
  };
  return (v: number): string => {
    switch (unit) {
      case "usd-per-mtok":
      case "usd":
        return formatUsd(lang, v, fd(v));
      case "percent":
        return formatNumber(lang, v / 100, { style: "percent", ...fd(v) });
      case "ratio":
        return `${formatNumber(lang, v, fd(v))}×`;
      case "seconds":
        return `${formatNumber(lang, v, fd(v))} s`;
      default:
        return formatNumber(lang, v, fd(v));
    }
  };
}

/** Axis ticks of an author unit: same unit, no forced decimals, compact for big counts. */
export function unitTick(lang: Lang, unit: Unit) {
  return (v: number): string => {
    if ((unit === "tokens" || unit === "count") && v >= 10_000) return tokensTick(lang)(v);
    if (unit === "usd-per-mtok" || unit === "usd") return usdTick(lang)(v);
    return unitFormat(lang, unit)(v);
  };
}
