/**
 * The daily Search Console snapshot job. No model is called anywhere in this path, and no text
 * that came from Search Console is ever put into a prompt by this code.
 *
 * One run (per Search Console day, so a second run on the same day changes nothing but what the
 * API now returns differently):
 *  1. Find the latest day with final data (a query grouped by date over the last 10 days, as the
 *     docs recommend; data is "typically available after 2-3 days").
 *  2. Fetch the days that need it: the last `refetchDays` days again (recent data is revised) and
 *     any day inside the backfill window that is missing or incomplete (self-healing after a
 *     partial failure). Per day: the target query by country, the top queries per country, the
 *     top pages. A part that fails is left as it was; the others are still stored.
 *  3. Read the sitemap and inspect URLs (never inspected first, then the least recently inspected)
 *     within `inspectionsPerRun`, so the URL Inspection quota (2,000 per day per site) is
 *     respected and all URLs are visited over successive days.
 *  4. Record the run: status ok / partial / failed / unavailable and the (redacted, capped) errors.
 *
 * A quota or credential failure stops the remaining API calls of the run (they would all fail).
 */
import { TransientError, type Job } from "../scheduler.js";
import type { Store } from "../store/types.js";
import { errorMessage, redact } from "../util/redact.js";
import type { GscConfig } from "./config.js";
import { addDays, dayRange, gscDayOf } from "./dates.js";
import { fetchSitemapUrls } from "./sitemap.js";
import { GscApiError, type QueryStatRow, type SearchDataProvider } from "./types.js";

export interface SearchSyncDeps {
  store: Store;
  provider: SearchDataProvider;
  config: Pick<GscConfig, "targetQuery" | "countries" | "sitemapUrl" | "property" | "refetchDays" | "backfillDays" | "topRows" | "inspectionsPerRun">;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  signal?: AbortSignal;
}

export interface SearchSyncResult {
  status: "ok" | "partial" | "failed" | "unavailable";
  runDay: string;
  dataThrough: string | null;
  daysFetched: string[];
  sitemapSize: number | null;
  inspected: number;
  errors: string[];
  reason: string | null;
}

const INSPECT_CHUNK = 25;
const MAX_ERRORS = 20;

export async function runSearchSync(deps: SearchSyncDeps): Promise<SearchSyncResult> {
  const { store, provider, config } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const runDay = gscDayOf(now);
  const log = deps.log ?? (() => undefined);
  const errors: string[] = [];
  let dead = false;
  const note = (label: string, e: unknown): void => {
    errors.push(`${label}: ${errorMessage(e)}`.slice(0, 300));
    if (e instanceof GscApiError && (e.kind === "quota" || e.kind === "auth" || e.status === 401 || e.status === 403)) dead = true;
  };
  const finish = async (r: Omit<SearchSyncResult, "runDay" | "errors"> & { sitemapUrls?: string[] | null }): Promise<SearchSyncResult> => {
    const { sitemapUrls, ...rest } = r;
    const result: SearchSyncResult = { ...rest, runDay, errors: errors.slice(0, MAX_ERRORS).map((e) => redact(e)) };
    await store.recordSearchRun({
      runDay,
      status: result.status,
      reason: result.reason,
      dataThrough: result.dataThrough,
      sitemapSize: result.sitemapSize,
      sitemapUrls: sitemapUrls ?? null,
      inspected: result.inspected,
      errors: result.errors,
      finishedAt: now,
    });
    return result;
  };

  // 1. Latest day with final data.
  let dataThrough: string | null = null;
  try {
    const probe = await provider.getQueryStats({ startDate: addDays(runDay, -10), endDate: runDay, dimensions: ["date"], limit: 100 });
    if (!probe.available) {
      log(`[gsc] unavailable: ${probe.reason}`);
      return finish({ status: "unavailable", reason: probe.reason, dataThrough: null, daysFetched: [], sitemapSize: null, inspected: 0 });
    }
    const dates = probe.rows.map((r) => r.date ?? "").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    dataThrough = dates.at(-1) ?? null;
  } catch (e) {
    note("son veri tarihi", e);
  }

  // 2. Days.
  const daysFetched: string[] = [];
  if (dataThrough && !dead) {
    const stored = new Map((await store.searchDays(addDays(dataThrough, -config.backfillDays), dataThrough)).map((d) => [d.day, d]));
    const refetchFrom = addDays(dataThrough, -(config.refetchDays - 1));
    const days = dayRange(addDays(dataThrough, -(config.backfillDays - 1)), dataThrough).filter((day) => {
      const s = stored.get(day);
      return day >= refetchFrom || !s || !s.targetFetchedAt || !s.queriesFetchedAt || !s.pagesFetchedAt;
    });
    let invalidRows = 0;
    for (const day of days) {
      if (dead || deps.signal?.aborted) break;
      if (await fetchDay(deps, day, now, (label, e) => note(label, e), () => dead, (n) => (invalidRows += n))) daysFetched.push(day);
    }
    if (invalidRows > 0) errors.push(`${invalidRows} geçersiz satır atıldı (konum eksik, sayı değil ya da 1'den küçük)`);
  }

  // 3. Index status.
  let sitemapSize: number | null = null;
  let sitemapUrls: string[] | null = null;
  let inspected = 0;
  if (!deps.signal?.aborted) {
    let urls: string[] = [];
    try {
      urls = await fetchSitemapUrls(config.sitemapUrl, config.property, deps.fetchImpl);
      sitemapSize = urls.length;
      sitemapUrls = urls;
    } catch (e) {
      note("sitemap", e);
    }
    if (!dead && urls.length > 0 && config.inspectionsPerRun > 0) {
      const latest = await store.latestIndexStatuses(runDay);
      const last = new Map(latest.map((r) => [r.url, r.checkedAt.getTime()]));
      // Already inspected today counts against today's budget, so a rerun the same day spends nothing more.
      const doneToday = new Set(latest.filter((r) => r.checkedDay === runDay).map((r) => r.url));
      inspected = doneToday.size; // the day's total, so a rerun reports the same figure
      const remaining = Math.max(0, config.inspectionsPerRun - doneToday.size);
      const order = urls
        .filter((url) => !doneToday.has(url))
        .map((url, i) => ({ url, i, at: last.get(url) ?? -1 }))
        .sort((a, b) => a.at - b.at || a.i - b.i)
        .slice(0, remaining)
        .map((x) => x.url);
      for (let i = 0; i < order.length && !dead && !deps.signal?.aborted; i += INSPECT_CHUNK) {
        try {
          const res = await provider.getIndexStatus(order.slice(i, i + INSPECT_CHUNK));
          if (!res.available) break;
          await store.saveIndexStatuses(
            res.results.map((r) => ({ url: r.url, checkedDay: runDay, verdict: r.verdict, coverageState: r.coverageState, lastCrawlTime: r.lastCrawlTime, checkedAt: now })),
          );
          inspected += res.results.length;
          if (res.failures.length) {
            errors.push(`URL denetimi: ${res.failures.length} URL denetlenemedi (ilk neden: ${res.failures[0]!.reason})`.slice(0, 300));
            if (res.failures.some((f) => /kota doldu|kimlik doğrulama/.test(f.reason))) dead = true;
          }
        } catch (e) {
          note("URL denetimi", e);
        }
      }
    }
  }

  const succeeded = daysFetched.length > 0 || inspected > 0 || (dataThrough !== null && errors.length === 0);
  const status = errors.length === 0 ? "ok" : succeeded ? "partial" : "failed";
  const result = await finish({ status, reason: null, dataThrough, daysFetched, sitemapSize, inspected, sitemapUrls });
  log(`[gsc] ${status}: data through ${dataThrough ?? "none"}, days fetched ${daysFetched.length}, inspected ${inspected}, errors ${result.errors.length}`);
  return result;
}

/** Fetches and stores the parts of one day. True when at least one part was stored. */
async function fetchDay(deps: SearchSyncDeps, day: string, now: Date, note: (label: string, e: unknown) => void, isDead: () => boolean, invalid: (n: number) => void = () => undefined): Promise<boolean> {
  const { store, config } = deps;
  // Rows with an invalid position are dropped by the client; their count is reported with the run.
  const provider = {
    getQueryStats: async (req: Parameters<SearchSyncDeps["provider"]["getQueryStats"]>[0]) => {
      const res = await deps.provider.getQueryStats(req);
      if (res.available && res.invalidRows) invalid(res.invalidRows);
      return res;
    },
  };
  const write: Parameters<Store["saveSearchDay"]>[0] = { day, now };
  const base = { startDate: day, endDate: day };

  try {
    const target: NonNullable<typeof write.target> = [];
    for (const country of config.countries) {
      const res = await provider.getQueryStats({ ...base, country, query: config.targetQuery, dimensions: ["query", "country"], limit: 5 });
      if (!res.available) return false;
      for (const r of res.rows) target.push({ country: r.country || country, query: r.query, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
    }
    write.target = target;
  } catch (e) {
    note(`${day} hedef sorgu`, e);
  }

  if (!isDead()) try {
    const top: NonNullable<typeof write.topQueries> = [];
    for (const country of config.countries) {
      const res = await provider.getQueryStats({ ...base, country, dimensions: ["query"], limit: config.topRows });
      if (!res.available) return false;
      res.rows.forEach((r, i) => top.push(topRow("query", country, r.query, i, r)));
    }
    write.topQueries = top;
  } catch (e) {
    note(`${day} en çok görünen sorgular`, e);
  }

  if (!isDead()) try {
    const res = await provider.getQueryStats({ ...base, dimensions: ["page"], limit: config.topRows });
    if (!res.available) return false;
    write.topPages = res.rows.map((r, i) => topRow("page", "", r.page, i, r));
  } catch (e) {
    note(`${day} en çok görünen sayfalar`, e);
  }

  if (!write.target && !write.topQueries && !write.topPages) return false;
  await store.saveSearchDay(write);
  return true;
}

function topRow(kind: "query" | "page", country: string, key: string, index: number, r: QueryStatRow) {
  return { kind, country, key, rank: index + 1, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position };
}

/** Cron in the agent's time zone; the data of a day is final about 2-3 days later, so the hour does not matter. */
export const SEARCH_SCHEDULE = { cron: "35 10 * * *" } as const;

export function searchJob(deps: () => SearchSyncDeps): Job {
  return {
    name: "gsc:daily",
    schedule: SEARCH_SCHEDULE,
    lockTtlMs: 20 * 60_000,
    maxRuntimeMs: 2 * 3_600_000,
    retry: { attempts: 3, baseDelayMs: 10 * 60_000 },
    async run(signal) {
      const d = deps();
      const res = await runSearchSync({ ...d, signal });
      if (res.status === "failed") throw new TransientError(`Search Console günlük işi başarısız: ${res.errors[0] ?? "bilinmeyen hata"}`);
    },
  };
}
