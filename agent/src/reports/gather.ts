/**
 * Collects ReportInputs from a Store with range queries: runs, events, posts,
 * verifications, topics, the source check log, new items and the halt/resume history.
 * Every data category comes from the store; `extras` can override one (tests, tools).
 */
import { toMicros } from "../budget.js";
import type { AgentConfig } from "../config/env.js";
import type { Store } from "../store/types.js";
import { addDays, addMonths, dayKeyOf, daysInMonth, dayStart, monthStart } from "./time.js";
import type { Availability, ReportExtras, ReportInputs } from "./types.js";

export type ReportConfig = Pick<AgentConfig, "timeZone" | "repoDir"> & {
  budget: Pick<AgentConfig["budget"], "monthlyUsd" | "dailyUsd">;
  dryRun?: boolean;
  /** The agent's private report directory (AGENT_REPORTS_DIR, outside the clone). Required to write full reports. */
  reportsDir?: string;
  /** Which query and markets the search section reports on (defaults: "openai", TUR and USA). */
  gsc?: Pick<AgentConfig["gsc"], "targetQuery" | "countries">;
};

const MISSING = {
  posts: "yayımlanan ve taslak yazılar",
  verifications: "doğrulayıcı kararları",
  topics: "taranan konular",
  queueLength: "konu sırasının uzunluğu",
  sourceScans: "yapılan kaynak taraması sayısı",
  newSourceItems: "yeni bulunan öğe sayısı",
  search: "Search Console anlık görüntüleri",
};

/** The store-backed implementation of every report data category. */
export function storeExtras(store: Store): Required<ReportExtras> {
  return {
    posts: async (from, to) =>
      (await store.postsBetween(from, to)).map((p) => ({ slug: p.slug, language: p.language, type: p.type, status: p.status, at: p.createdAt })),
    verifications: (from, to) => store.verificationsBetween(from, to),
    topics: (from, to) => store.topicsCreatedBetween(from, to),
    queueLength: async () => (await store.topicCountsByStatus()).queued,
    sourceScans: async (from, to) => (await store.sourceChecksBetween(from, to)).length,
    newSourceItems: (from, to) => store.countSourceItemsBetween(from, to),
    search: async (month) => {
      const first = addMonths(month, -1) + "-01";
      const last = `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
      const [days, runs, indexStatuses] = await Promise.all([store.searchDays(first, last), store.searchRuns(first, last), store.latestIndexStatuses(last)]);
      return { days, runs, indexStatuses };
    },
  };
}

async function maybe<T>(missing: string, f: (() => Promise<T>) | undefined): Promise<Availability<T>> {
  return f ? { available: true, value: await f() } : { available: false, missing };
}

export async function gatherInputs(
  store: Store,
  config: ReportConfig,
  overrides: ReportExtras,
  target: { kind: "day" | "month"; key: string },
  now: Date,
): Promise<ReportInputs> {
  const extras: ReportExtras = { ...storeExtras(store), ...overrides };
  const tz = config.timeZone;
  const from = target.kind === "day" ? dayStart(target.key, tz) : monthStart(target.key, tz);
  const to = target.kind === "day" ? dayStart(addDays(target.key, 1), tz) : monthStart(addMonths(target.key, 1), tz);
  const monthKey = target.kind === "day" ? target.key.slice(0, 7) : target.key;
  const monthFrom = monthStart(monthKey, tz);

  const [state, runs, events, stateHistory, sources, streaks] = await Promise.all([
    store.getSystemState(),
    store.runsBetween(monthFrom, to),
    store.eventsBetween(from, to),
    store.stateHistory(to),
    store.listSources(),
    store.sourceFailureStreaks(),
  ]);

  return {
    kind: target.kind,
    key: target.key,
    timeZone: tz,
    from,
    to,
    monthFrom,
    now,
    caps: { dailyMicros: toMicros(config.budget.dailyUsd), monthlyMicros: toMicros(config.budget.monthlyUsd) },
    state,
    runs,
    events,
    stateHistory,
    sources,
    sourceStreaks: streaks,
    posts: await maybe(MISSING.posts, extras.posts && (() => extras.posts!(from, to))),
    verifications: await maybe(MISSING.verifications, extras.verifications && (() => extras.verifications!(from, to))),
    topics: await maybe(MISSING.topics, extras.topics && (() => extras.topics!(from, to))),
    queueLength: await maybe(MISSING.queueLength, extras.queueLength && (() => extras.queueLength!())),
    sourceScans: await maybe(MISSING.sourceScans, extras.sourceScans && (() => extras.sourceScans!(from, to))),
    newSourceItems: await maybe(MISSING.newSourceItems, extras.newSourceItems && (() => extras.newSourceItems!(from, to))),
    search:
      target.kind === "month" && extras.search
        ? { available: true, value: { month: target.key, targetQuery: config.gsc?.targetQuery ?? "openai", countries: config.gsc?.countries ?? ["TUR", "USA"], ...(await extras.search(target.key)) } }
        : { available: false, missing: MISSING.search },
    runsTruncated: false,
    eventsTruncated: false,
    dryRun: config.dryRun === true,
  };
}

/** The day before `now` in the configured zone (what the nightly job reports). */
export function previousDay(now: Date, tz: string): string {
  return dayKeyOf(new Date(dayStart(dayKeyOf(now, tz), tz).getTime() - 1), tz);
}

/** The month before the one containing `now`. */
export function previousMonth(now: Date, tz: string): string {
  return addMonths(dayKeyOf(now, tz).slice(0, 7), -1);
}
