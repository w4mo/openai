/**
 * Pagination of post lists. Pure (no Node/server-only imports).
 *
 * Lists that grow with every post (home feed, company posts, topic posts,
 * the /blog/ archive) are split into pages of a fixed size. Page 1 is the
 * plain URL; pages 2..N live at `{base}page/{n}/` (see `pageUrl` in
 * routes.ts), each self-canonical and indexable, linked with plain <a href>
 * (Google: https://developers.google.com/search/docs/specialty/ecommerce/pagination-and-incremental-page-loading).
 */

function envSize(name: string, fallback: number): number {
  const raw = typeof process !== "undefined" ? process.env[name]?.trim() : undefined;
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`pagination: ${name} must be a positive integer, got \`${raw}\``);
  return n;
}

/** Posts per page in the feeds (home, company, topic). Override with `POSTS_PER_PAGE`. */
export const FEED_PAGE_SIZE = envSize("POSTS_PER_PAGE", 20);
/** Posts per page of the compact /blog/ archive. Override with `ARCHIVE_POSTS_PER_PAGE`. */
export const ARCHIVE_PAGE_SIZE = envSize("ARCHIVE_POSTS_PER_PAGE", 50);

/** Number of pages a list of `total` items needs; an empty list still has its first page. */
export function pageCount(total: number, size: number): number {
  if (!Number.isInteger(size) || size < 1) throw new Error(`pagination: invalid page size \`${size}\``);
  return Math.max(1, Math.ceil(Math.max(0, total) / size));
}

/** Items of 1-based page `n` (empty when out of range). */
export function pageSlice<T>(items: readonly T[], n: number, size: number): T[] {
  if (!Number.isInteger(n) || n < 1) return [];
  return items.slice((n - 1) * size, n * size);
}

/** 1-based positions of the first and last item on page `n` (for "articles 21 to 40 of 45"). */
export function pageRange(total: number, n: number, size: number): { from: number; to: number } {
  return { from: Math.min(total, (n - 1) * size + 1), to: Math.min(total, n * size) };
}

/**
 * Parses the `[n]` route segment of a continuation page. Only canonical
 * spellings of 2..`max` are accepted ("2", not "02", "1" or "2.0"), so every
 * page has exactly one URL; anything else is null (the route 404s).
 */
export function parsePageParam(raw: string, max: number): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 2 && n <= max ? n : null;
}

/** Route params for pages 2..`count` (page 1 is the base URL, never `/page/1/`). */
export function continuationPages(count: number): number[] {
  return Array.from({ length: Math.max(0, count - 1) }, (_, i) => i + 2);
}

export type WindowItem = { type: "page"; n: number } | { type: "gap"; key: string };

/**
 * Numbered links shown in the pagination nav: always the first and last
 * page, plus `radius` pages on each side of the current one; a gap marks
 * each run of hidden pages (a hidden run of exactly one page is shown
 * instead, since a gap would take the same space).
 */
export function paginationWindow(current: number, total: number, radius = 2): WindowItem[] {
  if (total < 1) return [];
  const shown = new Set<number>([1, total]);
  for (let n = current - radius; n <= current + radius; n++) if (n >= 1 && n <= total) shown.add(n);
  // Fill single-page holes ("1 … 3" -> "1 2 3").
  for (const n of [...shown]) {
    if (!shown.has(n + 1) && shown.has(n + 2)) shown.add(n + 1);
  }
  const sorted = [...shown].sort((a, b) => a - b);
  const out: WindowItem[] = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push({ type: "gap", key: `gap-${sorted[i - 1]}-${n}` });
    out.push({ type: "page", n });
  });
  return out;
}

/** Whether the window above hides any page (then the nav also lists every page). */
export function windowHidesPages(current: number, total: number, radius = 2): boolean {
  return paginationWindow(current, total, radius).some((i) => i.type === "gap");
}
