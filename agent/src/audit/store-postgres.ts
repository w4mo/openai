/** Postgres AuditStore (migrations 007 and 008), on the core store's pool. */
import type pg from "pg";
import type {
  AuditRecord,
  AuditStore,
  DeploymentPatch,
  DeploymentRecord,
  FindingRecord,
  FindingStatus,
  GateResultRecord,
  NewDeployment,
  NewFinding,
  NewGateResult,
} from "./store.js";
import { ACTIVE_DEPLOY_PHASES } from "./store.js";

type Row = Record<string, unknown>;
const date = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(v as string));
const json = (v: unknown): string => JSON.stringify(v ?? null);

const toAudit = (r: Row): AuditRecord => ({
  id: String(r.id),
  startedAt: new Date(r.started_at as string),
  finishedAt: date(r.finished_at),
  status: r.status as AuditRecord["status"],
  dryRun: Boolean(r.dry_run),
  baseCommit: (r.base_commit as string | null) ?? null,
  headCommit: (r.head_commit as string | null) ?? null,
  runIds: (r.run_ids as string[] | null) ?? [],
  summary: r.summary ?? null,
  error: (r.error as string | null) ?? null,
});

const toFinding = (r: Row): FindingRecord => ({
  id: Number(r.id),
  auditId: String(r.audit_id),
  key: String(r.key),
  source: r.source as FindingRecord["source"],
  category: String(r.category),
  priority: r.priority as FindingRecord["priority"],
  title: String(r.title),
  detail: String(r.detail ?? ""),
  evidence: (r.evidence as string[] | null) ?? [],
  pages: (r.pages as string[] | null) ?? [],
  fixable: Boolean(r.fixable),
  status: r.status as FindingStatus,
  createdAt: new Date(r.created_at as string),
});

const toGate = (r: Row): GateResultRecord => ({
  id: Number(r.id),
  auditId: String(r.audit_id),
  baseCommit: String(r.base_commit),
  headCommit: String(r.head_commit),
  status: r.status as GateResultRecord["status"],
  failedStep: (r.failed_step as string | null) ?? null,
  steps: (r.steps as GateResultRecord["steps"]) ?? [],
  diffSummary: r.diff_summary ?? null,
  comparison: r.comparison ?? null,
  logDir: (r.log_dir as string | null) ?? null,
  createdAt: new Date(r.created_at as string),
});

const toDeployment = (r: Row): DeploymentRecord => ({
  id: Number(r.id),
  auditId: String(r.audit_id),
  runId: (r.run_id as string | null) ?? null,
  baseCommit: String(r.base_commit),
  commit: String(r.commit),
  phase: r.phase as DeploymentRecord["phase"],
  revertCommit: (r.revert_commit as string | null) ?? null,
  liveBefore: (r.live_before as string | null) ?? null,
  preSitemap: (r.pre_sitemap as string[] | null) ?? [],
  health: (r.health as Record<string, unknown> | null) ?? {},
  error: (r.error as string | null) ?? null,
  notifications: (r.notifications as DeploymentRecord["notifications"] | null) ?? {},
  createdAt: new Date(r.created_at as string),
  updatedAt: new Date(r.updated_at as string),
});

export class PostgresAuditStore implements AuditStore {
  constructor(private readonly pool: pg.Pool) {}

  async createAudit(a: { id: string; dryRun: boolean; now: Date }): Promise<AuditRecord> {
    const r = await this.pool.query("insert into audits (id, started_at, status, dry_run) values ($1, $2, 'running', $3) returning *", [a.id, a.now, a.dryRun]);
    return toAudit(r.rows[0] as Row);
  }

  async updateAudit(id: string, patch: Parameters<AuditStore["updateAudit"]>[1]): Promise<void> {
    const cols: Record<string, unknown> = {
      status: patch.status,
      finished_at: patch.finishedAt,
      base_commit: patch.baseCommit,
      head_commit: patch.headCommit,
      run_ids: patch.runIds,
      summary: patch.summary === undefined ? undefined : json(patch.summary),
      error: patch.error,
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (set.length === 0) return;
    const r = await this.pool.query(`update audits set ${set.map(([k], i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [id, ...set.map(([, v]) => v)]);
    if (r.rowCount === 0) throw new Error(`no audit ${id}`);
  }

  async getAudit(id: string): Promise<AuditRecord | null> {
    const r = await this.pool.query("select * from audits where id = $1", [id]);
    return r.rows[0] ? toAudit(r.rows[0] as Row) : null;
  }

  async auditsBetween(from: Date, to: Date): Promise<AuditRecord[]> {
    const r = await this.pool.query("select * from audits where started_at >= $1 and started_at < $2 order by started_at, id", [from, to]);
    return r.rows.map((x) => toAudit(x as Row));
  }

  async addFindings(auditId: string, findings: readonly NewFinding[], now: Date): Promise<FindingRecord[]> {
    const out: FindingRecord[] = [];
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      for (const f of findings) {
        const r = await client.query(
          `insert into audit_findings (audit_id, key, source, category, priority, title, detail, evidence, pages, fixable, status, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning *`,
          [auditId, f.key, f.source, f.category, f.priority, f.title, f.detail, json(f.evidence), f.pages, f.fixable, f.status, now],
        );
        out.push(toFinding(r.rows[0] as Row));
      }
      await client.query("commit");
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    return out;
  }

  async setFindingStatus(ids: readonly number[], status: FindingStatus): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query("update audit_findings set status = $2 where id = any($1::bigint[])", [ids, status]);
  }

  async findingsFor(auditId: string): Promise<FindingRecord[]> {
    const r = await this.pool.query("select * from audit_findings where audit_id = $1 order by id", [auditId]);
    return r.rows.map((x) => toFinding(x as Row));
  }

  async recordGateResult(g: NewGateResult, now: Date): Promise<GateResultRecord> {
    const r = await this.pool.query(
      `insert into audit_gate_results (audit_id, base_commit, head_commit, status, failed_step, steps, diff_summary, comparison, log_dir, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [g.auditId, g.baseCommit, g.headCommit, g.status, g.failedStep, json(g.steps), json(g.diffSummary), json(g.comparison), g.logDir, now],
    );
    return toGate(r.rows[0] as Row);
  }

  async gateResultsFor(auditId: string): Promise<GateResultRecord[]> {
    const r = await this.pool.query("select * from audit_gate_results where audit_id = $1 order by id", [auditId]);
    return r.rows.map((x) => toGate(x as Row));
  }

  async passedGateResult(headCommit: string, baseCommit: string): Promise<GateResultRecord | null> {
    const r = await this.pool.query("select * from audit_gate_results where head_commit = $1 and base_commit = $2 and status = 'passed' order by id desc limit 1", [headCommit, baseCommit]);
    return r.rows[0] ? toGate(r.rows[0] as Row) : null;
  }

  async createDeployment(d: NewDeployment, now: Date): Promise<DeploymentRecord> {
    const r = await this.pool.query(
      `insert into audit_deployments (audit_id, run_id, base_commit, commit, phase, live_before, pre_sitemap, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning *`,
      [d.auditId, d.runId, d.baseCommit, d.commit, d.phase, d.liveBefore, json(d.preSitemap), now],
    );
    return toDeployment(r.rows[0] as Row);
  }

  async updateDeployment(id: number, patch: DeploymentPatch, now: Date): Promise<DeploymentRecord> {
    const cols: Record<string, unknown> = {
      phase: patch.phase,
      revert_commit: patch.revertCommit,
      health: patch.health === undefined ? undefined : json(patch.health),
      error: patch.error,
      commit: patch.commit,
      live_before: patch.liveBefore,
      pre_sitemap: patch.preSitemap === undefined ? undefined : json(patch.preSitemap),
      notifications: patch.notifications === undefined ? undefined : json(patch.notifications),
    };
    const set = Object.entries(cols).filter(([, v]) => v !== undefined);
    const r = await this.pool.query(
      `update audit_deployments set ${[...set.map(([k], i) => `${k} = $${i + 3}`), "updated_at = $2"].join(", ")} where id = $1 returning *`,
      [id, now, ...set.map(([, v]) => v)],
    );
    if (!r.rows[0]) throw new Error(`no deployment ${id}`);
    return toDeployment(r.rows[0] as Row);
  }

  async getDeployment(id: number): Promise<DeploymentRecord | null> {
    const r = await this.pool.query("select * from audit_deployments where id = $1", [id]);
    return r.rows[0] ? toDeployment(r.rows[0] as Row) : null;
  }

  async activeDeployments(): Promise<DeploymentRecord[]> {
    const r = await this.pool.query("select * from audit_deployments where phase = any($1::text[]) order by id", [ACTIVE_DEPLOY_PHASES]);
    return r.rows.map((x) => toDeployment(x as Row));
  }

  async pendingNotifications(): Promise<DeploymentRecord[]> {
    const r = await this.pool.query("select * from audit_deployments where exists (select 1 from jsonb_each(notifications) n where n.value->>'status' = 'due') order by id");
    return r.rows.map((x) => toDeployment(x as Row));
  }

  async deploymentsFor(auditId: string): Promise<DeploymentRecord[]> {
    const r = await this.pool.query("select * from audit_deployments where audit_id = $1 order by id", [auditId]);
    return r.rows.map((x) => toDeployment(x as Row));
  }
}
