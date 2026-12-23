import "server-only";
/**
 * Page dates from real data, one definition each. The sitemap (`lastmod`, via
 * site-pages.ts) and a page's JSON-LD (`dateModified`, via
 * views/shared/structured-data.ts) both read these, so they cannot disagree.
 */
import { getHub, getModelsByCompany, getPostsByCompany, type Company, type Lang, type Model } from "@/lib/content";

/** Newest of several ISO dates, or undefined when there are none. */
export function newestDate(dates: readonly (string | undefined | null)[]): string | undefined {
  let best: string | undefined;
  for (const d of dates) {
    if (d && (best === undefined || Date.parse(d) > Date.parse(best))) best = d;
  }
  return best;
}

export const pricingDates = (models: readonly Model[]) => models.map((m) => m.pricing?.asOf);

/**
 * Last change of a company page (page 1) in `lang`: the newest of its
 * articles' `updatedAt`, its models' pricing `asOf` and its hub overview's
 * `updatedAt` (when the overview exists in that language).
 */
export function companyPageDate(lang: Lang, company: Company): string | undefined {
  return newestDate([
    ...getPostsByCompany(lang, company.id).map((p) => p.updatedAt),
    ...pricingDates(getModelsByCompany(company.id)),
    getHub(lang, company.id)?.updatedAt,
  ]);
}
