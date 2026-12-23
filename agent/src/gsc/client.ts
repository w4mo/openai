/**
 * Google Search Console API client (Search Analytics query, URL Inspection, sites.get).
 *
 * Endpoints and limits, from the documentation checked on 2026-12-22:
 * - POST https://www.googleapis.com/webmasters/v3/sites/{siteUrl}/searchAnalytics/query
 *   (developers.google.com/webmaster-tools/v1/searchanalytics/query): rowLimit max 25,000
 *   (default 1,000), startRow zero-based, dates inclusive and in Pacific time, country filter
 *   values are ISO 3166-1 alpha-3. Paging: raise startRow by the page size "until you reach the
 *   last page (a response with 0 rows)" (.../how-tos/all-your-data); the API exposes at most 50K
 *   rows per day per search type, so `limit` is capped at that.
 * - POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect
 *   (.../urlInspection.index/inspect): { inspectionUrl, siteUrl, languageCode? }.
 * - Quotas (developers.google.com/webmaster-tools/limits): Search Analytics 1,200 QPM per site
 *   and per user, plus short-term (10-minute) and long-term (daily) load limits ("wait 15 minutes
 *   and retry"); URL Inspection 2,000 QPD and 600 QPM per site.
 *
 * Retries: 429, 5xx and network failures and 403 rate-limit reasons are retried with exponential
 * backoff and jitter (honouring Retry-After, capped); a 401 refreshes the token once; other 4xx
 * are not retried. A quota that stays exhausted after the retries becomes a GscApiError of kind
 * "quota" so a caller stops spending calls.
 */
import { errorMessage, redact } from "../util/redact.js";
import type { TokenSource } from "./auth.js";
import { sanitizePage, sanitizeQuery, sanitizeState } from "./sanitize.js";
import {
  GscApiError,
  type GscDimension,
  type IndexStatusResult,
  type IndexStatusRow,
  type PropertyCheck,
  type QueryStatRow,
  type QueryStatsRequest,
  type QueryStatsResult,
  type SearchDataProvider,
} from "./types.js";

export const SEARCH_ANALYTICS_BASE = "https://www.googleapis.com/webmasters/v3/sites";
export const URL_INSPECTION_URL = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
export const PAGE_SIZE = 25_000;
/** The API exposes at most 50K rows per day per search type. */
export const MAX_ROWS = 50_000;
const DEFAULT_DIMENSIONS: GscDimension[] = ["query", "page", "country"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"]);
const DAILY_REASONS = new Set(["dailyLimitExceeded", "DAILY_LIMIT_EXCEEDED"]);

export interface ClientOptions {
  property: string;
  tokens: TokenSource;
  fetchImpl?: typeof fetch;
  /** Replaces the backoff sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GscClient implements SearchDataProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.random = opts.random ?? Math.random;
    this.maxRetries = opts.maxRetries ?? 4;
    this.baseDelayMs = opts.baseDelayMs ?? 1_000;
    this.maxDelayMs = opts.maxDelayMs ?? 60_000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** One JSON request with the retry policy above. Returns the parsed body, or throws GscApiError. */
  private async request(method: "GET" | "POST", url: string, body?: unknown): Promise<Record<string, unknown>> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      let networkError: string | null = null;
      try {
        const token = await this.opts.tokens.getToken();
        res = await this.fetchImpl(url, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), accept: "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (e) {
        if (e instanceof GscApiError) {
          // A token failure: a 5xx at the token endpoint is worth retrying, a rejected key is not.
          if (e.kind !== "network") throw e;
        }
        networkError = errorMessage(e);
      }

      if (res && res.ok) {
        const text = await res.text();
        try {
          return (text ? JSON.parse(text) : {}) as Record<string, unknown>;
        } catch {
          throw new GscApiError("Search Console geçerli olmayan bir JSON döndürdü", res.status);
        }
      }

      let status: number | null = null;
      let reason: string | null = null;
      let message = networkError ?? "";
      let retryAfterMs: number | null = null;
      if (res) {
        status = res.status;
        const text = await res.text().catch(() => "");
        try {
          const err = (JSON.parse(text) as { error?: { message?: string; status?: string; errors?: Array<{ reason?: string }> } }).error;
          reason = err?.errors?.[0]?.reason ?? err?.status ?? null;
          message = err?.message ?? "";
        } catch {
          message = text.slice(0, 200);
        }
        const ra = Number(res.headers.get("retry-after"));
        if (Number.isFinite(ra) && ra > 0) retryAfterMs = Math.min(ra * 1000, this.maxDelayMs);
      }
      message = redact(message).replace(/\s+/g, " ").slice(0, 300);

      if (status === 401 && !refreshed) {
        refreshed = true;
        this.opts.tokens.invalidate();
        continue;
      }
      if (status === 403 && reason !== null && DAILY_REASONS.has(reason)) {
        throw new GscApiError(`Search Console günlük kotası doldu (${reason})`, status, reason, "quota");
      }
      const retryable = networkError !== null || status === 429 || (status !== null && status >= 500) || (status === 403 && reason !== null && RATE_REASONS.has(reason));
      if (!retryable) {
        const kind = status === 401 ? "auth" : "http";
        throw new GscApiError(`Search Console isteği reddedildi (HTTP ${status}${reason ? `, ${reason}` : ""}): ${message}`, status, reason, kind);
      }
      if (attempt >= this.maxRetries) {
        const quota = status === 429 || (status === 403 && reason !== null && RATE_REASONS.has(reason));
        throw new GscApiError(
          `Search Console ${quota ? "kota sınırı" : "hatası"} ${this.maxRetries + 1} denemeden sonra da sürüyor (${networkError ? "ağ hatası" : `HTTP ${status}`}): ${message}`,
          status,
          reason,
          quota ? "quota" : networkError ? "network" : "http",
        );
      }
      const backoff = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
      await this.sleep(retryAfterMs ?? Math.round(backoff * (0.5 + this.random() / 2)));
    }
  }

  async getQueryStats(req: QueryStatsRequest): Promise<QueryStatsResult> {
    validateRequest(req);
    const dimensions = req.dimensions ?? DEFAULT_DIMENSIONS;
    const filters = [
      ...(req.country ? [{ dimension: "country", operator: "equals", expression: req.country.toUpperCase() }] : []),
      ...(req.query !== undefined ? [{ dimension: "query", operator: "equals", expression: req.query }] : []),
      ...(req.page !== undefined ? [{ dimension: "page", operator: "equals", expression: req.page }] : []),
    ];
    const url = `${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(this.opts.property)}/searchAnalytics/query`;
    const limit = Math.min(req.limit, MAX_ROWS);
    const rows: QueryStatRow[] = [];
    let truncated = false;
    let invalidRows = 0;
    for (let startRow = 0; rows.length < limit; startRow += PAGE_SIZE) {
      const want = Math.min(PAGE_SIZE, limit - rows.length);
      const body = {
        startDate: req.startDate,
        endDate: req.endDate,
        dimensions,
        type: "web",
        dataState: req.dataState ?? "final",
        rowLimit: want,
        startRow,
        ...(filters.length ? { dimensionFilterGroups: [{ groupType: "and", filters }] } : {}),
      };
      const data = await this.request("POST", url, body);
      const page = Array.isArray(data.rows) ? (data.rows as unknown[]) : [];
      if (page.length === 0) break;
      for (const raw of page) {
        const row = toRow(raw, dimensions);
        if (row) rows.push(row);
        else invalidRows++;
      }
      // The documented stop is an empty page; a short page is also the end (one request saved) unless we asked for less than a page.
      if (page.length < want) break;
      // The limit was reached with a full last page: more rows may exist.
      if (rows.length >= limit) truncated = true;
    }
    return { available: true, rows: rows.slice(0, limit), truncated, ...(invalidRows > 0 ? { invalidRows } : {}) };
  }

  async getIndexStatus(urls: string[]): Promise<IndexStatusResult> {
    const results: IndexStatusRow[] = [];
    const failures: Array<{ url: string; reason: string }> = [];
    let stopped: string | null = null;
    for (const url of urls) {
      if (stopped) {
        failures.push({ url, reason: stopped });
        continue;
      }
      try {
        const data = await this.request("POST", URL_INSPECTION_URL, { inspectionUrl: url, siteUrl: this.opts.property, languageCode: "en-US" });
        const status = ((data.inspectionResult as Record<string, unknown> | undefined)?.indexStatusResult ?? {}) as Record<string, unknown>;
        const crawl = typeof status.lastCrawlTime === "string" ? new Date(status.lastCrawlTime) : null;
        results.push({
          url,
          verdict: sanitizeState(status.verdict) || "VERDICT_UNSPECIFIED",
          coverageState: sanitizeState(status.coverageState),
          lastCrawlTime: crawl && !Number.isNaN(crawl.getTime()) ? crawl : null,
        });
      } catch (e) {
        if (!(e instanceof GscApiError)) throw e;
        failures.push({ url, reason: e.message.slice(0, 200) });
        // Quota or a rejected credential would fail every remaining URL too: stop spending calls.
        if (e.kind === "quota" || e.kind === "auth") stopped = `atlandı: ${e.kind === "quota" ? "kota doldu" : "kimlik doğrulama hatası"}`;
      }
    }
    return { available: true, results, failures };
  }

  async checkProperty(): Promise<PropertyCheck> {
    try {
      const data = await this.request("GET", `${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(this.opts.property)}`);
      return { available: true, accessible: true, permissionLevel: typeof data.permissionLevel === "string" ? sanitizeState(data.permissionLevel) : null, detail: null };
    } catch (e) {
      if (e instanceof GscApiError && (e.status === 403 || e.status === 404)) {
        return { available: true, accessible: false, permissionLevel: null, detail: e.message };
      }
      throw e;
    }
  }
}

function validateRequest(req: QueryStatsRequest): void {
  if (!DAY.test(req.startDate) || !DAY.test(req.endDate)) throw new RangeError("startDate and endDate must be YYYY-MM-DD");
  if (req.startDate > req.endDate) throw new RangeError("startDate must not be after endDate");
  if (!Number.isInteger(req.limit) || req.limit < 1) throw new RangeError("limit must be a positive integer");
  if (req.country !== undefined && !/^[A-Za-z]{3}$/.test(req.country)) throw new RangeError("country must be an ISO 3166-1 alpha-3 code");
}

/**
 * One API row, or null when its position is not a real Search Console position (a number >= 1;
 * the API never sends less): such a row is dropped and counted as invalid, never coerced to 0
 * (position 0 would read as "better than first place" in every average and milestone).
 */
function toRow(raw: unknown, dimensions: GscDimension[]): QueryStatRow | null {
  const r = (raw ?? {}) as { keys?: unknown[]; clicks?: unknown; impressions?: unknown; ctr?: unknown; position?: unknown };
  const key = (d: GscDimension): string => {
    const i = dimensions.indexOf(d);
    const v = i >= 0 && Array.isArray(r.keys) ? r.keys[i] : "";
    return typeof v === "string" ? v : "";
  };
  const n = (v: unknown, max = Number.MAX_SAFE_INTEGER): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : 0);
  const date = key("date");
  if (typeof r.position !== "number" || !Number.isFinite(r.position) || r.position < 1) return null;
  return {
    ...(dimensions.includes("date") ? { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "" } : {}),
    query: sanitizeQuery(key("query")),
    page: sanitizePage(key("page")),
    country: key("country").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8),
    clicks: Math.round(n(r.clicks)),
    impressions: Math.round(n(r.impressions)),
    ctr: n(r.ctr, 1),
    position: n(r.position, 1_000_000),
  };
}
