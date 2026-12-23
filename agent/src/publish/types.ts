/** Publishing interfaces. The orchestrator publishes; the model never does. */

export type PublishStatus =
  | "published" // content committed and pushed, or code merged, pushed and healthy
  | "reverted" // code was merged, failed the health check and was reverted
  | "dry_run" // nothing was changed; wouldDo says what would have happened
  | "nothing_to_publish"
  | "refused" // a guard said no before anything was changed
  | "gate_failed" // content/build/test gate failed; tree restored
  | "failed"; // git or push failure; tree restored

export interface PublishResult {
  status: PublishStatus;
  /** Machine-readable reason for refused/failed/gate_failed/reverted. */
  reason?: string;
  message?: string;
  runId: string | null;
  /** Commit that now heads main (content commit, merge commit or revert commit). */
  commit?: string;
  /** For reverted: the revert commit; `commit` is then the merge that was reverted. */
  revertCommit?: string;
  branch?: string;
  paths?: string[];
  /** Dry run: the steps that would have been taken. */
  wouldDo?: string[];
}

export interface PublishOptions {
  runId: string;
  /** Number of sources cited by the post(s); recorded in the commit message. */
  sourcesCount?: number;
  dryRun?: boolean;
  /**
   * Content flow only: the topic's action is an entity-only update, so a change set of
   * entity files without any post is accepted (it still needs approving verdicts for the
   * exact content, the entity pre-check and the gate). Default false: no post, no publish.
   */
  entityOnly?: boolean;
  /**
   * Content flow only: the topic is a hub refresh, so a change set of hub overviews (plus
   * entity files) without any post is accepted. Hub changes are refused in every other
   * flow. They still need approving verdicts, the hub pre-check and the gate.
   */
  hubRefresh?: boolean;
}

export interface ReportPublishOptions {
  /** Repo-relative public summary paths written for this commit (reports/public/daily|monthly/*.md). */
  paths: readonly string[];
  /** Commit label, e.g. "daily 2026-12-21". */
  label: string;
  dryRun?: boolean;
}

export interface PublishStatusReport {
  halted: boolean;
  haltedReason: string | null;
  codeChangesPaused: boolean;
  codeChangesPausedReason: string | null;
  mode: "remote" | "local" | "off";
  recent: Array<{ at: Date; type: string; severity: string; runId: string | null; message: string }>;
}

export interface Publisher {
  /** Syncs the dedicated clone to origin/main and cleans it. Call before each run. */
  prepare(): Promise<{ synced: boolean; head: string | null }>;
  /** Writer flow: verified, succeeded, non-dry-run run -> commit and push to main. */
  publishContent(opts: PublishOptions): Promise<PublishResult>;
  /**
   * Report files written by the report job (no model involved): commit exactly the given
   * reports/ paths and push. Refuses anything else in the working tree. The caller holds
   * the workspace lock and has called prepare() before writing the files.
   */
  publishReports(opts: ReportPublishOptions): Promise<PublishResult>;
  /** New commit that undoes `sha` (never rewrites history), pushed to main. */
  revertCommit(sha: string, reason: string, opts?: { runId?: string | null; dryRun?: boolean }): Promise<PublishResult>;
  /**
   * Recovery: fetches and returns the commit on origin/main whose message carries
   * `Agent-Run: <runId>`, or null when there is none. Throws when the remote cannot be read
   * (the caller must then not assume either way).
   */
  findPublishedCommit(runId: string): Promise<string | null>;
  status(): Promise<PublishStatusReport>;
}

// Gates ---------------------------------------------------------------------

export interface GateSpec {
  name: string;
  /** Arguments for `npm`, run in web/. */
  npmArgs: readonly string[];
}

export interface GateResult {
  ok: boolean;
  failedGate?: string;
  /** Redacted tail of the failing gate's output. */
  output: string;
}

export interface GateRunner {
  run(gates: readonly GateSpec[]): Promise<GateResult>;
}

export const CONTENT_CHECK_GATE: GateSpec = { name: "content:check", npmArgs: ["run", "content:check"] };
export const BUILD_GATE: GateSpec = { name: "build", npmArgs: ["run", "build"] };

// Post-deploy health check (interface; real URLs come from config) -----------

export interface HealthTarget {
  url: string;
  expectedStatus: number;
  /** Text that must appear in the response body. */
  marker?: string;
}

export interface HealthSpec {
  targets: readonly HealthTarget[];
  /** Wait before the first attempt (deploy lag). */
  initialDelayMs: number;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
}

export interface HealthResult {
  ok: boolean;
  failures: string[];
}

export interface HealthChecker {
  check(spec: HealthSpec): Promise<HealthResult>;
}
