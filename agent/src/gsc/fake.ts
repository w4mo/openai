/**
 * Fake providers for tests and for code written against the contract.
 *
 * FakeSearchProvider answers getQueryStats from a dataset of per-day rows the way the real
 * API does: filters, then groups by the requested dimensions summing clicks and impressions
 * and averaging position weighted by impressions, sorted by clicks descending. "final" data
 * stops at `finalThrough` (the data delay). It does no network I/O.
 */
import { sanitizePage, sanitizeQuery } from "./sanitize.js";
import type {
  GscApiError,
  GscDimension,
  IndexStatusResult,
  IndexStatusRow,
  PropertyCheck,
  QueryStatRow,
  QueryStatsRequest,
  QueryStatsResult,
  SearchDataProvider,
  Unavailable,
} from "./types.js";

export class UnavailableSearchProvider implements SearchDataProvider {
  constructor(readonly reason: string) {}
  private get none(): Unavailable {
    return { available: false, reason: this.reason };
  }
  async getQueryStats(): Promise<QueryStatsResult> {
    return this.none;
  }
  async getIndexStatus(): Promise<IndexStatusResult> {
    return this.none;
  }
  async checkProperty(): Promise<PropertyCheck> {
    return this.none;
  }
}

export interface FakeDayRow {
  date: string;
  query: string;
  page: string;
  country: string;
  clicks: number;
  impressions: number;
  position: number;
}

export interface FakeOptions {
  rows?: FakeDayRow[];
  /** Last day with final data; later days return nothing for dataState "final". */
  finalThrough?: string;
  /** Index status by URL; a missing URL yields a failure. */
  index?: Record<string, { verdict: string; coverageState: string; lastCrawlTime?: Date | null }>;
  property?: { accessible: boolean; permissionLevel?: string | null };
  /** Throws this for the matching call (for failure tests). */
  failQueryWhen?: (req: QueryStatsRequest) => GscApiError | null;
}

export class FakeSearchProvider implements SearchDataProvider {
  readonly queryCalls: QueryStatsRequest[] = [];
  readonly indexCalls: string[][] = [];
  constructor(readonly opts: FakeOptions = {}) {}

  async getQueryStats(req: QueryStatsRequest): Promise<QueryStatsResult> {
    this.queryCalls.push(req);
    const failure = this.opts.failQueryWhen?.(req);
    if (failure) throw failure;
    const dims: GscDimension[] = req.dimensions ?? ["query", "page", "country"];
    const state = req.dataState ?? "final";
    const rows = (this.opts.rows ?? []).filter(
      (r) =>
        r.date >= req.startDate &&
        r.date <= req.endDate &&
        (state === "all" || !this.opts.finalThrough || r.date <= this.opts.finalThrough) &&
        (!req.country || r.country.toUpperCase() === req.country.toUpperCase()) &&
        (req.query === undefined || r.query === req.query) &&
        (req.page === undefined || r.page === req.page),
    );
    const groups = new Map<string, { row: QueryStatRow; weighted: number }>();
    for (const r of rows) {
      const g: QueryStatRow = {
        ...(dims.includes("date") ? { date: r.date } : {}),
        query: dims.includes("query") ? sanitizeQuery(r.query) : "",
        page: dims.includes("page") ? sanitizePage(r.page) : "",
        country: dims.includes("country") ? r.country.toUpperCase() : "",
        clicks: 0,
        impressions: 0,
        ctr: 0,
        position: 0,
      };
      const key = JSON.stringify([g.date, g.query, g.page, g.country]);
      const cur = groups.get(key) ?? { row: g, weighted: 0 };
      cur.row.clicks += r.clicks;
      cur.row.impressions += r.impressions;
      cur.weighted += r.position * r.impressions;
      groups.set(key, cur);
    }
    const out = [...groups.values()].map(({ row, weighted }) => ({
      ...row,
      ctr: row.impressions ? row.clicks / row.impressions : 0,
      position: row.impressions ? weighted / row.impressions : 0,
    }));
    out.sort((a, b) => (dims.includes("date") ? String(a.date).localeCompare(String(b.date)) : b.clicks - a.clicks || b.impressions - a.impressions));
    return { available: true, rows: out.slice(0, req.limit), truncated: out.length > req.limit };
  }

  async getIndexStatus(urls: string[]): Promise<IndexStatusResult> {
    this.indexCalls.push(urls);
    const results: IndexStatusRow[] = [];
    const failures: Array<{ url: string; reason: string }> = [];
    for (const url of urls) {
      const s = this.opts.index?.[url];
      if (s) results.push({ url, verdict: s.verdict, coverageState: s.coverageState, lastCrawlTime: s.lastCrawlTime ?? null });
      else failures.push({ url, reason: "fake: no index data" });
    }
    return { available: true, results, failures };
  }

  async checkProperty(): Promise<PropertyCheck> {
    const p = this.opts.property ?? { accessible: true, permissionLevel: "siteFullUser" };
    return { available: true, accessible: p.accessible, permissionLevel: p.permissionLevel ?? null, detail: p.accessible ? null : "fake: no access" };
  }
}
