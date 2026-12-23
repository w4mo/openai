/**
 * Store: everything the agent core persists. Two implementations, Postgres and
 * in-memory, must behave identically; test/store.contract.ts runs one suite
 * against both. All times are passed in by the caller so behaviour is testable
 * and both stores use the same clock.
 */
import type { BudgetCaps, BudgetPeriods, Micros, PeriodTotals } from "../budget.js";
import type { RoleId } from "../roles/ids.js";
import type { TopicDetails } from "../topics/details.js";

export type RunStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "budget_exceeded"
  | "violation"
  | "crashed"
  | "refused";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /**
   * The same tokens per model, when the runtime reports them (the SDK's modelUsage: a run's
   * main model plus helper models, e.g. the small model WebFetch uses). Not persisted.
   */
  byModel?: ModelTokenUsage[];
}

export interface ModelTokenUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** All cache writes, 5-minute and 1-hour. */
  cacheCreationTokens: number;
  /** Of cacheCreationTokens, the writes with a 1-hour lifetime (priced higher), when known. */
  cacheWrite1hTokens?: number;
  /** The runtime's own cost estimate for this model, when known. */
  costUsd?: number;
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };

export interface RunRecord {
  id: string;
  role: RoleId;
  model: string;
  status: RunStatus;
  dryRun: boolean;
  startedAt: Date;
  finishedAt: Date | null;
  inputSummary: string;
  outcome: unknown;
  error: string | null;
  usage: TokenUsage;
  costMicros: Micros;
  reservedMicros: Micros;
  period: BudgetPeriods;
  /** Why the run was refused (status "refused" only). */
  refusalReason: RefusalReason | null;
}

export type RefusalReason = "halted" | "workspace_busy" | "daily_cap" | "monthly_cap";

/** A refusal decided before any budget was reserved (halted, workspace busy). */
export interface RefusalRecord {
  runId: string;
  role: RoleId;
  model: string;
  dryRun: boolean;
  inputSummary: string;
  reason: RefusalReason;
  period: BudgetPeriods;
  now: Date;
}

export interface ReserveRequest {
  runId: string;
  role: RoleId;
  model: string;
  dryRun: boolean;
  inputSummary: string;
  amountMicros: Micros;
  period: BudgetPeriods;
  caps: BudgetCaps;
  dailyCapExempt: boolean;
  now: Date;
}

export type ReserveResult =
  | { ok: true; run: RunRecord }
  | { ok: false; reason: "daily_cap" | "monthly_cap"; run: RunRecord };

export interface SettleRequest {
  runId: string;
  status: Exclude<RunStatus, "running" | "refused">;
  costMicros: Micros;
  usage: TokenUsage;
  outcome: unknown;
  error: string | null;
  now: Date;
}

export interface SpendSummary {
  day: PeriodTotals;
  month: PeriodTotals;
}

export interface SystemState {
  halted: boolean;
  haltedReason: string | null;
  haltedAt: Date | null;
  codeChangesPaused: boolean;
  codeChangesPausedReason: string | null;
}

export type EventSeverity = "info" | "warning" | "critical";

export interface AgentEvent {
  id: number;
  runId: string | null;
  type: string;
  severity: EventSeverity;
  message: string;
  details: unknown;
  createdAt: Date;
}

export type NewEvent = Omit<AgentEvent, "id" | "createdAt"> & { now: Date };

export interface SourceRecord {
  id: number;
  kind: "rss" | "atom" | "page" | "api";
  url: string;
  name: string;
  enabled: boolean;
  lastCheckedAt: Date | null;
  lastSuccessAt: Date | null;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface NewSourceItem {
  sourceId: number | null;
  url: string;
  urlHash: string;
  contentHash: string | null;
  title: string | null;
  publishedAt: Date | null;
  now: Date;
}

export type TopicStatus = "queued" | "claimed" | "drafted" | "published" | "rejected" | "discarded";

export interface TopicRecord {
  id: number;
  title: string;
  summary: string | null;
  score: number;
  status: TopicStatus;
  dedupeKey: string;
  sourceItemIds: number[];
  claimedBy: string | null;
  claimedAt: Date | null;
  attempts: number;
  createdAt: Date;
  /** Why the topic is in its current status (rejection reasons, publish failure), if recorded. */
  statusReason: string | null;
  /** Structured details (scout candidate or hub refresh); null for legacy/manual topics. */
  details?: TopicDetails | null;
}

export const TOPIC_STATUSES: readonly TopicStatus[] = ["queued", "claimed", "drafted", "published", "rejected", "discarded"];

export interface NewVerification {
  runId: string | null;
  topicId: number | null;
  draftPath: string;
  verdict: "approved" | "rejected";
  attempt: number;
  reasons: string[];
  /**
   * Git blob id of the exact content the verdict covers (see publish/content-hash.ts).
   * The publisher accepts an approval only when the file still has this content; an
   * approval without a hash counts as no approval.
   */
  contentHash?: string | null;
  now: Date;
}

export type VerificationRecord = Omit<NewVerification, "now" | "contentHash"> & { contentHash: string | null; createdAt: Date };

/**
 * Written before a publish is attempted, resolved after it. A pending intent found on
 * recovery means the process died somewhere between staging and recording the result:
 * recovery looks for the run's `Agent-Run:` trailer on origin/main to decide.
 */
export interface PublishIntent {
  runId: string;
  topicId: number | null;
  paths: string[];
  status: "pending" | "published" | "not_published";
  commit: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

/** A verification joined with its topic's title, for reports. */
export type VerificationWithTopic = VerificationRecord & { topicTitle: string | null };

export interface NewPost {
  slug: string;
  language: "en" | "tr";
  /** Content type, e.g. "analysis". */
  type: string;
  status: "drafted" | "published";
  /** Repo-relative path of the MDX file. */
  path: string;
  runId: string | null;
  topicId: number | null;
  commit: string | null;
  now: Date;
}

export interface PostRecord {
  id: number;
  slug: string;
  language: "en" | "tr";
  type: string;
  status: "drafted" | "published";
  path: string;
  runId: string | null;
  topicId: number | null;
  commit: string | null;
  createdAt: Date;
}

export interface SourceCheckRecord {
  sourceId: number;
  ok: boolean;
  error: string | null;
  checkedAt: Date;
}

export type StateTransitionKind = "halted" | "resumed" | "code_paused" | "code_resumed";

export interface StateTransition {
  kind: StateTransitionKind;
  reason: string | null;
  at: Date;
}

export interface Heartbeat {
  name: string;
  owner: string;
  at: Date;
  details: unknown;
}


// ---- Search Console snapshots (src/gsc). Days are "YYYY-MM-DD" Search Console days (Pacific time). ----

export interface SearchMetricRow {
  clicks: number;
  impressions: number;
  /** 0..1 */
  ctr: number;
  /** Average position; lower is better. */
  position: number;
}

export interface SearchTargetRow extends SearchMetricRow {
  country: string;
  query: string;
}

export interface SearchTopRow extends SearchMetricRow {
  kind: "query" | "page";
  /** "" = all countries (pages); an ISO 3166-1 alpha-3 code for per-country top queries. */
  country: string;
  /** The query text or page URL: untrusted, already sanitised and capped by the caller. */
  key: string;
  rank: number;
}

/** What to store for one day. A part left undefined is not touched; a given part replaces the stored one. */
export interface SearchDayWrite {
  day: string;
  target?: SearchTargetRow[];
  topQueries?: SearchTopRow[];
  topPages?: SearchTopRow[];
  now: Date;
}

export interface SearchDayRecord {
  day: string;
  target: SearchTargetRow[];
  top: SearchTopRow[];
  targetFetchedAt: Date | null;
  queriesFetchedAt: Date | null;
  pagesFetchedAt: Date | null;
}

export type SearchRunStatus = "ok" | "partial" | "failed" | "unavailable";

export interface SearchRunRecord {
  runDay: string;
  status: SearchRunStatus;
  reason: string | null;
  /** Latest Search Console day with (final) data when the run looked. */
  dataThrough: string | null;
  sitemapSize: number | null;
  /** The sitemap's URLs when the run read it (null: not read, or a run stored before 5.R1). */
  sitemapUrls?: string[] | null;
  inspected: number;
  errors: string[];
  finishedAt: Date;
}

export interface IndexStatusRecord {
  url: string;
  checkedDay: string;
  verdict: string;
  coverageState: string;
  lastCrawlTime: Date | null;
  checkedAt: Date;
}

export interface Store {
  /** The store's own clock (Postgres: now()). Lock expiry across processes is judged with it. */
  now(): Promise<Date>;

  // System state (single row). Every change is also appended to the state history.
  getSystemState(): Promise<SystemState>;
  setHalted(halted: boolean, reason: string | null, now: Date): Promise<void>;
  /** Halts only if not halted yet, atomically. True when this call halted the system. */
  haltOnce(reason: string, now: Date): Promise<boolean>;
  setCodeChangesPaused(paused: boolean, reason: string | null, now?: Date): Promise<void>;
  /** State transitions with at < before (all of them when before is omitted), oldest first. */
  stateHistory(before?: Date): Promise<StateTransition[]>;

  // Liveness
  recordHeartbeat(name: string, owner: string, now: Date, details?: unknown): Promise<void>;
  getHeartbeat(name: string): Promise<Heartbeat | null>;

  // Runs and budget. reserveRun creates the run row and the reservation atomically;
  // a refused reservation still records a run with status "refused".
  reserveRun(req: ReserveRequest): Promise<ReserveResult>;
  /** Records a run refused before any reservation (halted, workspace busy), with its reason. */
  recordRefusal(req: RefusalRecord): Promise<RunRecord>;
  /** Settles a running run: releases its reservation and records the actual cost, atomically. Idempotent. */
  settleRun(req: SettleRequest): Promise<SpendSummary>;
  getRun(id: string): Promise<RunRecord | null>;
  recentRuns(limit: number): Promise<RunRecord[]>;
  /** Runs started in [from, to), oldest first. */
  runsBetween(from: Date, to: Date): Promise<RunRecord[]>;
  /** Runs still "running" that started before the cutoff (their process presumably died). */
  staleRuns(startedBefore: Date): Promise<RunRecord[]>;
  spend(period: BudgetPeriods): Promise<SpendSummary>;

  // Audit log
  recordEvent(event: NewEvent): Promise<void>;
  recentEvents(limit: number, type?: string): Promise<AgentEvent[]>;
  /** Events created in [from, to), oldest first, optionally only the given types. */
  eventsBetween(from: Date, to: Date, types?: readonly string[]): Promise<AgentEvent[]>;

  // Distributed locks with expiry (job overlap protection, one run per working copy).
  // Not re-entrant: a held lock is never granted again, not even to the same owner string
  // (callers make owners unique per acquisition; renewLock extends a held lock).
  tryAcquireLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean>;
  renewLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean>;
  releaseLock(name: string, owner: string): Promise<void>;

  // Content pipeline state (used by later tasks; covered by the contract tests)
  upsertSource(src: Pick<SourceRecord, "kind" | "url" | "name">): Promise<SourceRecord>;
  listSources(): Promise<SourceRecord[]>;
  /** Enables or disables a source (the registry sync and the operator CLI; never called by a scan). Unknown id throws. */
  setSourceEnabled(id: number, enabled: boolean): Promise<void>;
  /** Updates the source's counters and appends a row to the check log. */
  recordSourceCheck(sourceId: number, result: { ok: true } | { ok: false; error: string }, now: Date): Promise<SourceRecord>;
  /** Check log rows in [from, to), oldest first. */
  sourceChecksBetween(from: Date, to: Date): Promise<SourceCheckRecord[]>;
  /**
   * For each source whose latest check failed: when its current failure streak began
   * (the first failed check after its last successful one), from the check log.
   */
  sourceFailureStreaks(): Promise<Array<{ sourceId: number; failingSince: Date; failures: number }>>;
  /** Returns the new id, or null if an item with the same URL hash already exists. */
  addSourceItem(item: NewSourceItem): Promise<number | null>;
  /** Number of source items first seen in [from, to). */
  countSourceItemsBetween(from: Date, to: Date): Promise<number>;
  enqueueTopic(t: { title: string; summary: string | null; score: number; dedupeKey: string; sourceItemIds: number[]; now: Date; details?: TopicDetails | null }): Promise<TopicRecord | null>;
  /** Claims the highest-scoring queued topic, or a claimed one whose claim is older than staleBefore. */
  claimNextTopic(owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null>;
  /** Claims this topic if it is queued (or claimed with a claim older than staleBefore); null otherwise. */
  claimTopic(id: number, owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null>;
  /** Sets status and an optional reason; "queued" also clears the claim. refundAttempt undoes the claim's attempt count. */
  setTopicStatus(id: number, status: TopicStatus, opts?: { reason?: string | null; refundAttempt?: boolean }): Promise<void>;
  getTopic(id: number): Promise<TopicRecord | null>;
  /** The topic with this dedupe key in any status, or null (scout: merge evidence instead of re-queueing). */
  topicByDedupeKey(dedupeKey: string): Promise<TopicRecord | null>;
  /** Updates a topic's text/score/source items in place (scout: merged evidence). Does not touch status. Unknown id throws. */
  updateTopicContent(id: number, patch: { summary?: string | null; score?: number; sourceItemIds?: number[]; details?: TopicDetails | null }): Promise<void>;
  /** Topics created in [from, to), oldest first. */
  topicsCreatedBetween(from: Date, to: Date): Promise<TopicRecord[]>;
  /** Topics currently in the given status (all statuses when omitted). */
  listTopics(status?: TopicStatus): Promise<TopicRecord[]>;
  topicCountsByStatus(): Promise<Record<TopicStatus, number>>;
  recordVerification(v: NewVerification): Promise<void>;
  verificationsFor(draftPath: string): Promise<VerificationRecord[]>;
  /** Verifications created in [from, to), oldest first, with the topic title. */
  verificationsBetween(from: Date, to: Date): Promise<VerificationWithTopic[]>;

  // Publish intents (crash between push and bookkeeping)
  recordPublishIntent(i: { runId: string; topicId: number | null; paths: string[]; now: Date }): Promise<void>;
  pendingPublishIntents(): Promise<PublishIntent[]>;
  resolvePublishIntent(runId: string, status: "published" | "not_published", commit: string | null, now: Date): Promise<void>;

  // Posts drafted or published by the pipeline
  recordPost(p: NewPost): Promise<void>;
  /** Post records created in [from, to), oldest first. */
  postsBetween(from: Date, to: Date): Promise<PostRecord[]>;

  // Search Console snapshots. Every write is idempotent: writing a day again replaces its parts.
  saveSearchDay(d: SearchDayWrite): Promise<void>;
  /** Stored days with from <= day <= to (inclusive), oldest first. */
  searchDays(from: string, to: string): Promise<SearchDayRecord[]>;
  /** Upserts the run of this Pacific day. */
  recordSearchRun(r: SearchRunRecord): Promise<void>;
  /** Runs with from <= runDay <= to, oldest first. */
  searchRuns(from: string, to: string): Promise<SearchRunRecord[]>;
  /** Upserts index status rows by (url, checkedDay). */
  saveIndexStatuses(rows: IndexStatusRecord[]): Promise<void>;
  /** For each URL its latest status with checkedDay <= asOfDay. */
  latestIndexStatuses(asOfDay: string): Promise<IndexStatusRecord[]>;

  close(): Promise<void>;
}
