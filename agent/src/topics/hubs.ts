/**
 * Hub refresh selection: which company hub overview (content/hubs/{en,tr}/{company}.mdx), if
 * any, the content pipeline refreshes when no news topic is chosen.
 *
 * A company's hub is due when
 *   source_changed  the scout queued a material change for that company (a new model, a
 *                   price change, a deprecation, a capability or policy change; any topic
 *                   status except "discarded", which the writer found thin) on a day after the
 *                   hub's updatedAt: the scout only queues changes whose quotes it verified on
 *                   a tracked source, so this is "a tracked source changed materially"; or
 *   stale           the hub's updatedAt is at least `maxAgeDays` old.
 * Source changes come first, then the oldest hub. Never more than one hub refresh RUN a day:
 * once a hub refresh was started today (counted from the pipeline's audit log, so a refresh
 * carried over from yesterday and resumed today counts) or a hub refresh topic was created
 * today, nothing else is started or resumed; a refresh put back in the queue (e.g. after a
 * shutdown) is resumed on a later day before any new one.
 *
 * Deterministic: same index, topics and time, same answer.
 */
import type { TopicRecord } from "../store/types.js";
import type { ContentIndex } from "./content-index.js";
import type { TopicChangeKind } from "./details.js";

export interface HubRefreshConfig {
  enabled: boolean;
  /** A hub whose updatedAt is at least this many days old is refreshed. */
  maxAgeDays: number;
}

export const DEFAULT_HUB_REFRESH: HubRefreshConfig = { enabled: true, maxAgeDays: 30 };

/** Scout change kinds that make a company's hub out of date. */
export const MATERIAL_KINDS: ReadonlySet<TopicChangeKind> = new Set(["new_model", "price_change", "deprecation", "capability_change", "policy_terms"]);

export interface HubCandidate {
  company: string;
  /** The company's hub files (EN and TR when both exist), repo-relative, sorted. */
  paths: string[];
  /** The oldest updatedAt across the company's hub files (YYYY-MM-DD), or null if unreadable. */
  updatedAt: string | null;
  reason: "source_changed" | "stale";
  /** Titles of the material changes queued since the hub's updatedAt (source_changed). */
  changes: Array<{ topicId: number; title: string; sourceUrls: string[] }>;
}

const DAY = 86_400_000;
const dayOf = (iso: string | null): number => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) : Number.NaN);

/** Hubs grouped by company. */
export function hubsByCompany(idx: ContentIndex): Map<string, { paths: string[]; updatedAt: string | null }> {
  const out = new Map<string, { paths: string[]; updatedAt: string | null }>();
  for (const h of idx.hubs ?? []) {
    const cur = out.get(h.company) ?? { paths: [], updatedAt: null as string | null };
    cur.paths.push(h.path);
    const u = /^\d{4}-\d{2}-\d{2}$/.test(h.updatedAt) ? h.updatedAt : null;
    // The oldest language decides: a refresh brings both up to date.
    cur.updatedAt = cur.updatedAt === null ? u : u === null ? cur.updatedAt : u < cur.updatedAt ? u : cur.updatedAt;
    out.set(h.company, cur);
  }
  for (const v of out.values()) v.paths.sort();
  return out;
}

export interface HubSelection {
  candidate: HubCandidate | null;
  reason: string;
  /** A queued hub refresh topic to resume (released earlier), if any. */
  resume: TopicRecord | null;
}

/**
 * The hub to refresh now, if any.
 * @param topics every topic (any status), for material changes and today's hub refreshes
 * @param today YYYY-MM-DD in the configured time zone; `todayStart` its start instant
 */
export function selectHubRefresh(
  idx: ContentIndex,
  topics: readonly TopicRecord[],
  today: string,
  todayStart: Date,
  cfg: HubRefreshConfig = DEFAULT_HUB_REFRESH,
  /** Hub refresh runs already started today (the pipeline counts its audit log), whatever day their topic was created. */
  startedToday = 0,
): HubSelection {
  if (!cfg.enabled) return { candidate: null, reason: "hub refresh is disabled", resume: null };
  if (startedToday > 0) return { candidate: null, reason: `a hub refresh already ran today (${startedToday} run(s))`, resume: null };
  const hubTopics = topics.filter((t) => t.details?.changeKind === "hub_refresh");
  const queued = hubTopics.filter((t) => t.status === "queued").sort((a, b) => a.id - b.id)[0] ?? null;
  if (queued) return { candidate: null, reason: `resuming hub refresh topic ${queued.id}`, resume: queued };
  const todays = hubTopics.filter((t) => t.createdAt.getTime() >= todayStart.getTime());
  if (todays.length > 0) return { candidate: null, reason: `a hub was already refreshed today (topic ${todays[0]!.id})`, resume: null };

  const todayMs = dayOf(today);
  const due: HubCandidate[] = [];
  for (const [company, hub] of hubsByCompany(idx)) {
    const updated = dayOf(hub.updatedAt);
    const changes = topics
      .filter(
        (t) =>
          t.details?.origin === "scout" &&
          t.details.company === company &&
          MATERIAL_KINDS.has(t.details.changeKind) &&
          t.status !== "discarded" &&
          // A change seen on a later day than the hub's last check.
          (!Number.isFinite(updated) || t.createdAt.getTime() >= updated + DAY),
      )
      .sort((a, b) => a.id - b.id)
      .map((t) => ({ topicId: t.id, title: t.title, sourceUrls: t.details!.sourceUrls.slice(0, 5) }));
    if (changes.length > 0) due.push({ company, paths: hub.paths, updatedAt: hub.updatedAt, reason: "source_changed", changes: changes.slice(0, 10) });
    else if (!Number.isFinite(updated) || todayMs - updated >= cfg.maxAgeDays * DAY) due.push({ company, paths: hub.paths, updatedAt: hub.updatedAt, reason: "stale", changes: [] });
  }
  if (due.length === 0) return { candidate: null, reason: "no hub is due", resume: null };
  due.sort((a, b) => (a.reason === b.reason ? 0 : a.reason === "source_changed" ? -1 : 1) || (a.updatedAt ?? "").localeCompare(b.updatedAt ?? "") || a.company.localeCompare(b.company));
  return { candidate: due[0]!, reason: `${due[0]!.company}: ${due[0]!.reason}`, resume: null };
}
