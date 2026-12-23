/**
 * Persistence for the scout beyond the core Store: registry metadata and fetch state per
 * source (source_state), per-attempt check detail (columns on source_checks) and topic
 * evidence (topic_evidence). Two implementations with one contract (test/sources.state.test.ts):
 * Postgres (migration 004) and in-memory. The core Store keeps owning sources, source_checks
 * pass/fail, source_items and topics_queue, so reports read them unchanged.
 */
import type pg from "pg";
import { MemoryStore } from "../store/memory.js";
import { PostgresStore } from "../store/postgres.js";
import type { Store } from "../store/types.js";
import type { CheckDetail, FetchMethod, PendingChange, Priority, SourceKind } from "./types.js";

export type DisabledReason = "operator" | "removed";

export interface SourceMeta {
  sourceId: number;
  registryId: string;
  company: string;
  category: SourceKind;
  method: FetchMethod;
  priority: Priority;
  frequency: string;
  notes: string;
  inRegistry: boolean;
  disabledReason: DisabledReason | null;
  etag: string | null;
  lastModified: string | null;
  lastHash: string | null;
  lastText: string | null;
  lastFinalUrl: string | null;
  nextCheckAt: Date | null;
  pending: PendingChange | null;
}

/** Fields the registry sync owns. */
export type RegistryFields = Pick<SourceMeta, "registryId" | "company" | "category" | "method" | "priority" | "frequency" | "notes" | "inRegistry">;

/** Fields a scan owns. Undefined means unchanged; null clears. */
export type FetchStatePatch = Partial<Pick<SourceMeta, "etag" | "lastModified" | "lastHash" | "lastText" | "lastFinalUrl" | "nextCheckAt" | "pending" | "disabledReason">>;

export interface Evidence {
  topicId: number;
  factHash: string;
  statement: string;
  quote: string;
  sourceUrl: string;
  sourceId: number | null;
  observedAt: Date;
  /** YYYY-MM-DD the source states for the fact, if any. */
  effectiveDate?: string | null;
}

export interface CheckDetailRow extends CheckDetail {
  sourceId: number;
  checkedAt: Date;
  error: string | null;
}

export interface SourceStateStore {
  upsertMeta(sourceId: number, fields: RegistryFields): Promise<void>;
  getMeta(sourceId: number): Promise<SourceMeta | null>;
  listMeta(): Promise<SourceMeta[]>;
  patchFetchState(sourceId: number, patch: FetchStatePatch): Promise<void>;
  /** Attaches detail to the check row written at exactly this time by Store.recordSourceCheck. */
  recordCheckDetail(sourceId: number, checkedAt: Date, detail: CheckDetail, error: string | null): Promise<void>;
  recentChecks(sourceId: number, limit: number): Promise<CheckDetailRow[]>;
  /** Adds evidence; returns false when the topic already has that fact (same hash). */
  addEvidence(e: Evidence): Promise<boolean>;
  evidenceFor(topicId: number): Promise<Evidence[]>;
}

const memoryStates = new WeakMap<object, MemorySourceState>();

/** The scout state store belonging to a core Store. Only the two shipped Store classes are supported. */
export function sourceStateFor(store: Store): SourceStateStore {
  if (store instanceof PostgresStore) {
    let s = pgStates.get(store);
    if (!s) pgStates.set(store, (s = new PgSourceState(store.rawPool)));
    return s;
  }
  if (store instanceof MemoryStore) {
    let s = memoryStates.get(store);
    if (!s) memoryStates.set(store, (s = new MemorySourceState()));
    return s;
  }
  throw new Error("sourceStateFor: unsupported Store implementation");
}
const pgStates = new WeakMap<object, PgSourceState>();

export class MemorySourceState implements SourceStateStore {
  private readonly meta = new Map<number, SourceMeta>();
  private readonly details: CheckDetailRow[] = [];
  private readonly evidence: Evidence[] = [];

  async upsertMeta(sourceId: number, f: RegistryFields): Promise<void> {
    const cur = this.meta.get(sourceId);
    this.meta.set(sourceId, {
      etag: null,
      lastModified: null,
      lastHash: null,
      lastText: null,
      lastFinalUrl: null,
      nextCheckAt: null,
      pending: null,
      disabledReason: null,
      ...cur,
      sourceId,
      ...f,
    });
  }
  async getMeta(sourceId: number): Promise<SourceMeta | null> {
    const m = this.meta.get(sourceId);
    return m ? { ...m } : null;
  }
  async listMeta(): Promise<SourceMeta[]> {
    return [...this.meta.values()].map((m) => ({ ...m }));
  }
  async patchFetchState(sourceId: number, patch: FetchStatePatch): Promise<void> {
    const m = this.meta.get(sourceId);
    if (!m) throw new Error(`no source_state for source ${sourceId}`);
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (m as unknown as Record<string, unknown>)[k] = v;
  }
  async recordCheckDetail(sourceId: number, checkedAt: Date, detail: CheckDetail, error: string | null): Promise<void> {
    this.details.push({ ...detail, sourceId, checkedAt, error });
  }
  async recentChecks(sourceId: number, limit: number): Promise<CheckDetailRow[]> {
    return this.details
      .filter((d) => d.sourceId === sourceId)
      .sort((a, b) => b.checkedAt.getTime() - a.checkedAt.getTime())
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }
  async addEvidence(e: Evidence): Promise<boolean> {
    if (this.evidence.some((x) => x.topicId === e.topicId && x.factHash === e.factHash)) return false;
    this.evidence.push({ ...e, effectiveDate: e.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(e.effectiveDate) ? e.effectiveDate : null });
    return true;
  }
  async evidenceFor(topicId: number): Promise<Evidence[]> {
    return this.evidence.filter((e) => e.topicId === topicId).map((e) => ({ ...e }));
  }
}

type Row = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === "string" ? Number(v) : (v as number));
const nn = <T>(v: T | null | undefined): T | null => (v === undefined ? null : v);

function toMeta(r: Row): SourceMeta {
  return {
    sourceId: num(r.source_id),
    registryId: String(r.registry_id),
    company: String(r.company),
    category: r.category as SourceKind,
    method: r.method as FetchMethod,
    priority: r.priority as Priority,
    frequency: String(r.frequency),
    notes: String(r.notes ?? ""),
    inRegistry: Boolean(r.in_registry),
    disabledReason: nn(r.disabled_reason as DisabledReason | null),
    etag: nn(r.etag as string | null),
    lastModified: nn(r.last_modified as string | null),
    lastHash: nn(r.last_hash as string | null),
    lastText: nn(r.last_text as string | null),
    lastFinalUrl: nn(r.last_final_url as string | null),
    nextCheckAt: r.next_check_at ? new Date(r.next_check_at as string) : null,
    pending: nn(r.pending as PendingChange | null),
  };
}

export class PgSourceState implements SourceStateStore {
  constructor(private readonly pool: pg.Pool) {}

  async upsertMeta(sourceId: number, f: RegistryFields): Promise<void> {
    await this.pool.query(
      `insert into source_state (source_id, registry_id, company, category, method, priority, frequency, notes, in_registry)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (source_id) do update set registry_id = excluded.registry_id, company = excluded.company, category = excluded.category,
         method = excluded.method, priority = excluded.priority, frequency = excluded.frequency, notes = excluded.notes, in_registry = excluded.in_registry`,
      [sourceId, f.registryId, f.company, f.category, f.method, f.priority, f.frequency, f.notes, f.inRegistry],
    );
  }
  async getMeta(sourceId: number): Promise<SourceMeta | null> {
    const r = (await this.pool.query("select * from source_state where source_id = $1", [sourceId])).rows[0] as Row | undefined;
    return r ? toMeta(r) : null;
  }
  async listMeta(): Promise<SourceMeta[]> {
    return ((await this.pool.query("select * from source_state order by source_id")).rows as Row[]).map(toMeta);
  }
  async patchFetchState(sourceId: number, patch: FetchStatePatch): Promise<void> {
    const cols: Record<keyof FetchStatePatch, string> = {
      etag: "etag",
      lastModified: "last_modified",
      lastHash: "last_hash",
      lastText: "last_text",
      lastFinalUrl: "last_final_url",
      nextCheckAt: "next_check_at",
      pending: "pending",
      disabledReason: "disabled_reason",
    };
    const sets: string[] = [];
    const values: unknown[] = [sourceId];
    for (const [k, v] of Object.entries(patch) as Array<[keyof FetchStatePatch, unknown]>) {
      if (v === undefined) continue;
      values.push(k === "pending" && v !== null ? JSON.stringify(v) : v);
      sets.push(`${cols[k]} = $${values.length}${k === "pending" ? "::jsonb" : ""}`);
    }
    if (sets.length === 0) return;
    const r = await this.pool.query(`update source_state set ${sets.join(", ")} where source_id = $1`, values);
    if (!r.rowCount) throw new Error(`no source_state for source ${sourceId}`);
  }
  async recordCheckDetail(sourceId: number, checkedAt: Date, d: CheckDetail, _error: string | null): Promise<void> {
    await this.pool.query(
      `update source_checks set outcome = $3, http_status = $4, bytes = $5, duration_ms = $6, changed = $7
       where id = (select max(id) from source_checks where source_id = $1 and checked_at = $2)`,
      [sourceId, checkedAt, d.failure ? `${d.outcome}:${d.failure}` : d.outcome, d.httpStatus, d.bytes, d.durationMs, d.changed],
    );
  }
  async recentChecks(sourceId: number, limit: number): Promise<CheckDetailRow[]> {
    const rows = (await this.pool.query("select * from source_checks where source_id = $1 order by checked_at desc, id desc limit $2", [sourceId, limit])).rows as Row[];
    return rows.map((r) => {
      const [outcome, failure] = String(r.outcome ?? (r.ok ? "unchanged" : "failed")).split(":");
      return {
        sourceId,
        checkedAt: new Date(r.checked_at as string),
        error: nn(r.error as string | null),
        outcome: outcome as CheckDetail["outcome"],
        failure: (failure ?? null) as CheckDetail["failure"],
        httpStatus: r.http_status === null ? null : num(r.http_status),
        bytes: r.bytes === null ? null : num(r.bytes),
        durationMs: r.duration_ms === null ? 0 : num(r.duration_ms),
        changed: Boolean(r.changed),
      };
    });
  }
  async addEvidence(e: Evidence): Promise<boolean> {
    const r = await this.pool.query(
      `insert into topic_evidence (topic_id, fact_hash, statement, quote, source_url, source_id, observed_at, effective_date)
       values ($1, $2, $3, $4, $5, $6, $7, $8::date) on conflict (topic_id, fact_hash) do nothing`,
      [e.topicId, e.factHash, e.statement, e.quote, e.sourceUrl, e.sourceId, e.observedAt, e.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(e.effectiveDate) ? e.effectiveDate : null],
    );
    return (r.rowCount ?? 0) > 0;
  }
  async evidenceFor(topicId: number): Promise<Evidence[]> {
    const rows = (await this.pool.query("select * from topic_evidence where topic_id = $1 order by id", [topicId])).rows as Row[];
    return rows.map((r) => ({
      topicId,
      factHash: String(r.fact_hash),
      statement: String(r.statement),
      quote: String(r.quote),
      sourceUrl: String(r.source_url),
      sourceId: r.source_id === null ? null : num(r.source_id),
      observedAt: new Date(r.observed_at as string),
      effectiveDate: r.effective_date === null || r.effective_date === undefined ? null : isoDay(r.effective_date),
    }));
  }
}

/** A `date` column as YYYY-MM-DD (pg returns a local-midnight Date for date columns). */
function isoDay(v: unknown): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).slice(0, 10);
}
