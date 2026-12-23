/**
 * In-memory Store for tests and for local dry runs without a database. Every
 * mutating operation runs under one async mutex, mirroring the row locks the
 * Postgres store takes, so concurrency semantics match.
 */
import { decideReservation, settleAmount, type BudgetPeriods, type PeriodTotals } from "../budget.js";
import type {
  AgentEvent,
  IndexStatusRecord,
  SearchDayRecord,
  SearchDayWrite,
  SearchRunRecord,
  SearchTargetRow,
  SearchTopRow,
  Heartbeat,
  NewEvent,
  NewPost,
  NewSourceItem,
  NewVerification,
  PostRecord,
  PublishIntent,
  RefusalRecord,
  ReserveRequest,
  ReserveResult,
  RunRecord,
  SettleRequest,
  SourceCheckRecord,
  SourceRecord,
  SpendSummary,
  StateTransition,
  Store,
  SystemState,
  TopicRecord,
  TopicStatus,
  VerificationRecord,
  VerificationWithTopic,
} from "./types.js";
import { TOPIC_STATUSES, ZERO_USAGE } from "./types.js";
import { parseTopicDetails, type TopicDetails } from "../topics/details.js";

class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

const inRange = (t: Date, from: Date, to: Date): boolean => t >= from && t < to;

export class MemoryStore implements Store {
  private readonly mutex = new Mutex();
  private state: SystemState = {
    halted: false,
    haltedReason: null,
    haltedAt: null,
    codeChangesPaused: false,
    codeChangesPausedReason: null,
  };
  private readonly history: StateTransition[] = [];
  private readonly heartbeats = new Map<string, Heartbeat>();
  private readonly runs = new Map<string, RunRecord>();
  private readonly periods = new Map<string, PeriodTotals>();
  private readonly events: AgentEvent[] = [];
  private readonly locks = new Map<string, { owner: string; expiresAt: number }>();
  private readonly sources: SourceRecord[] = [];
  private readonly checks: SourceCheckRecord[] = [];
  private readonly items = new Map<string, { id: number; seenAt: Date }>();
  private readonly topics: TopicRecord[] = [];
  private readonly verifications: VerificationRecord[] = [];
  private readonly posts: PostRecord[] = [];
  private readonly intents = new Map<string, PublishIntent>();
  private readonly searchTarget = new Map<string, Map<string, SearchTargetRow>>();
  private readonly searchTop = new Map<string, { queries: SearchTopRow[]; pages: SearchTopRow[] }>();
  private readonly searchFetched = new Map<string, { target: Date | null; queries: Date | null; pages: Date | null }>();
  private readonly searchRunRows = new Map<string, SearchRunRecord>();
  private readonly indexStatuses = new Map<string, IndexStatusRecord>();
  private seq = 0;

  private totals(key: string): PeriodTotals {
    let t = this.periods.get(key);
    if (!t) {
      t = { spentMicros: 0, reservedMicros: 0 };
      this.periods.set(key, t);
    }
    return t;
  }

  /** @param opts.clock the "database clock" (defaults to the system clock). */
  constructor(private readonly opts: { clock?: () => Date } = {}) {}

  async now(): Promise<Date> {
    return this.opts.clock ? this.opts.clock() : new Date();
  }

  async getSystemState(): Promise<SystemState> {
    return { ...this.state };
  }

  setHalted(halted: boolean, reason: string | null, now: Date): Promise<void> {
    return this.mutex.run(() => {
      this.state = { ...this.state, halted, haltedReason: halted ? reason : null, haltedAt: halted ? now : null };
      this.history.push({ kind: halted ? "halted" : "resumed", reason, at: now });
    });
  }

  haltOnce(reason: string, now: Date): Promise<boolean> {
    return this.mutex.run(() => {
      if (this.state.halted) return false;
      this.state = { ...this.state, halted: true, haltedReason: reason, haltedAt: now };
      this.history.push({ kind: "halted", reason, at: now });
      return true;
    });
  }

  setCodeChangesPaused(paused: boolean, reason: string | null, now: Date = new Date()): Promise<void> {
    return this.mutex.run(() => {
      this.state = { ...this.state, codeChangesPaused: paused, codeChangesPausedReason: paused ? reason : null };
      this.history.push({ kind: paused ? "code_paused" : "code_resumed", reason, at: now });
    });
  }

  async stateHistory(before?: Date): Promise<StateTransition[]> {
    return this.history
      .filter((h) => before === undefined || h.at < before)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((h) => ({ ...h }));
  }

  recordHeartbeat(name: string, owner: string, now: Date, details: unknown = null): Promise<void> {
    return this.mutex.run(() => {
      this.heartbeats.set(name, { name, owner, at: now, details });
    });
  }

  async getHeartbeat(name: string): Promise<Heartbeat | null> {
    const h = this.heartbeats.get(name);
    return h ? { ...h } : null;
  }

  reserveRun(req: ReserveRequest): Promise<ReserveResult> {
    return this.mutex.run(() => {
      const day = this.totals(`day:${req.period.day}`);
      const month = this.totals(`month:${req.period.month}`);
      const decision = decideReservation(req.amountMicros, day, month, req.caps, req.dailyCapExempt);
      const run: RunRecord = {
        id: req.runId,
        role: req.role,
        model: req.model,
        status: decision.ok ? "running" : "refused",
        dryRun: req.dryRun,
        startedAt: req.now,
        finishedAt: decision.ok ? null : req.now,
        inputSummary: req.inputSummary,
        outcome: null,
        error: decision.ok ? null : `refused: ${decision.reason}`,
        usage: { ...ZERO_USAGE },
        costMicros: 0,
        reservedMicros: decision.ok ? req.amountMicros : 0,
        period: req.period,
        refusalReason: decision.ok ? null : decision.reason,
      };
      this.runs.set(run.id, run);
      if (!decision.ok) return { ok: false as const, reason: decision.reason, run: { ...run } };
      day.reservedMicros += req.amountMicros;
      month.reservedMicros += req.amountMicros;
      return { ok: true as const, run: { ...run } };
    });
  }

  recordRefusal(req: RefusalRecord): Promise<RunRecord> {
    return this.mutex.run(() => {
      const run: RunRecord = {
        id: req.runId,
        role: req.role,
        model: req.model,
        status: "refused",
        dryRun: req.dryRun,
        startedAt: req.now,
        finishedAt: req.now,
        inputSummary: req.inputSummary,
        outcome: null,
        error: `refused: ${req.reason}`,
        usage: { ...ZERO_USAGE },
        costMicros: 0,
        reservedMicros: 0,
        period: req.period,
        refusalReason: req.reason,
      };
      this.runs.set(run.id, run);
      return { ...run };
    });
  }

  settleRun(req: SettleRequest): Promise<SpendSummary> {
    return this.mutex.run(() => {
      const run = this.runs.get(req.runId);
      if (!run) throw new Error(`unknown run ${req.runId}`);
      const day = this.totals(`day:${run.period.day}`);
      const month = this.totals(`month:${run.period.month}`);
      if (run.status === "running") {
        const cost = settleAmount(req.costMicros, run.reservedMicros);
        day.reservedMicros -= run.reservedMicros;
        month.reservedMicros -= run.reservedMicros;
        day.spentMicros += cost;
        month.spentMicros += cost;
        Object.assign(run, {
          status: req.status,
          finishedAt: req.now,
          costMicros: cost,
          usage: { ...req.usage },
          outcome: req.outcome,
          error: req.error,
          reservedMicros: 0,
        });
      }
      return { day: { ...day }, month: { ...month } };
    });
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const r = this.runs.get(id);
    return r ? { ...r } : null;
  }

  async recentRuns(limit: number): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async runsBetween(from: Date, to: Date): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => inRange(r.startedAt, from, to))
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id))
      .map((r) => ({ ...r }));
  }

  async staleRuns(startedBefore: Date): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .filter((r) => r.status === "running" && r.startedAt < startedBefore)
      .map((r) => ({ ...r }));
  }

  async spend(period: BudgetPeriods): Promise<SpendSummary> {
    return { day: { ...this.totals(`day:${period.day}`) }, month: { ...this.totals(`month:${period.month}`) } };
  }

  recordEvent(event: NewEvent): Promise<void> {
    return this.mutex.run(() => {
      const { now, ...rest } = event;
      this.events.push({ ...rest, id: ++this.seq, createdAt: now });
    });
  }

  async recentEvents(limit: number, type?: string): Promise<AgentEvent[]> {
    return this.events
      .filter((e) => type === undefined || e.type === type)
      .slice(-limit)
      .reverse();
  }

  async eventsBetween(from: Date, to: Date, types?: readonly string[]): Promise<AgentEvent[]> {
    return this.events
      .filter((e) => inRange(e.createdAt, from, to) && (types === undefined || types.includes(e.type)))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
      .map((e) => ({ ...e }));
  }

  tryAcquireLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean> {
    return this.mutex.run(() => {
      const held = this.locks.get(name);
      if (held && held.expiresAt > now.getTime()) return false;
      this.locks.set(name, { owner, expiresAt: now.getTime() + ttlMs });
      return true;
    });
  }

  renewLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean> {
    return this.mutex.run(() => {
      const held = this.locks.get(name);
      if (!held || held.owner !== owner) return false;
      held.expiresAt = now.getTime() + ttlMs;
      return true;
    });
  }

  releaseLock(name: string, owner: string): Promise<void> {
    return this.mutex.run(() => {
      if (this.locks.get(name)?.owner === owner) this.locks.delete(name);
    });
  }

  upsertSource(src: Pick<SourceRecord, "kind" | "url" | "name">): Promise<SourceRecord> {
    return this.mutex.run(() => {
      const existing = this.sources.find((s) => s.url === src.url);
      if (existing) {
        Object.assign(existing, { kind: src.kind, name: src.name });
        return { ...existing };
      }
      const rec: SourceRecord = {
        id: ++this.seq,
        ...src,
        enabled: true,
        lastCheckedAt: null,
        lastSuccessAt: null,
        consecutiveFailures: 0,
        lastError: null,
      };
      this.sources.push(rec);
      return { ...rec };
    });
  }

  async listSources(): Promise<SourceRecord[]> {
    return this.sources.map((s) => ({ ...s }));
  }

  setSourceEnabled(id: number, enabled: boolean): Promise<void> {
    return this.mutex.run(() => {
      const s = this.sources.find((x) => x.id === id);
      if (!s) throw new Error(`unknown source ${id}`);
      s.enabled = enabled;
    });
  }

  recordSourceCheck(sourceId: number, result: { ok: true } | { ok: false; error: string }, now: Date): Promise<SourceRecord> {
    return this.mutex.run(() => {
      const s = this.sources.find((x) => x.id === sourceId);
      if (!s) throw new Error(`unknown source ${sourceId}`);
      s.lastCheckedAt = now;
      if (result.ok) {
        s.lastSuccessAt = now;
        s.consecutiveFailures = 0;
        s.lastError = null;
      } else {
        s.consecutiveFailures += 1;
        s.lastError = result.error;
      }
      this.checks.push({ sourceId, ok: result.ok, error: result.ok ? null : result.error, checkedAt: now });
      return { ...s };
    });
  }

  async sourceChecksBetween(from: Date, to: Date): Promise<SourceCheckRecord[]> {
    return this.checks
      .filter((c) => inRange(c.checkedAt, from, to))
      .sort((a, b) => a.checkedAt.getTime() - b.checkedAt.getTime())
      .map((c) => ({ ...c }));
  }

  async sourceFailureStreaks(): Promise<Array<{ sourceId: number; failingSince: Date; failures: number }>> {
    const out: Array<{ sourceId: number; failingSince: Date; failures: number }> = [];
    for (const s of this.sources) {
      const mine = this.checks.filter((c) => c.sourceId === s.id).sort((a, b) => a.checkedAt.getTime() - b.checkedAt.getTime());
      const lastOk = mine.filter((c) => c.ok).at(-1);
      const streak = mine.filter((c) => !c.ok && (!lastOk || c.checkedAt > lastOk.checkedAt));
      if (mine.at(-1)?.ok === false && streak.length > 0) out.push({ sourceId: s.id, failingSince: streak[0]!.checkedAt, failures: streak.length });
    }
    return out;
  }

  addSourceItem(item: NewSourceItem): Promise<number | null> {
    return this.mutex.run(() => {
      if (this.items.has(item.urlHash)) return null;
      const id = ++this.seq;
      this.items.set(item.urlHash, { id, seenAt: item.now });
      return id;
    });
  }

  async countSourceItemsBetween(from: Date, to: Date): Promise<number> {
    return [...this.items.values()].filter((i) => inRange(i.seenAt, from, to)).length;
  }

  enqueueTopic(t: { title: string; summary: string | null; score: number; dedupeKey: string; sourceItemIds: number[]; now: Date; details?: TopicDetails | null }): Promise<TopicRecord | null> {
    return this.mutex.run(() => {
      if (this.topics.some((x) => x.dedupeKey === t.dedupeKey)) return null;
      const rec: TopicRecord = {
        id: ++this.seq,
        title: t.title,
        summary: t.summary,
        score: t.score,
        status: "queued",
        dedupeKey: t.dedupeKey,
        sourceItemIds: [...t.sourceItemIds],
        claimedBy: null,
        claimedAt: null,
        attempts: 0,
        createdAt: t.now,
        statusReason: null,
        // Round-trips like the jsonb column: validated, a copy.
        details: parseTopicDetails(t.details === undefined || t.details === null ? null : JSON.parse(JSON.stringify(t.details))),
      };
      this.topics.push(rec);
      return { ...rec };
    });
  }

  claimNextTopic(owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null> {
    return this.mutex.run(() => {
      const candidates = this.topics
        .filter((t) => t.status === "queued" || (t.status === "claimed" && t.claimedAt !== null && t.claimedAt < staleBefore))
        .sort((a, b) => b.score - a.score || a.id - b.id);
      const t = candidates[0];
      if (!t) return null;
      Object.assign(t, { status: "claimed", claimedBy: owner, claimedAt: now, attempts: t.attempts + 1 });
      return { ...t };
    });
  }

  claimTopic(id: number, owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null> {
    return this.mutex.run(() => {
      const t = this.topics.find((x) => x.id === id);
      if (!t || !(t.status === "queued" || (t.status === "claimed" && t.claimedAt !== null && t.claimedAt < staleBefore))) return null;
      Object.assign(t, { status: "claimed", claimedBy: owner, claimedAt: now, attempts: t.attempts + 1 });
      return { ...t };
    });
  }

  setTopicStatus(id: number, status: TopicStatus, opts: { reason?: string | null; refundAttempt?: boolean } = {}): Promise<void> {
    return this.mutex.run(() => {
      const t = this.topics.find((x) => x.id === id);
      if (!t) throw new Error(`unknown topic ${id}`);
      t.status = status;
      t.statusReason = opts.reason ?? null;
      if (status === "queued") {
        t.claimedBy = null;
        t.claimedAt = null;
      }
      if (opts.refundAttempt) t.attempts = Math.max(0, t.attempts - 1);
    });
  }

  async topicByDedupeKey(dedupeKey: string): Promise<TopicRecord | null> {
    const t = this.topics.find((x) => x.dedupeKey === dedupeKey);
    return t ? { ...t, sourceItemIds: [...t.sourceItemIds] } : null;
  }

  updateTopicContent(id: number, patch: { summary?: string | null; score?: number; sourceItemIds?: number[]; details?: TopicDetails | null }): Promise<void> {
    return this.mutex.run(() => {
      const t = this.topics.find((x) => x.id === id);
      if (!t) throw new Error(`unknown topic ${id}`);
      if (patch.summary !== undefined) t.summary = patch.summary;
      if (patch.score !== undefined) t.score = patch.score;
      if (patch.sourceItemIds !== undefined) t.sourceItemIds = [...patch.sourceItemIds];
      if (patch.details !== undefined) t.details = parseTopicDetails(patch.details === null ? null : JSON.parse(JSON.stringify(patch.details)));
    });
  }

  async getTopic(id: number): Promise<TopicRecord | null> {
    const t = this.topics.find((x) => x.id === id);
    return t ? { ...t, sourceItemIds: [...t.sourceItemIds] } : null;
  }

  async topicsCreatedBetween(from: Date, to: Date): Promise<TopicRecord[]> {
    return this.topics
      .filter((t) => inRange(t.createdAt, from, to))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
      .map((t) => ({ ...t }));
  }

  async listTopics(status?: TopicStatus): Promise<TopicRecord[]> {
    return this.topics.filter((t) => status === undefined || t.status === status).map((t) => ({ ...t }));
  }

  async topicCountsByStatus(): Promise<Record<TopicStatus, number>> {
    const out = Object.fromEntries(TOPIC_STATUSES.map((s) => [s, 0])) as Record<TopicStatus, number>;
    for (const t of this.topics) out[t.status] += 1;
    return out;
  }

  recordVerification(v: NewVerification): Promise<void> {
    return this.mutex.run(() => {
      const { now, ...rest } = v;
      this.verifications.push({ ...rest, contentHash: rest.contentHash ?? null, reasons: [...rest.reasons], createdAt: now });
    });
  }

  async verificationsFor(draftPath: string): Promise<VerificationRecord[]> {
    return this.verifications.filter((v) => v.draftPath === draftPath).map((v) => ({ ...v }));
  }

  async verificationsBetween(from: Date, to: Date): Promise<VerificationWithTopic[]> {
    return this.verifications
      .filter((v) => inRange(v.createdAt, from, to))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((v) => ({ ...v, reasons: [...v.reasons], topicTitle: v.topicId === null ? null : (this.topics.find((t) => t.id === v.topicId)?.title ?? null) }));
  }

  recordPublishIntent(i: { runId: string; topicId: number | null; paths: string[]; now: Date }): Promise<void> {
    return this.mutex.run(() => {
      this.intents.set(i.runId, { runId: i.runId, topicId: i.topicId, paths: [...i.paths], status: "pending", commit: null, createdAt: i.now, resolvedAt: null });
    });
  }

  async pendingPublishIntents(): Promise<PublishIntent[]> {
    return [...this.intents.values()].filter((i) => i.status === "pending").map((i) => ({ ...i, paths: [...i.paths] }));
  }

  resolvePublishIntent(runId: string, status: "published" | "not_published", commit: string | null, now: Date): Promise<void> {
    return this.mutex.run(() => {
      const i = this.intents.get(runId);
      if (i && i.status === "pending") Object.assign(i, { status, commit, resolvedAt: now });
    });
  }

  recordPost(p: NewPost): Promise<void> {
    return this.mutex.run(() => {
      const { now, ...rest } = p;
      this.posts.push({ ...rest, id: ++this.seq, createdAt: now });
    });
  }

  async postsBetween(from: Date, to: Date): Promise<PostRecord[]> {
    return this.posts
      .filter((p) => inRange(p.createdAt, from, to))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
      .map((p) => ({ ...p }));
  }

  saveSearchDay(d: SearchDayWrite): Promise<void> {
    return this.mutex.run(() => {
      const fetched = this.searchFetched.get(d.day) ?? { target: null, queries: null, pages: null };
      const top = this.searchTop.get(d.day) ?? { queries: [], pages: [] };
      if (d.target) {
        this.searchTarget.set(d.day, new Map(d.target.map((r) => [`${r.country}\u0000${r.query}`, { ...r }])));
        fetched.target = d.now;
      }
      if (d.topQueries) {
        top.queries = dedupeTop(d.topQueries);
        fetched.queries = d.now;
      }
      if (d.topPages) {
        top.pages = dedupeTop(d.topPages);
        fetched.pages = d.now;
      }
      this.searchTop.set(d.day, top);
      this.searchFetched.set(d.day, fetched);
    });
  }

  async searchDays(from: string, to: string): Promise<SearchDayRecord[]> {
    return [...this.searchFetched.keys()]
      .filter((day) => day >= from && day <= to)
      .sort()
      .map((day) => {
        const f = this.searchFetched.get(day)!;
        const top = this.searchTop.get(day) ?? { queries: [], pages: [] };
        return {
          day,
          target: [...(this.searchTarget.get(day)?.values() ?? [])].map((r) => ({ ...r })).sort((a, b) => a.country.localeCompare(b.country) || a.query.localeCompare(b.query)),
          top: [...top.queries, ...top.pages].map((r) => ({ ...r })).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "query" ? -1 : 1) || a.country.localeCompare(b.country) || a.rank - b.rank),
          targetFetchedAt: f.target,
          queriesFetchedAt: f.queries,
          pagesFetchedAt: f.pages,
        };
      });
  }

  recordSearchRun(r: SearchRunRecord): Promise<void> {
    return this.mutex.run(() => {
      this.searchRunRows.set(r.runDay, { ...r, sitemapUrls: r.sitemapUrls ? [...r.sitemapUrls] : null, errors: [...r.errors] });
    });
  }

  async searchRuns(from: string, to: string): Promise<SearchRunRecord[]> {
    return [...this.searchRunRows.values()]
      .filter((r) => r.runDay >= from && r.runDay <= to)
      .sort((a, b) => a.runDay.localeCompare(b.runDay))
      .map((r) => ({ ...r, sitemapUrls: r.sitemapUrls ? [...r.sitemapUrls] : null, errors: [...r.errors] }));
  }

  saveIndexStatuses(rows: IndexStatusRecord[]): Promise<void> {
    return this.mutex.run(() => {
      for (const r of rows) this.indexStatuses.set(`${r.url}\u0000${r.checkedDay}`, { ...r });
    });
  }

  async latestIndexStatuses(asOfDay: string): Promise<IndexStatusRecord[]> {
    const latest = new Map<string, IndexStatusRecord>();
    for (const r of this.indexStatuses.values()) {
      if (r.checkedDay > asOfDay) continue;
      const cur = latest.get(r.url);
      if (!cur || cur.checkedDay < r.checkedDay) latest.set(r.url, r);
    }
    return [...latest.values()].sort((a, b) => a.url.localeCompare(b.url)).map((r) => ({ ...r }));
  }

  async close(): Promise<void> {}
}

/** Same key (kind, country, key) twice in one write keeps the first, as the primary key would reject the second. */
function dedupeTop(rows: SearchTopRow[]): SearchTopRow[] {
  const seen = new Map<string, SearchTopRow>();
  for (const r of rows) if (!seen.has(`${r.kind}\u0000${r.country}\u0000${r.key}`)) seen.set(`${r.kind}\u0000${r.country}\u0000${r.key}`, { ...r });
  return [...seen.values()];
}
