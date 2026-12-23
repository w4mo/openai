/**
 * Postgres Store: a thin typed layer over `pg`. Budget changes lock the day and
 * month rows of budget_periods (always in the same order, so concurrent runs
 * cannot deadlock) and update the run, the totals and the ledger in one
 * transaction.
 */
import pg from "pg";
import { decideReservation, settleAmount, type BudgetPeriods, type PeriodTotals } from "../budget.js";
import type { RoleId } from "../roles/ids.js";
import type {
  AgentEvent,
  IndexStatusRecord,
  SearchDayRecord,
  SearchDayWrite,
  SearchRunRecord,
  SearchRunStatus,
  SearchTargetRow,
  SearchTopRow,
  Heartbeat,
  NewEvent,
  NewPost,
  NewSourceItem,
  NewVerification,
  PostRecord,
  PublishIntent,
  RefusalReason,
  RefusalRecord,
  ReserveRequest,
  ReserveResult,
  RunRecord,
  RunStatus,
  SettleRequest,
  SourceRecord,
  SourceCheckRecord,
  SpendSummary,
  StateTransition,
  StateTransitionKind,
  Store,
  SystemState,
  TopicRecord,
  TopicStatus,
  VerificationRecord,
  VerificationWithTopic,
} from "./types.js";
import { TOPIC_STATUSES } from "./types.js";
import { parseTopicDetails, type TopicDetails } from "../topics/details.js";

type Row = Record<string, unknown>;
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const date = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(v as string));
/** Token counts from a runtime are not trusted either: anything but a non-negative safe integer is stored as 0. */
const tokens = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);

const RUN_COLUMNS = `id, role, model, status, dry_run, started_at, finished_at, input_summary, outcome, error,
  input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, cost_micros, reserved_micros,
  budget_day::text as budget_day, budget_month, refusal_reason`;

function toRun(r: Row): RunRecord {
  return {
    id: String(r.id),
    role: r.role as RoleId,
    model: String(r.model),
    status: r.status as RunStatus,
    dryRun: Boolean(r.dry_run),
    startedAt: new Date(r.started_at as string),
    finishedAt: date(r.finished_at),
    inputSummary: String(r.input_summary ?? ""),
    outcome: r.outcome ?? null,
    error: (r.error as string | null) ?? null,
    usage: {
      inputTokens: num(r.input_tokens),
      outputTokens: num(r.output_tokens),
      cacheReadTokens: num(r.cache_read_tokens),
      cacheCreationTokens: num(r.cache_creation_tokens),
    },
    costMicros: num(r.cost_micros),
    reservedMicros: num(r.reserved_micros),
    period: { day: String(r.budget_day), month: String(r.budget_month) },
    refusalReason: (r.refusal_reason as RefusalReason | null) ?? null,
  };
}

function toSource(r: Row): SourceRecord {
  return {
    id: num(r.id),
    kind: r.kind as SourceRecord["kind"],
    url: String(r.url),
    name: String(r.name),
    enabled: Boolean(r.enabled),
    lastCheckedAt: date(r.last_checked_at),
    lastSuccessAt: date(r.last_success_at),
    consecutiveFailures: num(r.consecutive_failures),
    lastError: (r.last_error as string | null) ?? null,
  };
}

function toTopic(r: Row): TopicRecord {
  return {
    id: num(r.id),
    title: String(r.title),
    summary: (r.summary as string | null) ?? null,
    score: num(r.score),
    status: r.status as TopicStatus,
    dedupeKey: String(r.dedupe_key),
    sourceItemIds: ((r.source_item_ids as unknown[]) ?? []).map(num),
    claimedBy: (r.claimed_by as string | null) ?? null,
    claimedAt: date(r.claimed_at),
    attempts: num(r.attempts),
    createdAt: new Date(r.created_at as string),
    statusReason: (r.status_reason as string | null) ?? null,
    details: parseTopicDetails(r.details ?? null),
  };
}

function toEvent(r: Row): AgentEvent {
  return {
    id: num(r.id),
    runId: (r.run_id as string | null) ?? null,
    type: String(r.type),
    severity: r.severity as AgentEvent["severity"],
    message: String(r.message),
    details: r.details ?? null,
    createdAt: new Date(r.created_at as string),
  };
}

function toVerification(r: Row): VerificationRecord {
  return {
    runId: (r.run_id as string | null) ?? null,
    topicId: r.topic_id === null || r.topic_id === undefined ? null : num(r.topic_id),
    draftPath: String(r.draft_path),
    verdict: r.verdict as "approved" | "rejected",
    attempt: num(r.attempt),
    reasons: r.reasons as string[],
    contentHash: (r.content_hash as string | null) ?? null,
    createdAt: new Date(r.created_at as string),
  };
}

export class PostgresStore implements Store {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Every call is bounded: connecting (connectionTimeoutMillis), each statement on the
   * server (statement_timeout) and each query on the client (query_timeout, which also
   * covers a server that accepts the connection and then never answers).
   */
  static connect(
    connectionString: string,
    options: Partial<pg.PoolConfig> = {},
    timeouts: { connectTimeoutMs?: number; statementTimeoutMs?: number } = {},
  ): PostgresStore {
    const statement = timeouts.statementTimeoutMs ?? 60_000;
    const pool = new pg.Pool({
      connectionString,
      max: 10,
      connectionTimeoutMillis: timeouts.connectTimeoutMs ?? 5_000,
      statement_timeout: statement,
      query_timeout: statement + 5_000,
      idle_in_transaction_session_timeout: statement * 2,
      ...options,
    });
    // An idle client error must not crash the process; the next query reports it.
    pool.on("error", () => undefined);
    return new PostgresStore(pool);
  }

  get rawPool(): pg.Pool {
    return this.pool;
  }

  private async tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Locks (creating if needed) the day and month rows, in a fixed order. */
  private async lockPeriods(c: pg.PoolClient, period: BudgetPeriods): Promise<{ day: PeriodTotals; month: PeriodTotals }> {
    const keys = [`day:${period.day}`, `month:${period.month}`];
    await c.query("insert into budget_periods (period) values ($1), ($2) on conflict do nothing", keys);
    const rows = (
      await c.query("select period, spent_micros, reserved_micros from budget_periods where period = any($1) order by period for update", [keys])
    ).rows as Row[];
    const get = (k: string): PeriodTotals => {
      const r = rows.find((x) => x.period === k);
      return { spentMicros: num(r?.spent_micros), reservedMicros: num(r?.reserved_micros) };
    };
    return { day: get(keys[0]!), month: get(keys[1]!) };
  }

  async now(): Promise<Date> {
    const r = (await this.pool.query("select now() as now")).rows[0] as Row;
    return new Date(r.now as string);
  }

  async haltOnce(reason: string, now: Date): Promise<boolean> {
    return this.tx(async (c) => {
      const r = await c.query("update system_state set halted = true, halted_reason = $1, halted_at = $2, updated_at = now() where id = 1 and not halted", [reason, now]);
      if (!r.rowCount) return false;
      await c.query("insert into system_state_history (kind, reason, at) values ('halted', $1, $2)", [reason, now]);
      return true;
    });
  }

  async getSystemState(): Promise<SystemState> {
    const r = (await this.pool.query("select * from system_state where id = 1")).rows[0] as Row;
    return {
      halted: Boolean(r.halted),
      haltedReason: (r.halted_reason as string | null) ?? null,
      haltedAt: date(r.halted_at),
      codeChangesPaused: Boolean(r.code_changes_paused),
      codeChangesPausedReason: (r.code_changes_paused_reason as string | null) ?? null,
    };
  }

  async setHalted(halted: boolean, reason: string | null, now: Date): Promise<void> {
    await this.tx(async (c) => {
      await c.query("update system_state set halted = $1, halted_reason = $2, halted_at = $3, updated_at = now() where id = 1", [
        halted,
        halted ? reason : null,
        halted ? now : null,
      ]);
      await c.query("insert into system_state_history (kind, reason, at) values ($1, $2, $3)", [halted ? "halted" : "resumed", reason, now]);
    });
  }

  async setCodeChangesPaused(paused: boolean, reason: string | null, now: Date = new Date()): Promise<void> {
    await this.tx(async (c) => {
      await c.query("update system_state set code_changes_paused = $1, code_changes_paused_reason = $2, updated_at = now() where id = 1", [
        paused,
        paused ? reason : null,
      ]);
      await c.query("insert into system_state_history (kind, reason, at) values ($1, $2, $3)", [paused ? "code_paused" : "code_resumed", reason, now]);
    });
  }

  async stateHistory(before?: Date): Promise<StateTransition[]> {
    const rows = (
      await this.pool.query("select kind, reason, at from system_state_history where ($1::timestamptz is null or at < $1) order by at, id", [before ?? null])
    ).rows as Row[];
    return rows.map((r) => ({ kind: r.kind as StateTransitionKind, reason: (r.reason as string | null) ?? null, at: new Date(r.at as string) }));
  }

  async recordHeartbeat(name: string, owner: string, now: Date, details: unknown = null): Promise<void> {
    await this.pool.query(
      `insert into heartbeats (name, owner, at, details) values ($1, $2, $3, $4)
       on conflict (name) do update set owner = excluded.owner, at = excluded.at, details = excluded.details`,
      [name, owner, now, JSON.stringify(details ?? null)],
    );
  }

  async getHeartbeat(name: string): Promise<Heartbeat | null> {
    const r = (await this.pool.query("select * from heartbeats where name = $1", [name])).rows[0] as Row | undefined;
    return r ? { name: String(r.name), owner: String(r.owner), at: new Date(r.at as string), details: r.details ?? null } : null;
  }

  async reserveRun(req: ReserveRequest): Promise<ReserveResult> {
    return this.tx(async (c) => {
      const { day, month } = await this.lockPeriods(c, req.period);
      const decision = decideReservation(req.amountMicros, day, month, req.caps, req.dailyCapExempt);
      const row = (
        await c.query(
          `insert into runs (id, role, model, status, dry_run, started_at, finished_at, input_summary, error, reserved_micros, budget_day, budget_month, refusal_reason)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning ${RUN_COLUMNS}`,
          [
            req.runId,
            req.role,
            req.model,
            decision.ok ? "running" : "refused",
            req.dryRun,
            req.now,
            decision.ok ? null : req.now,
            req.inputSummary,
            decision.ok ? null : `refused: ${decision.reason}`,
            decision.ok ? req.amountMicros : 0,
            req.period.day,
            req.period.month,
            decision.ok ? null : decision.reason,
          ],
        )
      ).rows[0] as Row;
      if (!decision.ok) return { ok: false as const, reason: decision.reason, run: toRun(row) };
      await c.query(
        "update budget_periods set reserved_micros = reserved_micros + $1, updated_at = now() where period = any($2)",
        [req.amountMicros, [`day:${req.period.day}`, `month:${req.period.month}`]],
      );
      await c.query(
        "insert into spend_ledger (run_id, kind, amount_micros, budget_day, budget_month, created_at) values ($1, 'reserve', $2, $3, $4, $5)",
        [req.runId, req.amountMicros, req.period.day, req.period.month, req.now],
      );
      return { ok: true as const, run: toRun(row) };
    });
  }

  async recordRefusal(req: RefusalRecord): Promise<RunRecord> {
    const row = (
      await this.pool.query(
        `insert into runs (id, role, model, status, dry_run, started_at, finished_at, input_summary, error, reserved_micros, budget_day, budget_month, refusal_reason)
         values ($1, $2, $3, 'refused', $4, $5, $5, $6, $7, 0, $8, $9, $10) returning ${RUN_COLUMNS}`,
        [req.runId, req.role, req.model, req.dryRun, req.now, req.inputSummary, `refused: ${req.reason}`, req.period.day, req.period.month, req.reason],
      )
    ).rows[0] as Row;
    return toRun(row);
  }

  async settleRun(req: SettleRequest): Promise<SpendSummary> {
    return this.tx(async (c) => {
      const runRow = (await c.query(`select ${RUN_COLUMNS} from runs where id = $1`, [req.runId])).rows[0] as Row | undefined;
      if (!runRow) throw new Error(`unknown run ${req.runId}`);
      const run = toRun(runRow);
      // Lock the periods before re-reading the run, so two settlements of one run serialise.
      const locked = await this.lockPeriods(c, run.period);
      const current = (await c.query("select status, reserved_micros from runs where id = $1 for update", [req.runId])).rows[0] as Row;
      if (current.status !== "running") return locked;
      const reserved = num(current.reserved_micros);
      // Never trust the caller's number: NaN, infinite or negative costs are charged as the reservation.
      const cost = settleAmount(req.costMicros, reserved);
      req = { ...req, costMicros: cost };
      const keys = [`day:${run.period.day}`, `month:${run.period.month}`];
      await c.query(
        `update budget_periods set reserved_micros = reserved_micros - $1, spent_micros = spent_micros + $2, updated_at = now()
         where period = any($3)`,
        [reserved, req.costMicros, keys],
      );
      await c.query(
        `update runs set status = $2, finished_at = $3, cost_micros = $4, reserved_micros = 0, outcome = $5, error = $6,
           input_tokens = $7, output_tokens = $8, cache_read_tokens = $9, cache_creation_tokens = $10 where id = $1`,
        [
          req.runId,
          req.status,
          req.now,
          req.costMicros,
          JSON.stringify(req.outcome ?? null),
          req.error,
          tokens(req.usage.inputTokens),
          tokens(req.usage.outputTokens),
          tokens(req.usage.cacheReadTokens),
          tokens(req.usage.cacheCreationTokens),
        ],
      );
      await c.query(
        `insert into spend_ledger (run_id, kind, amount_micros, budget_day, budget_month, created_at)
         values ($1, 'release', $2, $4, $5, $6), ($1, 'spend', $3, $4, $5, $6)`,
        [req.runId, -reserved, req.costMicros, run.period.day, run.period.month, req.now],
      );
      return {
        day: { spentMicros: locked.day.spentMicros + req.costMicros, reservedMicros: locked.day.reservedMicros - reserved },
        month: { spentMicros: locked.month.spentMicros + req.costMicros, reservedMicros: locked.month.reservedMicros - reserved },
      };
    });
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const r = (await this.pool.query(`select ${RUN_COLUMNS} from runs where id = $1`, [id])).rows[0] as Row | undefined;
    return r ? toRun(r) : null;
  }

  async recentRuns(limit: number): Promise<RunRecord[]> {
    return ((await this.pool.query(`select ${RUN_COLUMNS} from runs order by started_at desc limit $1`, [limit])).rows as Row[]).map(toRun);
  }

  async runsBetween(from: Date, to: Date): Promise<RunRecord[]> {
    return (
      (await this.pool.query(`select ${RUN_COLUMNS} from runs where started_at >= $1 and started_at < $2 order by started_at, id`, [from, to])).rows as Row[]
    ).map(toRun);
  }

  async staleRuns(startedBefore: Date): Promise<RunRecord[]> {
    return (
      (await this.pool.query(`select ${RUN_COLUMNS} from runs where status = 'running' and started_at < $1`, [startedBefore])).rows as Row[]
    ).map(toRun);
  }

  async spend(period: BudgetPeriods): Promise<SpendSummary> {
    const rows = (
      await this.pool.query("select period, spent_micros, reserved_micros from budget_periods where period = any($1)", [
        [`day:${period.day}`, `month:${period.month}`],
      ])
    ).rows as Row[];
    const get = (k: string): PeriodTotals => {
      const r = rows.find((x) => x.period === k);
      return { spentMicros: num(r?.spent_micros), reservedMicros: num(r?.reserved_micros) };
    };
    return { day: get(`day:${period.day}`), month: get(`month:${period.month}`) };
  }

  async recordEvent(e: NewEvent): Promise<void> {
    await this.pool.query(
      "insert into events (run_id, type, severity, message, details, created_at) values ($1, $2, $3, $4, $5, $6)",
      [e.runId, e.type, e.severity, e.message, JSON.stringify(e.details ?? null), e.now],
    );
  }

  async recentEvents(limit: number, type?: string): Promise<AgentEvent[]> {
    const rows = (
      await this.pool.query(
        "select * from events where ($2::text is null or type = $2) order by created_at desc, id desc limit $1",
        [limit, type ?? null],
      )
    ).rows as Row[];
    return rows.map(toEvent);
  }

  async eventsBetween(from: Date, to: Date, types?: readonly string[]): Promise<AgentEvent[]> {
    const rows = (
      await this.pool.query(
        "select * from events where created_at >= $1 and created_at < $2 and ($3::text[] is null or type = any($3)) order by created_at, id",
        [from, to, types ? [...types] : null],
      )
    ).rows as Row[];
    return rows.map(toEvent);
  }

  async tryAcquireLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean> {
    const expires = new Date(now.getTime() + ttlMs);
    const r = await this.pool.query(
      `insert into locks (name, owner, expires_at) values ($1, $2, $3)
       on conflict (name) do update set owner = excluded.owner, expires_at = excluded.expires_at
       where locks.expires_at <= $4
       returning name`,
      [name, owner, expires, now],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async renewLock(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean> {
    const r = await this.pool.query("update locks set expires_at = $3 where name = $1 and owner = $2", [
      name,
      owner,
      new Date(now.getTime() + ttlMs),
    ]);
    return (r.rowCount ?? 0) > 0;
  }

  async releaseLock(name: string, owner: string): Promise<void> {
    await this.pool.query("delete from locks where name = $1 and owner = $2", [name, owner]);
  }

  async upsertSource(src: Pick<SourceRecord, "kind" | "url" | "name">): Promise<SourceRecord> {
    const r = await this.pool.query(
      `insert into sources (kind, url, name) values ($1, $2, $3)
       on conflict (url) do update set kind = excluded.kind, name = excluded.name returning *`,
      [src.kind, src.url, src.name],
    );
    return toSource(r.rows[0] as Row);
  }

  async listSources(): Promise<SourceRecord[]> {
    return ((await this.pool.query("select * from sources order by id")).rows as Row[]).map(toSource);
  }

  async setSourceEnabled(id: number, enabled: boolean): Promise<void> {
    const r = await this.pool.query("update sources set enabled = $2 where id = $1", [id, enabled]);
    if (!r.rowCount) throw new Error(`unknown source ${id}`);
  }

  async recordSourceCheck(sourceId: number, result: { ok: true } | { ok: false; error: string }, now: Date): Promise<SourceRecord> {
    return this.tx(async (c) => {
      const rec = await this.updateSourceCounters(c, sourceId, result, now);
      await c.query("insert into source_checks (source_id, ok, error, checked_at) values ($1, $2, $3, $4)", [sourceId, result.ok, result.ok ? null : result.error, now]);
      return rec;
    });
  }

  async sourceChecksBetween(from: Date, to: Date): Promise<SourceCheckRecord[]> {
    const rows = (await this.pool.query("select * from source_checks where checked_at >= $1 and checked_at < $2 order by checked_at, id", [from, to])).rows as Row[];
    return rows.map((r) => ({ sourceId: num(r.source_id), ok: Boolean(r.ok), error: (r.error as string | null) ?? null, checkedAt: new Date(r.checked_at as string) }));
  }

  async sourceFailureStreaks(): Promise<Array<{ sourceId: number; failingSince: Date; failures: number }>> {
    const rows = (
      await this.pool.query(
        `with last_ok as (
           select source_id, max(checked_at) as at from source_checks where ok group by source_id
         ), latest as (
           select distinct on (source_id) source_id, ok from source_checks order by source_id, checked_at desc, id desc
         )
         select c.source_id, min(c.checked_at) as since, count(*)::int as failures
         from source_checks c
         join latest l on l.source_id = c.source_id and not l.ok
         left join last_ok o on o.source_id = c.source_id
         where not c.ok and (o.at is null or c.checked_at > o.at)
         group by c.source_id
         order by c.source_id`,
      )
    ).rows as Row[];
    return rows.map((r) => ({ sourceId: num(r.source_id), failingSince: new Date(r.since as string), failures: num(r.failures) }));
  }

  private async updateSourceCounters(
    c: pg.PoolClient,
    sourceId: number,
    result: { ok: true } | { ok: false; error: string },
    now: Date,
  ): Promise<SourceRecord> {
    const r = result.ok
      ? await c.query(
          `update sources set last_checked_at = $2, last_success_at = $2, consecutive_failures = 0, last_error = null
           where id = $1 returning *`,
          [sourceId, now],
        )
      : await c.query(
          `update sources set last_checked_at = $2, consecutive_failures = consecutive_failures + 1, last_error = $3
           where id = $1 returning *`,
          [sourceId, now, result.error],
        );
    if (!r.rows[0]) throw new Error(`unknown source ${sourceId}`);
    return toSource(r.rows[0] as Row);
  }

  async addSourceItem(item: NewSourceItem): Promise<number | null> {
    const r = await this.pool.query(
      `insert into source_items (source_id, url, url_hash, content_hash, title, published_at, seen_at)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict (url_hash) do nothing returning id`,
      [item.sourceId, item.url, item.urlHash, item.contentHash, item.title, item.publishedAt, item.now],
    );
    return r.rows[0] ? num((r.rows[0] as Row).id) : null;
  }

  async countSourceItemsBetween(from: Date, to: Date): Promise<number> {
    const r = await this.pool.query("select count(*)::int as n from source_items where seen_at >= $1 and seen_at < $2", [from, to]);
    return num((r.rows[0] as Row).n);
  }

  async enqueueTopic(t: { title: string; summary: string | null; score: number; dedupeKey: string; sourceItemIds: number[]; now: Date; details?: TopicDetails | null }): Promise<TopicRecord | null> {
    const d = t.details ?? null;
    const r = await this.pool.query(
      `insert into topics_queue (title, summary, score, dedupe_key, source_item_ids, created_at, company, change_kind, details)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) on conflict (dedupe_key) do nothing returning *`,
      [t.title, t.summary, t.score, t.dedupeKey, t.sourceItemIds, t.now, d?.company ?? null, d?.changeKind ?? null, d ? JSON.stringify(d) : null],
    );
    return r.rows[0] ? toTopic(r.rows[0] as Row) : null;
  }

  async claimNextTopic(owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null> {
    const r = await this.pool.query(
      `update topics_queue set status = 'claimed', claimed_by = $1, claimed_at = $2, attempts = attempts + 1, updated_at = now()
       where id = (
         select id from topics_queue
         where status = 'queued' or (status = 'claimed' and claimed_at < $3)
         order by score desc, id
         limit 1 for update skip locked
       ) returning *`,
      [owner, now, staleBefore],
    );
    return r.rows[0] ? toTopic(r.rows[0] as Row) : null;
  }

  async claimTopic(id: number, owner: string, now: Date, staleBefore: Date): Promise<TopicRecord | null> {
    const r = await this.pool.query(
      `update topics_queue set status = 'claimed', claimed_by = $2, claimed_at = $3, attempts = attempts + 1, updated_at = now()
       where id = $1 and (status = 'queued' or (status = 'claimed' and claimed_at < $4))
       returning *`,
      [id, owner, now, staleBefore],
    );
    return r.rows[0] ? toTopic(r.rows[0] as Row) : null;
  }

  async setTopicStatus(id: number, status: TopicStatus, opts: { reason?: string | null; refundAttempt?: boolean } = {}): Promise<void> {
    const r = await this.pool.query(
      `update topics_queue set status = $2::text, status_reason = $3,
         claimed_by = case when $2::text = 'queued' then null else claimed_by end,
         claimed_at = case when $2::text = 'queued' then null else claimed_at end,
         attempts = case when $4::boolean then greatest(attempts - 1, 0) else attempts end,
         updated_at = now()
       where id = $1`,
      [id, status, opts.reason ?? null, opts.refundAttempt === true],
    );
    if (!r.rowCount) throw new Error(`unknown topic ${id}`);
  }

  async topicByDedupeKey(dedupeKey: string): Promise<TopicRecord | null> {
    const r = (await this.pool.query("select * from topics_queue where dedupe_key = $1", [dedupeKey])).rows[0] as Row | undefined;
    return r ? toTopic(r) : null;
  }

  async updateTopicContent(id: number, patch: { summary?: string | null; score?: number; sourceItemIds?: number[]; details?: TopicDetails | null }): Promise<void> {
    const d = patch.details ?? null;
    const r = await this.pool.query(
      `update topics_queue set summary = case when $2::boolean then $3 else summary end,
         score = coalesce($4, score), source_item_ids = coalesce($5::bigint[], source_item_ids),
         details = case when $6::boolean then $7::jsonb else details end,
         company = case when $6::boolean then $8 else company end,
         change_kind = case when $6::boolean then $9 else change_kind end,
         updated_at = now()
       where id = $1`,
      [id, patch.summary !== undefined, patch.summary ?? null, patch.score ?? null, patch.sourceItemIds ?? null, patch.details !== undefined, d ? JSON.stringify(d) : null, d?.company ?? null, d?.changeKind ?? null],
    );
    if (!r.rowCount) throw new Error(`unknown topic ${id}`);
  }

  async getTopic(id: number): Promise<TopicRecord | null> {
    const r = (await this.pool.query("select * from topics_queue where id = $1", [id])).rows[0] as Row | undefined;
    return r ? toTopic(r) : null;
  }

  async topicsCreatedBetween(from: Date, to: Date): Promise<TopicRecord[]> {
    return ((await this.pool.query("select * from topics_queue where created_at >= $1 and created_at < $2 order by created_at, id", [from, to])).rows as Row[]).map(toTopic);
  }

  async listTopics(status?: TopicStatus): Promise<TopicRecord[]> {
    return ((await this.pool.query("select * from topics_queue where ($1::text is null or status = $1) order by id", [status ?? null])).rows as Row[]).map(toTopic);
  }

  async topicCountsByStatus(): Promise<Record<TopicStatus, number>> {
    const out = Object.fromEntries(TOPIC_STATUSES.map((s) => [s, 0])) as Record<TopicStatus, number>;
    for (const r of (await this.pool.query("select status, count(*)::int as n from topics_queue group by status")).rows as Row[]) {
      out[r.status as TopicStatus] = num(r.n);
    }
    return out;
  }

  async recordVerification(v: NewVerification): Promise<void> {
    await this.pool.query(
      `insert into verifications (run_id, topic_id, draft_path, verdict, attempt, reasons, created_at, content_hash)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [v.runId, v.topicId, v.draftPath, v.verdict, v.attempt, JSON.stringify(v.reasons), v.now, v.contentHash ?? null],
    );
  }

  async recordPublishIntent(i: { runId: string; topicId: number | null; paths: string[]; now: Date }): Promise<void> {
    await this.pool.query(
      `insert into publish_intents (run_id, topic_id, paths, status, created_at) values ($1, $2, $3, 'pending', $4)
       on conflict (run_id) do update set topic_id = excluded.topic_id, paths = excluded.paths, status = 'pending', commit_sha = null, created_at = excluded.created_at, resolved_at = null`,
      [i.runId, i.topicId, JSON.stringify(i.paths), i.now],
    );
  }

  async pendingPublishIntents(): Promise<PublishIntent[]> {
    const rows = (await this.pool.query("select * from publish_intents where status = 'pending' order by created_at")).rows as Row[];
    return rows.map((r) => ({
      runId: String(r.run_id),
      topicId: r.topic_id === null || r.topic_id === undefined ? null : num(r.topic_id),
      paths: (r.paths as string[]) ?? [],
      status: r.status as PublishIntent["status"],
      commit: (r.commit_sha as string | null) ?? null,
      createdAt: new Date(r.created_at as string),
      resolvedAt: date(r.resolved_at),
    }));
  }

  async resolvePublishIntent(runId: string, status: "published" | "not_published", commit: string | null, now: Date): Promise<void> {
    await this.pool.query("update publish_intents set status = $2, commit_sha = $3, resolved_at = $4 where run_id = $1 and status = 'pending'", [runId, status, commit, now]);
  }

  async verificationsFor(draftPath: string): Promise<VerificationRecord[]> {
    const rows = (await this.pool.query("select * from verifications where draft_path = $1 order by id", [draftPath])).rows as Row[];
    return rows.map(toVerification);
  }

  async verificationsBetween(from: Date, to: Date): Promise<VerificationWithTopic[]> {
    const rows = (
      await this.pool.query(
        `select v.*, t.title as topic_title from verifications v left join topics_queue t on t.id = v.topic_id
         where v.created_at >= $1 and v.created_at < $2 order by v.created_at, v.id`,
        [from, to],
      )
    ).rows as Row[];
    return rows.map((r) => ({ ...toVerification(r), topicTitle: (r.topic_title as string | null) ?? null }));
  }

  async recordPost(p: NewPost): Promise<void> {
    await this.pool.query(
      `insert into posts (slug, language, type, status, path, run_id, topic_id, commit_sha, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [p.slug, p.language, p.type, p.status, p.path, p.runId, p.topicId, p.commit, p.now],
    );
  }

  async postsBetween(from: Date, to: Date): Promise<PostRecord[]> {
    const rows = (await this.pool.query("select * from posts where created_at >= $1 and created_at < $2 order by created_at, id", [from, to])).rows as Row[];
    return rows.map((r) => ({
      id: num(r.id),
      slug: String(r.slug),
      language: r.language as "en" | "tr",
      type: String(r.type),
      status: r.status as "drafted" | "published",
      path: String(r.path),
      runId: (r.run_id as string | null) ?? null,
      topicId: r.topic_id === null ? null : num(r.topic_id),
      commit: (r.commit_sha as string | null) ?? null,
      createdAt: new Date(r.created_at as string),
    }));
  }

  async saveSearchDay(d: SearchDayWrite): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      // Same-day writers are serialised on the day row, so two runs never interleave their delete+insert.
      await client.query("insert into search_days (day) values ($1) on conflict (day) do nothing", [d.day]);
      await client.query("select 1 from search_days where day = $1 for update", [d.day]);
      if (d.target) {
        await client.query("delete from search_target_daily where day = $1", [d.day]);
        for (const r of d.target) {
          await client.query(
            "insert into search_target_daily (day, country, query, clicks, impressions, ctr, position) values ($1,$2,$3,$4,$5,$6,$7) on conflict (day, country, query) do update set clicks = excluded.clicks, impressions = excluded.impressions, ctr = excluded.ctr, position = excluded.position",
            [d.day, r.country, r.query, r.clicks, r.impressions, r.ctr, r.position],
          );
        }
        await client.query("update search_days set target_fetched_at = $2 where day = $1", [d.day, d.now]);
      }
      for (const [kind, rows, column] of [
        ["query", d.topQueries, "queries_fetched_at"],
        ["page", d.topPages, "pages_fetched_at"],
      ] as const) {
        if (!rows) continue;
        await client.query("delete from search_top_daily where day = $1 and kind = $2", [d.day, kind]);
        for (const r of rows) {
          await client.query(
            "insert into search_top_daily (day, kind, country, key, rank, clicks, impressions, ctr, position) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (day, kind, country, key) do nothing",
            [d.day, kind, r.country, r.key, r.rank, r.clicks, r.impressions, r.ctr, r.position],
          );
        }
        await client.query(`update search_days set ${column} = $2 where day = $1`, [d.day, d.now]);
      }
      await client.query("commit");
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async searchDays(from: string, to: string): Promise<SearchDayRecord[]> {
    const q = async (sql: string) => (await this.pool.query(sql, [from, to])).rows as Row[];
    const [days, targets, tops] = await Promise.all([
      q("select to_char(day,'YYYY-MM-DD') as day, target_fetched_at, queries_fetched_at, pages_fetched_at from search_days where day between $1 and $2 order by day"),
      q("select to_char(day,'YYYY-MM-DD') as day, country, query, clicks, impressions, ctr, position from search_target_daily where day between $1 and $2 order by day, country, query"),
      q("select to_char(day,'YYYY-MM-DD') as day, kind, country, key, rank, clicks, impressions, ctr, position from search_top_daily where day between $1 and $2 order by day, kind desc, country, rank"),
    ]);
    const metrics = (r: Row) => ({ clicks: num(r.clicks), impressions: num(r.impressions), ctr: num(r.ctr), position: num(r.position) });
    return days.map((r) => {
      const day = String(r.day);
      return {
        day,
        target: targets.filter((t) => t.day === day).map((t): SearchTargetRow => ({ country: String(t.country), query: String(t.query), ...metrics(t) })),
        top: tops.filter((t) => t.day === day).map((t): SearchTopRow => ({ kind: t.kind as "query" | "page", country: String(t.country), key: String(t.key), rank: num(t.rank), ...metrics(t) })),
        targetFetchedAt: date(r.target_fetched_at),
        queriesFetchedAt: date(r.queries_fetched_at),
        pagesFetchedAt: date(r.pages_fetched_at),
      };
    });
  }

  async recordSearchRun(r: SearchRunRecord): Promise<void> {
    await this.pool.query(
      `insert into search_runs (run_day, status, reason, data_through, sitemap_size, inspected, errors, finished_at, sitemap_urls)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb)
       on conflict (run_day) do update set status = excluded.status, reason = excluded.reason, data_through = excluded.data_through,
         sitemap_size = excluded.sitemap_size, inspected = excluded.inspected, errors = excluded.errors, finished_at = excluded.finished_at,
         sitemap_urls = excluded.sitemap_urls`,
      [r.runDay, r.status, r.reason, r.dataThrough, r.sitemapSize, r.inspected, JSON.stringify(r.errors), r.finishedAt, r.sitemapUrls ? JSON.stringify(r.sitemapUrls) : null],
    );
  }

  async searchRuns(from: string, to: string): Promise<SearchRunRecord[]> {
    const rows = (
      await this.pool.query(
        "select to_char(run_day,'YYYY-MM-DD') as run_day, status, reason, to_char(data_through,'YYYY-MM-DD') as data_through, sitemap_size, sitemap_urls, inspected, errors, finished_at from search_runs where run_day between $1 and $2 order by run_day",
        [from, to],
      )
    ).rows as Row[];
    return rows.map((r) => ({
      runDay: String(r.run_day),
      status: r.status as SearchRunStatus,
      reason: (r.reason as string | null) ?? null,
      dataThrough: (r.data_through as string | null) ?? null,
      sitemapSize: r.sitemap_size === null ? null : num(r.sitemap_size),
      sitemapUrls: (r.sitemap_urls as string[] | null) ?? null,
      inspected: num(r.inspected),
      errors: r.errors as string[],
      finishedAt: new Date(r.finished_at as string),
    }));
  }

  async saveIndexStatuses(rows: IndexStatusRecord[]): Promise<void> {
    for (const r of rows) {
      await this.pool.query(
        `insert into search_index_status (url, checked_day, verdict, coverage_state, last_crawl_time, checked_at) values ($1,$2,$3,$4,$5,$6)
         on conflict (url, checked_day) do update set verdict = excluded.verdict, coverage_state = excluded.coverage_state, last_crawl_time = excluded.last_crawl_time, checked_at = excluded.checked_at`,
        [r.url, r.checkedDay, r.verdict, r.coverageState, r.lastCrawlTime, r.checkedAt],
      );
    }
  }

  async latestIndexStatuses(asOfDay: string): Promise<IndexStatusRecord[]> {
    const rows = (
      await this.pool.query(
        "select distinct on (url) url, to_char(checked_day,'YYYY-MM-DD') as checked_day, verdict, coverage_state, last_crawl_time, checked_at from search_index_status where checked_day <= $1 order by url, checked_day desc",
        [asOfDay],
      )
    ).rows as Row[];
    return rows.map((r) => ({
      url: String(r.url),
      checkedDay: String(r.checked_day),
      verdict: String(r.verdict),
      coverageState: String(r.coverage_state),
      lastCrawlTime: date(r.last_crawl_time),
      checkedAt: new Date(r.checked_at as string),
    }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
