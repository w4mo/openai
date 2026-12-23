/**
 * Search Console data access contract. Another module codes against these names and shapes:
 *
 *   getQueryStats({ startDate, endDate, country?, query?, page?, limit }) -> rows of
 *     { query, page, country, clicks, impressions, ctr, position }
 *   getIndexStatus(urls) -> { url, verdict, coverageState, lastCrawlTime }[]
 *
 * Every call resolves to `{ available: false, reason }` when no credentials are configured
 * (it never throws for that); with credentials, API failures throw GscApiError after the
 * client's own retries. On success the rows are under `rows` / `results`.
 *
 * Query strings and page URLs in the result are attacker-controllable text: they are
 * sanitised and length-capped here (sanitize.ts) and are data only.
 */

/** Search Console days are Pacific-time calendar days, "YYYY-MM-DD". */
export type GscDay = string;

export type GscDimension = "date" | "query" | "page" | "country";

export interface QueryStatsRequest {
  startDate: GscDay;
  endDate: GscDay;
  /** ISO 3166-1 alpha-3, e.g. "TUR", "USA" (what the API's country filter takes). */
  country?: string;
  /** Exact match on the query. */
  query?: string;
  /** Exact match on the page URL. */
  page?: string;
  /** Maximum rows returned (paging is done inside). */
  limit: number;
  /** Dimensions to group by; default ["query", "page", "country"]. Dimensions not requested come back as "". */
  dimensions?: GscDimension[];
  /** "final" (default) returns only finalised data (about 2-3 days behind); "all" includes fresh, still revised data. */
  dataState?: "final" | "all";
}

export interface QueryStatRow {
  /** Only when "date" is among the requested dimensions. */
  date?: GscDay;
  query: string;
  page: string;
  /** Upper-case ISO 3166-1 alpha-3, or "". */
  country: string;
  clicks: number;
  impressions: number;
  /** 0..1 */
  ctr: number;
  /** Average position; lower is better (1 = top of the first results page). */
  position: number;
}

export interface IndexStatusRow {
  url: string;
  /** PASS | PARTIAL | FAIL | NEUTRAL | VERDICT_UNSPECIFIED (Google's enum). */
  verdict: string;
  coverageState: string;
  /** null when Google never crawled the URL successfully. */
  lastCrawlTime: Date | null;
}

export type Unavailable = { available: false; reason: string };

export type QueryStatsResult =
  | Unavailable
  | {
      available: true;
      rows: QueryStatRow[];
      /** More rows exist than `limit` allowed. */
      truncated: boolean;
      /** Rows dropped because their position was missing, not a number, or below 1. */
      invalidRows?: number;
    };

export type IndexStatusResult =
  | Unavailable
  | {
      available: true;
      results: IndexStatusRow[];
      /** URLs that could not be inspected (error or quota), with a short reason. */
      failures: Array<{ url: string; reason: string }>;
    };

export type PropertyCheck = Unavailable | { available: true; accessible: boolean; permissionLevel: string | null; detail: string | null };

export interface SearchDataProvider {
  getQueryStats(req: QueryStatsRequest): Promise<QueryStatsResult>;
  getIndexStatus(urls: string[]): Promise<IndexStatusResult>;
  /** Whether the credentials can see the configured property (used by `agent gsc-check`). */
  checkProperty(): Promise<PropertyCheck>;
}

export class GscApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** Google's error reason when given (e.g. "rateLimitExceeded"). */
    readonly reason: string | null = null,
    readonly kind: "http" | "quota" | "auth" | "network" = "http",
  ) {
    super(message);
    this.name = "GscApiError";
  }
}
