/**
 * Display order of companies. The site's focus is the featured company, so it
 * always comes first; the rest follow by number of tracked models (most first),
 * then by name. Pure, so it is unit-testable and shared by every list.
 */

/** Id of the company the site is centred on. The only place this string lives. */
export const FEATURED_COMPANY_ID = "openai";

/** Sorted copy of `companies` in display order. */
export function orderCompanies<T extends { id: string; name: string }>(
  companies: readonly T[],
  modelCount: (companyId: string) => number,
): T[] {
  const rank = (c: T) => (c.id === FEATURED_COMPANY_ID ? 0 : 1);
  return [...companies].sort(
    (a, b) =>
      rank(a) - rank(b) || modelCount(b.id) - modelCount(a.id) || a.name.localeCompare(b.name, "en"),
  );
}
