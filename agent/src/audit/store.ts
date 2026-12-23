/**
 * Audit persistence: audit runs, findings, code gate results and the deployment state of a
 * merged auditor change. Kept apart from the core Store (one interface per concern; the
 * Postgres implementation shares the core store's pool). Two implementations behave the same;
 * test/audit-store.contract.ts runs one suite against both.
 */
export type AuditStatus = "running" | "completed" | "failed" | "refused";
export type FindingSource = "checker" | "content_gate" | "site_scan" | "search" | "model" | "gate";
export type Priority = "P0" | "P1" | "P2" | "P3";
export type FindingStatus = "open" | "proposed" | "suggested" | "gate_failed" | "merged" | "reverted" | "reported" | "routed_to_content";

export interface AuditRecord {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  status: AuditStatus;
  dryRun: boolean;
  baseCommit: string | null;
  headCommit: string | null;
  runIds: string[];
  summary: unknown;
  error: string | null;
}

export interface NewFinding {
  key: string;
  source: FindingSource;
  category: string;
  priority: Priority;
  title: string;
  detail: string;
  evidence: string[];
  pages: string[];
  fixable: boolean;
  status: FindingStatus;
}

export interface FindingRecord extends NewFinding {
  id: number;
  auditId: string;
  createdAt: Date;
}

export interface GateStepRecord {
  name: string;
  status: "passed" | "failed" | "skipped" | "timeout";
  durationMs: number;
  exitCode: number | null;
  logPath: string | null;
  /** Redacted tail of the output. */
  tail: string;
}

export interface NewGateResult {
  auditId: string;
  baseCommit: string;
  headCommit: string;
  status: "passed" | "failed" | "error";
  failedStep: string | null;
  steps: GateStepRecord[];
  diffSummary: unknown;
  comparison: unknown;
  logDir: string | null;
}

export interface GateResultRecord extends NewGateResult {
  id: number;
  createdAt: Date;
}

/**
 * Deployment phases of one auditor merge. Active (resumed after a restart): pushing (written
 * BEFORE the push, write-ahead: a restart compares the remote head), merged, reverting,
 * revert_pushed. Final: healthy, revert_live_ok, revert_live_unhealthy, revert_failed,
 * aborted_unhealthy_before, aborted_no_marker, push_failed.
 */
export type DeployPhase =
  | "pre_check"
  | "pushing"
  | "merged"
  | "healthy"
  | "reverting"
  | "revert_pushed"
  | "revert_live_ok"
  | "revert_live_unhealthy"
  | "revert_failed"
  | "aborted_unhealthy_before"
  | "aborted_no_marker"
  | "push_failed";

export const ACTIVE_DEPLOY_PHASES: readonly DeployPhase[] = ["pushing", "merged", "reverting", "revert_pushed"];

/**
 * One notification of a deployment's incident, in its outbox: written as "due" (with the event)
 * in the same write as the phase that calls for it, sent, then marked "sent". A restart sends
 * every "due" one; a "sent" one is never sent again.
 */
export interface DeployNotification {
  status: "due" | "sent";
  event: Record<string, unknown> & { type: string };
}

export interface NewDeployment {
  auditId: string;
  runId: string | null;
  baseCommit: string;
  commit: string;
  phase: DeployPhase;
  liveBefore: string | null;
  preSitemap: string[];
}

export interface DeploymentRecord extends NewDeployment {
  id: number;
  revertCommit: string | null;
  health: Record<string, unknown>;
  error: string | null;
  /** Notification outbox, by incident key (DeployNotification). */
  notifications: Record<string, DeployNotification>;
  createdAt: Date;
  updatedAt: Date;
}

export type DeploymentPatch = Partial<Pick<DeploymentRecord, "phase" | "revertCommit" | "health" | "error" | "commit" | "liveBefore" | "preSitemap" | "notifications">>;

export interface AuditStore {
  createAudit(a: { id: string; dryRun: boolean; now: Date }): Promise<AuditRecord>;
  updateAudit(id: string, patch: Partial<Pick<AuditRecord, "status" | "finishedAt" | "baseCommit" | "headCommit" | "runIds" | "summary" | "error">>): Promise<void>;
  getAudit(id: string): Promise<AuditRecord | null>;
  /** Audits started in [from, to), oldest first. */
  auditsBetween(from: Date, to: Date): Promise<AuditRecord[]>;

  addFindings(auditId: string, findings: readonly NewFinding[], now: Date): Promise<FindingRecord[]>;
  setFindingStatus(ids: readonly number[], status: FindingStatus): Promise<void>;
  findingsFor(auditId: string): Promise<FindingRecord[]>;

  recordGateResult(r: NewGateResult, now: Date): Promise<GateResultRecord>;
  gateResultsFor(auditId: string): Promise<GateResultRecord[]>;
  /** The latest PASSED gate result for exactly this head commit on exactly this base, or null. */
  passedGateResult(headCommit: string, baseCommit: string): Promise<GateResultRecord | null>;

  createDeployment(d: NewDeployment, now: Date): Promise<DeploymentRecord>;
  updateDeployment(id: number, patch: DeploymentPatch, now: Date): Promise<DeploymentRecord>;
  getDeployment(id: number): Promise<DeploymentRecord | null>;
  /** Deployments in an active phase (the restart resumes them), oldest first. */
  activeDeployments(): Promise<DeploymentRecord[]>;
  /** Deployments (any phase) with a notification still "due", oldest first. */
  pendingNotifications(): Promise<DeploymentRecord[]>;
  deploymentsFor(auditId: string): Promise<DeploymentRecord[]>;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const copy = (d: DeploymentRecord): DeploymentRecord => ({ ...d, health: clone(d.health), preSitemap: [...d.preSitemap], notifications: clone(d.notifications) });

export class MemoryAuditStore implements AuditStore {
  private audits = new Map<string, AuditRecord>();
  private findings: FindingRecord[] = [];
  private gates: GateResultRecord[] = [];
  private deployments: DeploymentRecord[] = [];

  async createAudit(a: { id: string; dryRun: boolean; now: Date }): Promise<AuditRecord> {
    if (this.audits.has(a.id)) throw new Error(`audit ${a.id} exists`);
    const r: AuditRecord = { id: a.id, startedAt: a.now, finishedAt: null, status: "running", dryRun: a.dryRun, baseCommit: null, headCommit: null, runIds: [], summary: null, error: null };
    this.audits.set(a.id, r);
    return { ...r };
  }
  async updateAudit(id: string, patch: Parameters<AuditStore["updateAudit"]>[1]): Promise<void> {
    const r = this.audits.get(id);
    if (!r) throw new Error(`no audit ${id}`);
    Object.assign(r, clone(patch), patch.finishedAt ? { finishedAt: patch.finishedAt } : {});
  }
  async getAudit(id: string): Promise<AuditRecord | null> {
    const r = this.audits.get(id);
    return r ? { ...r, runIds: [...r.runIds], summary: clone(r.summary) } : null;
  }
  async auditsBetween(from: Date, to: Date): Promise<AuditRecord[]> {
    return [...this.audits.values()].filter((a) => a.startedAt >= from && a.startedAt < to).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map((a) => ({ ...a }));
  }

  async addFindings(auditId: string, findings: readonly NewFinding[], now: Date): Promise<FindingRecord[]> {
    if (!this.audits.has(auditId)) throw new Error(`no audit ${auditId}`);
    const start = this.findings.length;
    const out: FindingRecord[] = findings.map((f, i) => ({ ...clone(f), id: start + i + 1, auditId, createdAt: now }));
    this.findings.push(...out);
    return out.map((f) => ({ ...f, evidence: [...f.evidence], pages: [...f.pages] }));
  }
  async setFindingStatus(ids: readonly number[], status: FindingStatus): Promise<void> {
    for (const f of this.findings) if (ids.includes(f.id)) f.status = status;
  }
  async findingsFor(auditId: string): Promise<FindingRecord[]> {
    return this.findings.filter((f) => f.auditId === auditId).map((f) => ({ ...f, evidence: [...f.evidence], pages: [...f.pages] }));
  }

  async recordGateResult(r: NewGateResult, now: Date): Promise<GateResultRecord> {
    const rec = { ...clone(r), id: this.gates.length + 1, createdAt: now };
    this.gates.push(rec);
    return { ...rec };
  }
  async gateResultsFor(auditId: string): Promise<GateResultRecord[]> {
    return this.gates.filter((g) => g.auditId === auditId).map((g) => ({ ...g }));
  }
  async passedGateResult(headCommit: string, baseCommit: string): Promise<GateResultRecord | null> {
    const g = this.gates.filter((x) => x.headCommit === headCommit && x.baseCommit === baseCommit && x.status === "passed").at(-1);
    return g ? { ...g } : null;
  }

  async createDeployment(d: NewDeployment, now: Date): Promise<DeploymentRecord> {
    const rec: DeploymentRecord = { ...clone(d), id: this.deployments.length + 1, revertCommit: null, health: {}, error: null, notifications: {}, createdAt: now, updatedAt: now };
    this.deployments.push(rec);
    return { ...rec };
  }
  async updateDeployment(id: number, patch: DeploymentPatch, now: Date): Promise<DeploymentRecord> {
    const d = this.deployments.find((x) => x.id === id);
    if (!d) throw new Error(`no deployment ${id}`);
    Object.assign(d, clone(patch), { updatedAt: now });
    return copy(d);
  }
  async getDeployment(id: number): Promise<DeploymentRecord | null> {
    const d = this.deployments.find((x) => x.id === id);
    return d ? copy(d) : null;
  }
  async activeDeployments(): Promise<DeploymentRecord[]> {
    return this.deployments.filter((d) => ACTIVE_DEPLOY_PHASES.includes(d.phase)).map(copy);
  }
  async pendingNotifications(): Promise<DeploymentRecord[]> {
    return this.deployments.filter((d) => Object.values(d.notifications).some((n) => n.status === "due")).map(copy);
  }
  async deploymentsFor(auditId: string): Promise<DeploymentRecord[]> {
    return this.deployments.filter((d) => d.auditId === auditId).map(copy);
  }
}
