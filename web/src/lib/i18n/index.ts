/**
 * i18n: UI dictionaries and locale-aware formatters. Pure (no server-only
 * imports), usable from Server and Client Components.
 *
 *   const t = getDictionary(lang);
 *   t.nav.models                       // "Models" / "Modeller"
 *   t.post.sources(3)                  // "3 sources" / "3 kaynak"
 *   formatDateMedium(lang, post.publishedAt)
 */
export type { Lang } from "@/lib/content/langs";
export { LANGS } from "@/lib/content/langs";
export { dictionaries, getDictionary, type Dictionary } from "./dictionaries";
export {
  LOCALES,
  formatDateLong,
  formatDateMedium,
  formatMonthYear,
  formatDateShort,
  formatNumber,
  formatUsd,
  formatUsdPerMTok,
  formatReadingTime,
  formatSourceCount,
} from "./format";

import type { Lang } from "@/lib/content/langs";

/** The other site language. */
export function otherLang(lang: Lang): Lang {
  return lang === "en" ? "tr" : "en";
}
