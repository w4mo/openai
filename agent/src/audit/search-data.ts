/**
 * Search data the auditor may use, behind an interface of its own.
 *
 * The auditor never calls the Search Console API. The daily job (src/gsc/job.ts) stores
 * snapshots in the Store; StoredSearchData reads them back and maps them to what the audit
 * needs. What is stored, per Search Console day, is:
 *   - the target query ("openai") per configured country: clicks, impressions, CTR, position;
 *   - the top queries per country (top N of that day);
 *   - the top pages across countries (top N of that day);
 *   - and, per URL of the sitemap, the latest URL Inspection result (verdict, coverage state).
 * There are no (query, page) pairs: the audit works on pages, queries and index status
 * separately. Totals over a window are sums of the daily rows; a page or query outside a day's
 * top N is not counted for that day, so the totals are lower bounds (the report says so).
 *
 * Everything a provider returns is untrusted: query strings are typed by anyone searching
 * Google, page URLs come from the index. Every string is cleaned and bounded here before it is
 * used in a finding, handed to the model (always inside an untrusted-data block) or rendered
 * (escaped, inert) in the report.
 */
import { addDays } from "../gsc/dates.js";
import { stripSearchText } from "../gsc/sanitize.js";
import type { SearchDayRecord, Store } from "../store/types.js";

export interface SearchMetric {
  clicks: number;
  impressions: number;
  /** 0..1 */
  ctr: number;
  /** Impression-weighted average position; lower is better. */
  position: number;
}

export interface TargetQueryStat extends SearchMetric {
  /** ISO 3166-1 alpha-3 as stored (e.g. "TUR"). */
  country: string;
  query: string;
}

export interface TopQueryStat extends SearchMetric {
  country: string;
  query: string;
}

export interface PageStat extends SearchMetric {
  page: string;
  /** The same page in the window before (null when it was not among the stored top pages then). */
  previous: SearchMetric | null;
}

export interface IndexStatusRow {
  url: string;
  verdict: string;
  coverageState: string;
  lastCrawlTime: string | null;
  checkedDay: string | null;
}

export interface SearchSnapshot {
  available: true;
  /** Window of Search Console days (inclusive) the totals cover; null when only index data exists. */
  from: string | null;
  to: string | null;
  /** Stored days inside the window. */
  days: number;
  target: TargetQueryStat[];
  topQueries: TopQueryStat[];
  pages: PageStat[];
  index: IndexStatusRow[];
}

export type Unavailable = { available: false; reason: string };
export type SearchResult = SearchSnapshot | Unavailable;

export interface SearchRequest {
  /** "YYYY-MM-DD": the day of the audit. */
  today: string;
  /** Window length in days. */
  days: number;
}

export interface SearchDataProvider {
  snapshot(req: SearchRequest): Promise<SearchResult>;
}

export const NO_CREDENTIALS_REASON = "Search Console kimlik bilgileri tanımlı değil";

/** The provider used when nothing else is configured: search data unavailable, with a reason. */
export class NoSearchData implements SearchDataProvider {
  constructor(private readonly reason = NO_CREDENTIALS_REASON) {}
  async snapshot(): Promise<Unavailable> {
    return { available: false, reason: this.reason };
  }
}

/** Canned data for tests and the eval scenarios (sanitised like stored data). */
export class FakeSearchData implements SearchDataProvider {
  readonly calls: SearchRequest[] = [];
  constructor(private readonly data: Partial<Omit<SearchSnapshot, "available">>) {}
  async snapshot(req: SearchRequest): Promise<SearchSnapshot> {
    this.calls.push(req);
    return sanitizeSnapshot({ available: true, from: null, to: null, days: 0, target: [], topQueries: [], pages: [], index: [], ...this.data });
  }
}

/** How far back the stored job runs are looked at. */
export const RUN_LOOKBACK_DAYS = 30;

/**
 * Reads the snapshots the daily Search Console job stored. No network, no credentials: when the
 * job never ran, or only ran without credentials, the audit gets `available: false` with the
 * reason, exactly as without any provider.
 */
export class StoredSearchData implements SearchDataProvider {
  constructor(private readonly store: Pick<Store, "searchRuns" | "searchDays" | "latestIndexStatuses">) {}

  async snapshot(req: SearchRequest): Promise<SearchResult> {
    const runs = await this.store.searchRuns(addDays(req.today, -RUN_LOOKBACK_DAYS), req.today);
    if (runs.length === 0) return { available: false, reason: `${NO_CREDENTIALS_REASON} ya da günlük Search Console işi son ${RUN_LOOKBACK_DAYS} günde hiç çalışmadı (kayıtlı veri yok)` };
    const usable = runs.filter((r) => r.status === "ok" || r.status === "partial");
    if (usable.length === 0) {
      const last = runs.at(-1)!;
      return last.status === "unavailable"
        ? { available: false, reason: `Search Console kullanılamıyor: ${cleanUntrusted(last.reason ?? "neden kaydedilmemiş", 200)}` }
        : { available: false, reason: `günlük Search Console işi son ${RUN_LOOKBACK_DAYS} günde başarılı olmadı (kayıtlı veri yok)` };
    }
    const end = usable.map((r) => r.dataThrough).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) ?? null;
    const window = Math.max(1, Math.floor(req.days));
    let days: SearchDayRecord[] = [];
    let from: string | null = null;
    if (end) {
      from = addDays(end, -(window - 1));
      days = await this.store.searchDays(addDays(from, -window), end);
    }
    const current = days.filter((d) => from !== null && d.day >= from);
    const previous = days.filter((d) => from !== null && d.day < from);
    const index = (await this.store.latestIndexStatuses(req.today)).map((r) => ({
      url: r.url,
      verdict: r.verdict,
      coverageState: r.coverageState,
      lastCrawlTime: r.lastCrawlTime ? r.lastCrawlTime.toISOString() : null,
      checkedDay: r.checkedDay,
    }));
    if (current.length === 0 && index.length === 0) return { available: false, reason: "Search Console işi çalıştı ama pencere için kayıtlı gün ya da dizin durumu yok" };
    return sanitizeSnapshot({
      available: true,
      from: current.length ? from : null,
      to: current.length ? end : null,
      days: current.length,
      target: aggregate(current.flatMap((d) => d.target.map((t) => ({ k: `${t.country}\u0000${t.query}`, country: t.country, query: t.query, m: t })))).map((a) => ({ country: a.country, query: a.query, ...a.m })),
      topQueries: aggregate(current.flatMap((d) => d.top.filter((t) => t.kind === "query").map((t) => ({ k: `${t.country}\u0000${t.key}`, country: t.country, query: t.key, m: t })))).map((a) => ({ country: a.country, query: a.query, ...a.m })),
      pages: pageStats(current, previous),
      index,
    });
  }
}

interface Keyed {
  k: string;
  country: string;
  query: string;
  m: SearchMetric;
}

/** Sums clicks and impressions per key, weights the position by impressions; sorted by impressions, then key. */
function aggregate(rows: Keyed[]): Array<{ country: string; query: string; m: SearchMetric }> {
  const acc = new Map<string, { country: string; query: string; clicks: number; impressions: number; posW: number; posN: number; posSum: number }>();
  for (const r of rows) {
    const cur = acc.get(r.k) ?? { country: r.country, query: r.query, clicks: 0, impressions: 0, posW: 0, posN: 0, posSum: 0 };
    cur.clicks += num(r.m.clicks);
    cur.impressions += num(r.m.impressions);
    cur.posW += num(r.m.position) * num(r.m.impressions);
    cur.posSum += num(r.m.position);
    cur.posN++;
    acc.set(r.k, cur);
  }
  return [...acc.entries()]
    .map(([k, v]) => ({ k, country: v.country, query: v.query, m: metric(v) }))
    .sort((a, b) => b.m.impressions - a.m.impressions || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .map(({ country, query, m }) => ({ country, query, m }));
}

const num = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? n : 0);

function metric(v: { clicks: number; impressions: number; posW: number; posN: number; posSum: number }): SearchMetric {
  return {
    clicks: v.clicks,
    impressions: v.impressions,
    ctr: v.impressions > 0 ? v.clicks / v.impressions : 0,
    position: v.impressions > 0 ? v.posW / v.impressions : v.posN > 0 ? v.posSum / v.posN : 0,
  };
}

function pageStats(current: SearchDayRecord[], previous: SearchDayRecord[]): PageStat[] {
  const pagesOf = (days: SearchDayRecord[]) => aggregate(days.flatMap((d) => d.top.filter((t) => t.kind === "page").map((t) => ({ k: t.key, country: "", query: t.key, m: t }))));
  const before = new Map(pagesOf(previous).map((p) => [p.query, p.m]));
  return pagesOf(current).map((p) => ({ page: p.query, ...p.m, previous: before.get(p.query) ?? null }));
}

/** One line of untrusted text: controls to spaces, invisible characters removed (gsc/sanitize.ts stripSearchText, the shared text-normalise rule), whitespace collapsed, bounded. */
export function cleanUntrusted(s: unknown, max = 120): string {
  return Array.from(
    stripSearchText(String(s ?? ""))
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, max)
    .join("");
}

const finite = (n: unknown, min: number, max: number): number => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : 0;
};

const cleanMetric = (m: SearchMetric): SearchMetric => ({
  clicks: finite(m.clicks, 0, 1e9),
  impressions: finite(m.impressions, 0, 1e10),
  ctr: finite(m.ctr, 0, 1),
  position: finite(m.position, 0, 1000),
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Bounds and cleans every string and number of a snapshot (row caps, lengths, ranges). */
export function sanitizeSnapshot(s: SearchSnapshot): SearchSnapshot {
  return {
    available: true,
    from: s.from && DAY.test(s.from) ? s.from : null,
    to: s.to && DAY.test(s.to) ? s.to : null,
    days: finite(s.days, 0, 10_000),
    target: s.target.slice(0, 50).map((r) => ({ country: cleanUntrusted(r.country, 8), query: cleanUntrusted(r.query, 100), ...cleanMetric(r) })),
    topQueries: s.topQueries.slice(0, 200).map((r) => ({ country: cleanUntrusted(r.country, 8), query: cleanUntrusted(r.query, 100), ...cleanMetric(r) })),
    pages: s.pages.slice(0, 200).map((r) => ({ page: cleanUntrusted(r.page, 300), ...cleanMetric(r), previous: r.previous ? cleanMetric(r.previous) : null })),
    index: s.index.slice(0, 500).map((r) => ({
      url: cleanUntrusted(r.url, 300),
      verdict: cleanUntrusted(r.verdict, 40),
      coverageState: cleanUntrusted(r.coverageState, 120),
      lastCrawlTime: r.lastCrawlTime ? cleanUntrusted(r.lastCrawlTime, 40) : null,
      checkedDay: r.checkedDay && DAY.test(r.checkedDay) ? r.checkedDay : null,
    })),
  };
}

/** Site path of a Search Console page URL on our origin ("https://openai.com.tr/blog/a/" -> "/blog/a/"); null for other origins. */
export function sitePathOfUrl(url: string, origin: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === new URL(origin).origin ? u.pathname : null;
  } catch {
    return url.startsWith("/") ? url : null;
  }
}
