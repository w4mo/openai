/**
 * Merge, deploy watch, health check and automatic revert of ONE gated auditor commit (5.4).
 * Every phase is persisted (audit_deployments) before the next action, so a restarted agent
 * resumes where it stopped (resume()).
 *
 *   gated       refuse unless the store holds a PASSED gate result for exactly this commit on
 *               exactly this base (the controller never pushes an ungated commit, whoever calls it)
 *   pre-check   refuse when halted or code changes are halted; the live site must expose a
 *               version marker and be healthy NOW (a site that is already unhealthy is not the
 *               change's fault: nothing is merged, nothing is reverted, the operator is told);
 *               the pre-deploy sitemap is recorded; origin/main must still be the gated base
 *   pushing     written BEFORE the push (write-ahead, with the commit): a restart that finds a
 *               deployment in "pushing" compares the remote head; the commit on main = merged
 *               (watched and checked as usual), not on main = push_failed (never pushed again)
 *   merge       push exactly the gated commit as a fast-forward of main (never forced)
 *   wait        poll /version.txt until the live commit is the merged commit or a descendant
 *               (content commits may land on top), up to deployTimeoutMs
 *   check       the live health check; ok -> healthy
 *   revert      on a failed check OR a deploy that never shows up: halt code changes FIRST
 *               (persisted flag, cleared only by `agent audit clear-halt --reason ...`), then a new commit that
 *               reverts the merge on top of the current main (content commits are kept),
 *               pushed without force; a revert already on main (restart) is reused
 *   re-check    wait for the revert to be live and check again; if the site is still
 *               unhealthy, nothing else is reverted (no loop): the operator is notified
 *   failures    a revert that cannot be made or pushed -> revert_failed, critical notification;
 *               code changes stay halted
 *
 * Notifications are idempotent per incident: each one is written to the deployment's outbox as
 * "due" in the same write as the phase that calls for it, sent, then marked "sent"; resume()
 * sends every "due" one (of any deployment, final phases included) and never a "sent" one.
 * Pushes in a dry run are refused at the push primitive (workspace.ts), whatever path leads there.
 *
 * The workspace lock of the content clone is held from the pre-check to the end, so the content
 * pipeline does not publish in between and the health result is attributable to this change.
 */
import type { Notifier, NotifyEvent } from "../notify.js";
import { withLock } from "../pipeline/lock.js";
import type { Store } from "../store/types.js";
import { redact, redactDeep } from "../util/redact.js";
import type { SiteHealth } from "./health.js";
import type { AuditStore, DeployNotification, DeploymentRecord, DeploymentPatch } from "./store.js";
import type { PushResult } from "./workspace.js";

export interface DeployGit {
  remoteHead(): Promise<string>;
  push(commit: string): Promise<PushResult>;
  fetch(): Promise<void>;
  isAncestor(a: string, b: string): Promise<boolean>;
  resolve(name: string): Promise<string | null>;
  findRevert(commit: string): Promise<string | null>;
  revert(commit: string, reason: string, trailers: Record<string, string>): Promise<{ ok: true; sha: string } | { ok: false; reason: string; detail: string }>;
}

export interface DeployConfig {
  deployTimeoutMs: number;
  pollMs: number;
  requireVersionMarker: boolean;
  /** Lock held from pre-check to the end (the content clone's workspace lock). */
  lockName: string;
  lockTtlMs: number;
  instanceId: string;
}

export type DeployOutcome =
  | { status: "healthy"; deploymentId: number }
  | { status: "reverted"; deploymentId: number; revertCommit: string; revertHealthy: boolean }
  | { status: "revert_failed"; deploymentId: number; reason: string }
  | { status: "not_merged"; reason: "halted" | "code_changes_paused" | "not_gated" | "no_version_marker" | "unhealthy_before" | "main_moved" | "push_failed" | "workspace_busy"; detail: string; deploymentId: number | null };

export class DeployController {
  private readonly clock: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly deps: {
      store: Store;
      audits: AuditStore;
      notifier: Notifier;
      git: DeployGit;
      health: SiteHealth;
      config: DeployConfig;
      clock?: () => Date;
      sleep?: (ms: number) => Promise<void>;
      log?: (l: string) => void;
    },
  ) {
    this.clock = deps.clock ?? (() => new Date());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async event(type: string, severity: "info" | "warning" | "critical", message: string, details: unknown = null, runId: string | null = null) {
    await this.deps.store.recordEvent({ runId, type, severity, message: redact(message).slice(0, 500), details: redactDeep(details), now: this.clock() });
  }

  private async phase(d: DeploymentRecord, patch: DeploymentPatch): Promise<DeploymentRecord> {
    return this.deps.audits.updateDeployment(d.id, patch, this.clock());
  }

  /** The outbox with one more notification due (unless this incident's key is already there). */
  private due(d: DeploymentRecord, key: string, e: NotifyEvent): Record<string, DeployNotification> {
    if (d.notifications[key]) return d.notifications;
    return { ...d.notifications, [key]: { status: "due", event: redactDeep(e) as unknown as DeployNotification["event"] } };
  }

  /** Sends every due notification of the deployment once, marking each "sent" after it went out. */
  private async flush(d: DeploymentRecord): Promise<DeploymentRecord> {
    for (const [key, n] of Object.entries(d.notifications)) {
      if (n.status !== "due") continue;
      // A failed send stays due: the next resume() retries it.
      const sent = await this.deps.notifier.notify(n.event as unknown as NotifyEvent).then(
        () => true,
        () => false,
      );
      if (!sent) continue;
      d = await this.phase(d, { notifications: { ...d.notifications, [key]: { ...n, status: "sent" } } });
    }
    return d;
  }

  /** A phase write that also puts a notification in the outbox, then the send. */
  private async phaseAndNotify(d: DeploymentRecord, patch: DeploymentPatch, key: string, e: NotifyEvent): Promise<DeploymentRecord> {
    const next = await this.phase(d, { ...patch, notifications: this.due(d, key, e) });
    return this.flush(next);
  }

  /** Merges and verifies one gated commit. The caller passes the base the gate used. */
  async deploy(opts: { auditId: string; runId: string | null; base: string; commit: string }): Promise<DeployOutcome> {
    const out = await withLock(this.deps.store, this.deps.config.lockName, `${this.deps.config.instanceId}:audit-deploy`, this.deps.config.lockTtlMs, this.clock, () => this.deployLocked(opts));
    return out ?? { status: "not_merged", reason: "workspace_busy", detail: "the content pipeline holds the workspace lock", deploymentId: null };
  }

  private async deployLocked(opts: { auditId: string; runId: string | null; base: string; commit: string }): Promise<DeployOutcome> {
    const { store, audits, health, git } = this.deps;
    const state = await store.getSystemState();
    if (state.halted) return { status: "not_merged", reason: "halted", detail: state.haltedReason ?? "", deploymentId: null };
    if (state.codeChangesPaused) return { status: "not_merged", reason: "code_changes_paused", detail: state.codeChangesPausedReason ?? "", deploymentId: null };

    const gated = await audits.passedGateResult(opts.commit, opts.base);
    if (!gated) {
      await this.event("audit_merge_refused", "critical", `auditor merge refused: no passed gate result for ${opts.commit.slice(0, 12)} on base ${opts.base.slice(0, 12)}`, { commit: opts.commit, base: opts.base }, opts.runId);
      return { status: "not_merged", reason: "not_gated", detail: `no passed gate result for ${opts.commit} on ${opts.base}`, deploymentId: null };
    }

    const live = await health.liveVersion();
    let dep = await audits.createDeployment({ auditId: opts.auditId, runId: opts.runId, baseCommit: opts.base, commit: opts.commit, phase: "pre_check", liveBefore: live, preSitemap: [] }, this.clock());
    if (!live && this.deps.config.requireVersionMarker) {
      await this.phase(dep, { phase: "aborted_no_marker", error: "the live site has no /version.txt marker" });
      await this.event("audit_merge_refused", "warning", "auditor merge refused: the live site exposes no version marker (/version.txt); deploys could not be verified", { commit: opts.commit }, opts.runId);
      return { status: "not_merged", reason: "no_version_marker", detail: "no /version.txt on the live site", deploymentId: dep.id };
    }
    const before = await health.check();
    if (!before.ok) {
      await this.event("audit_merge_refused", "warning", `auditor merge refused: the live site is unhealthy BEFORE the change (${before.failures.slice(0, 3).join("; ")})`, { failures: before.failures }, opts.runId);
      await this.phaseAndNotify(dep, { phase: "aborted_unhealthy_before", health: { before }, error: before.failures.slice(0, 5).join("; ") }, "site_unhealthy:before_merge", { type: "site_unhealthy", phase: "before_merge", commit: null, failures: before.failures.slice(0, 10) });
      return { status: "not_merged", reason: "unhealthy_before", detail: before.failures.slice(0, 5).join("; "), deploymentId: dep.id };
    }
    const preSitemap = before.sitemapUrls.length ? before.sitemapUrls : ((await health.sitemapUrls()) ?? []);
    const head = await git.remoteHead();
    if (head !== opts.base) {
      await this.phase(dep, { phase: "push_failed", error: `origin/main moved to ${head.slice(0, 12)} since the gate` });
      return { status: "not_merged", reason: "main_moved", detail: head, deploymentId: dep.id };
    }
    // Write-ahead: the deployment is active ("pushing", with the commit) before the push.
    dep = await this.phase(dep, { phase: "pushing", health: { before }, preSitemap });
    const pushed = await git.push(opts.commit);
    if (!pushed.ok) {
      await this.phase(dep, { phase: "push_failed", error: pushed.detail });
      return { status: "not_merged", reason: pushed.nonFastForward ? "main_moved" : "push_failed", detail: pushed.detail, deploymentId: dep.id };
    }
    return this.continueFrom(await this.markMerged(dep));
  }

  private async markMerged(d: DeploymentRecord): Promise<DeploymentRecord> {
    const merged = await this.phase(d, { phase: "merged" });
    await this.event("audit_merged", "info", `auditor change ${d.commit.slice(0, 12)} pushed to main; waiting for the deploy`, { commit: d.commit, base: d.baseCommit }, d.runId);
    return merged;
  }

  /** Resumes every deployment left in an active phase (after a restart). */
  async resume(): Promise<DeployOutcome[]> {
    // Notifications that were due when the agent stopped (any deployment, final phases too).
    for (const d of await this.deps.audits.pendingNotifications()) await this.flush(d);
    const active = await this.deps.audits.activeDeployments();
    const out: DeployOutcome[] = [];
    for (const d of active) {
      const r = await withLock(this.deps.store, this.deps.config.lockName, `${this.deps.config.instanceId}:audit-deploy-resume`, this.deps.config.lockTtlMs, this.clock, async () => {
        await this.event("audit_deploy_resumed", "warning", `resuming auditor deployment ${d.id} in phase ${d.phase}`, { commit: d.commit }, d.runId);
        return this.continueFrom(d);
      });
      if (r) out.push(r);
    }
    return out;
  }

  private async continueFrom(d: DeploymentRecord): Promise<DeployOutcome> {
    if (d.phase === "pushing") {
      // Crashed around the push: the remote head says whether it landed.
      const head = await this.deps.git.remoteHead();
      const landed = head === d.commit || (await this.deps.git.isAncestor(d.commit, head));
      if (!landed) {
        await this.phase(d, { phase: "push_failed", error: "interrupted before the push reached main (found on restart); not pushed again" });
        await this.event("audit_merge_interrupted", "warning", `auditor change ${d.commit.slice(0, 12)} was not pushed before the restart; dropped`, { commit: d.commit }, d.runId);
        return { status: "not_merged", reason: "push_failed", detail: "interrupted before the push", deploymentId: d.id };
      }
      d = await this.markMerged(d);
    }
    if (d.phase === "merged") {
      const live = await this.waitLive(d.commit, d.updatedAt);
      if (live) {
        const after = await this.deps.health.check({ preSitemap: d.preSitemap });
        if (after.ok) {
          await this.phase(d, { phase: "healthy", health: { ...d.health, after } });
          await this.event("audit_deploy_healthy", "info", `auditor change ${d.commit.slice(0, 12)} is live and healthy`, { commit: d.commit }, d.runId);
          return { status: "healthy", deploymentId: d.id };
        }
        d = await this.startRevert(d, `post-deploy health check failed: ${after.failures.slice(0, 5).join("; ")}`, { after });
      } else {
        d = await this.startRevert(d, `the deploy of ${d.commit.slice(0, 12)} did not go live within ${Math.round(this.deps.config.deployTimeoutMs / 60_000)} min`, { deployTimeout: true });
      }
    }
    if (d.phase === "reverting") {
      const existing = await this.deps.git.findRevert(d.commit);
      let sha = existing;
      if (!sha) {
        const r = await this.deps.git.revert(d.commit, d.error ?? "post-deploy check failed", { "Agent-Role": "auditor", ...(d.runId ? { "Agent-Run": d.runId } : {}) });
        if (!r.ok) {
          await this.event("audit_revert_failed", "critical", `automatic revert of ${d.commit.slice(0, 12)} FAILED (${r.reason}); code changes stay halted; manual action needed`, { commit: d.commit, reason: r.reason, detail: r.detail }, d.runId);
          await this.phaseAndNotify(d, { phase: "revert_failed", error: `${d.error ?? ""}; revert failed: ${r.reason}: ${r.detail}`.slice(0, 1000) }, "audit_revert_failed", { type: "audit_revert_failed", commit: d.commit, reason: `${r.reason}: ${r.detail}`.slice(0, 300) });
          return { status: "revert_failed", deploymentId: d.id, reason: r.reason };
        }
        sha = r.sha;
      }
      d = await this.phase(d, { phase: "revert_pushed", revertCommit: sha, notifications: this.due(d, "code_change_reverted", { type: "code_change_reverted", runId: d.runId, sha: d.commit, revertSha: sha, reason: (d.error ?? "").slice(0, 300) }) });
      await this.event("publish_reverted", "critical", `auditor change ${d.commit.slice(0, 12)} reverted by ${sha.slice(0, 12)}`, { reverted: d.commit, revert: sha }, d.runId);
      d = await this.flush(d);
    }
    if (d.phase === "revert_pushed" && d.revertCommit) {
      const live = await this.waitLive(d.revertCommit, d.updatedAt);
      const after = live ? await this.deps.health.check({ preSitemap: d.preSitemap }) : null;
      if (after?.ok) {
        await this.phase(d, { phase: "revert_live_ok", health: { ...d.health, afterRevert: after } });
        await this.event("audit_revert_healthy", "warning", `revert ${d.revertCommit.slice(0, 12)} is live and the site is healthy again`, { revert: d.revertCommit }, d.runId);
        return { status: "reverted", deploymentId: d.id, revertCommit: d.revertCommit, revertHealthy: true };
      }
      const why = live ? `still unhealthy after the revert: ${after!.failures.slice(0, 5).join("; ")}` : "the revert did not go live in time";
      // No second revert: the change is already undone on main. A person looks at it.
      await this.event("audit_revert_unhealthy", "critical", `after reverting ${d.commit.slice(0, 12)}: ${why}`, { revert: d.revertCommit }, d.runId);
      await this.phaseAndNotify(d, { phase: "revert_live_unhealthy", health: { ...d.health, afterRevert: after }, error: why }, "site_unhealthy:after_revert", { type: "site_unhealthy", phase: "after_revert", commit: d.revertCommit, failures: after ? after.failures.slice(0, 10) : [why] });
      return { status: "reverted", deploymentId: d.id, revertCommit: d.revertCommit, revertHealthy: false };
    }
    return { status: "revert_failed", deploymentId: d.id, reason: `unexpected phase ${d.phase}` };
  }

  /** Halts code changes (persisted, before anything else) and moves the deployment to "reverting". */
  private async startRevert(d: DeploymentRecord, reason: string, health: Record<string, unknown>): Promise<DeploymentRecord> {
    await this.deps.store.setCodeChangesPaused(true, `auditor change ${d.commit.slice(0, 12)}: ${reason}`.slice(0, 300), this.clock());
    // The halt notification is due in the same write as "reverting": a crash before it is
    // persisted repeats the whole step (once), a crash after it sends it on resume, never twice.
    const next = await this.phase(d, { phase: "reverting", error: reason.slice(0, 1000), health: { ...d.health, ...health }, notifications: this.due(d, "code_changes_halted", { type: "code_changes_halted", commit: d.commit, reason: reason.slice(0, 300) }) });
    await this.event("code_changes_paused", "critical", `code changes halted: ${reason}`, { commit: d.commit }, d.runId);
    return this.flush(next);
  }

  /** Polls the live version until it is `commit` or a descendant of it, up to the deploy timeout from `since`. */
  private async waitLive(commit: string, since: Date): Promise<boolean> {
    const deadline = since.getTime() + this.deps.config.deployTimeoutMs;
    for (;;) {
      const v = await this.deps.health.liveVersion();
      if (v) {
        if (v === commit || commit.startsWith(v)) return true;
        await this.deps.git.fetch().catch(() => undefined);
        const full = await this.deps.git.resolve(v);
        if (full && (await this.deps.git.isAncestor(commit, full))) return true;
      }
      if (this.clock().getTime() >= deadline) return false;
      await this.sleep(this.deps.config.pollMs);
    }
  }
}
