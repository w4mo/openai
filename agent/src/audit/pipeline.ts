/**
 * The weekly audit (task 5.2), end to end:
 *
 *   refuse when halted; findings-only (no code change) while code changes are halted or a
 *   previous deployment is still active (it is resumed first)
 *   -> the auditor's own lock (workspace lock of the audit clone) for the whole run
 *   -> sync the audit clone to origin/main (base)
 *   -> baseline: build the base in a sandboxed checkout and run the checkers
 *   -> deterministic findings (checkers, content gate, site scan, freshness, stored search data)
 *   -> the week's three pages worth sharing, chosen from stored data (share.ts)
 *   -> auditor model run (no shell, no web; writes web/src only, enforced by the guard and
 *      the tree check) with the findings, sampled pages and search data as untrusted data
 *   -> one commit on base -> code gate (diff policy, clean checkout with judges from base,
 *      lint/types/tests/build/checks/browser suites/Lighthouse, before/after comparison)
 *   -> at most `repairRounds` repair runs when the gate fails on the code
 *   -> dry run: archive what would have been merged; otherwise deploy (merge, wait, health
 *      check, automatic revert + halt) under the content clone's workspace lock
 *   -> Turkish weekly report (committed through the report flow, or archived in a dry run)
 *
 * One auditor merge per run at most. Every step's result is persisted (audits, findings, gate
 * results, deployments) before the next one starts.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Notifier } from "../notify.js";
import type { Orchestrator, RunResult } from "../orchestrator.js";
import { withLock } from "../pipeline/lock.js";
import type { Store } from "../store/types.js";
import { errorMessage, redact } from "../util/redact.js";
import type { AuditArchive } from "./archive.js";
import type { DeployController, DeployOutcome } from "./deploy.js";
import { checkHtmlFindings, contentGateFindings, freshnessFindings, searchFindings, siteScanFindings, sortFindings, type FindingOptions } from "./findings.js";
import type { BaselineResult, GateOutcome } from "./gate.js";
import { AUDIT_OUTPUT_SCHEMA, buildAuditTask, modelFindings, parseAuditOutput, samplePages, shareSentences, type AuditOutput } from "./model-io.js";
import { checkAuditorPath } from "./policy.js";
import { auditReportPath, languageWarnings, renderAuditReport } from "./report.js";
import { cleanUntrusted, type SearchDataProvider, type SearchResult } from "./search-data.js";
import { attachSentences, readPostMeta, selectSharePages, type ShareCandidate } from "./share.js";
import type { AuditStore, DeploymentRecord, FindingRecord, GateResultRecord, NewFinding } from "./store.js";
import { auditCommitMessage, withPushPolicy } from "./workspace.js";

export interface AuditGate {
  baseline(base: string): Promise<BaselineResult>;
  /** Paths the auditor may not write on top of its static deny list (the judges' import closure of the base). */
  protectedPaths?(base: string): Promise<string[]>;
  evaluate(base: string, head: string, baseline: BaselineResult): Promise<GateOutcome>;
}

export interface AuditGitWorkspace {
  readonly dir: string;
  prepare(): Promise<string>;
  commitOnto(base: string, message: string, allowed: (p: string) => boolean): Promise<{ sha: string; paths: string[] }>;
  resetTo(commit: string): Promise<void>;
  diffText(base: string, head: string): Promise<string>;
}

export interface AuditConfig {
  instanceId: string;
  dryRun: boolean;
  maxChanges: number;
  repairRounds: number;
  siteOrigin: string;
  findings: FindingOptions;
  /** Days of (stored) search data to read. */
  searchDays: number;
}

export interface AuditOutcome {
  status: "refused" | "busy" | "failed" | "no_changes" | "gate_failed" | "dry_run" | "merged_healthy" | "reverted" | "revert_failed" | "not_merged";
  auditId: string | null;
  reason: string | null;
  transient: boolean;
  findings: number;
  headCommit: string | null;
  costUsd: number;
  deploy?: DeployOutcome;
  reportPath?: string | null;
}

export type ReportSink = (rel: string, text: string, opts: { dryRun: boolean; label: string }) => Promise<string | null>;

export class AuditPipeline {
  private readonly clock: () => Date;

  constructor(
    private readonly deps: {
      store: Store;
      audits: AuditStore;
      notifier: Notifier;
      /** An orchestrator whose repoDir is the audit clone. */
      orchestrator: Orchestrator;
      workspace: AuditGitWorkspace;
      gate: AuditGate;
      search: SearchDataProvider;
      deploy: DeployController | null;
      archive: AuditArchive | null;
      report: ReportSink | null;
      config: AuditConfig;
      clock?: () => Date;
      log?: (line: string) => void;
    },
  ) {
    this.clock = deps.clock ?? (() => new Date());
  }

  private log(l: string) {
    (this.deps.log ?? ((x: string) => console.log(x)))(`[audit] ${l}`);
  }

  private async event(runId: string | null, type: string, severity: "info" | "warning" | "critical", message: string, details: unknown = null) {
    await this.deps.store.recordEvent({ runId, type, severity, message: redact(message).slice(0, 500), details, now: this.clock() });
  }

  async run(opts: { dryRun?: boolean; signal?: AbortSignal } = {}): Promise<AuditOutcome> {
    const { store } = this.deps;
    const state = await store.getSystemState();
    if (state.halted) {
      await this.event(null, "pipeline_refused", "info", `audit refused: system halted (${state.haltedReason ?? "no reason"})`, { reason: "halted" });
      return { status: "refused", auditId: null, reason: "halted", transient: false, findings: 0, headCommit: null, costUsd: 0 };
    }
    // The dry-run flag is resolved ONCE here; every push of the run (a resumed deployment's
    // revert included) goes through the workspace's push primitive, which refuses inside it.
    const dryRun = this.deps.config.dryRun || opts.dryRun === true;
    const out = await withPushPolicy(dryRun, () =>
      withLock(store, this.deps.orchestrator.workspaceLockName, `${this.deps.config.instanceId}:audit`, 30 * 60_000, this.clock, (lockLost) => this.runLocked({ ...opts, dryRun }, lockLost)),
    );
    return out ?? { status: "busy", auditId: null, reason: "başka bir denetim, denetim çalışma kopyasının kilidini tutuyor", transient: true, findings: 0, headCommit: null, costUsd: 0 };
  }

  private async runLocked(opts: { dryRun: boolean; signal?: AbortSignal }, lockLost: () => boolean): Promise<AuditOutcome> {
    const { audits, workspace, gate, config } = this.deps;
    const dryRun = opts.dryRun;
    const now = this.clock();
    const today = now.toISOString().slice(0, 10);
    const auditId = randomUUID();
    await audits.createAudit({ id: auditId, dryRun, now });
    const runs: RunResult[] = [];
    const notes: string[] = [];
    const outputs: AuditOutput[] = [];
    let base: string | null = null;
    let head: string | null = null;
    let gateRecord: GateResultRecord | null = null;
    let deployRecord: DeploymentRecord | null = null;
    let changedFiles: string[] = [];
    let status: AuditOutcome["status"];
    let reason: string | null = null;
    let deployOutcome: DeployOutcome | undefined;
    let search: SearchResult = { available: false, reason: "arama verisi okunmadı" };
    let share: ShareCandidate[] | null = null;
    const cost = () => runs.reduce((s, r) => s + r.costUsd, 0);
    const aborted = () => opts.signal?.aborted === true || lockLost();

    try {
      // A deployment left active by a crash is finished first; no new change this run. A dry
      // run never resumes one (resuming can revert and push); it only reports it.
      let findingsOnly = false;
      const pending = this.deps.deploy ? await audits.activeDeployments() : [];
      if (this.deps.deploy && !dryRun) {
        if (pending.length > 0) notes.push(`önceki dağıtım(lar) sürdürüldü: ${pending.map((d) => d.id).join(", ")}`);
        await this.deps.deploy.resume(); // also sends notifications left due by a restart
      } else if (pending.length > 0) {
        notes.push(`deneme modu: etkin dağıtım(lar) sürdürülmedi: ${pending.map((d) => `${d.id} (${d.phase})`).join(", ")}`);
      }
      if (pending.length > 0) findingsOnly = true;
      const st = await this.deps.store.getSystemState();
      if (st.codeChangesPaused) {
        findingsOnly = true;
        notes.push(`kod değişiklikleri durdurulmuş (${st.codeChangesPausedReason ?? "neden yok"}); yalnızca bulgular`);
      }

      base = await workspace.prepare();
      await audits.updateAudit(auditId, { baseCommit: base });
      this.log(`base ${base.slice(0, 12)}; building the baseline`);
      const baseline = await gate.baseline(base);
      if (aborted()) throw new Error("aborted");

      // Deterministic findings.
      const det: NewFinding[] = [];
      if (!baseline.ok) {
        det.push({ key: "baseline:failed", source: "gate", category: "build", priority: "P0", title: `main (${base.slice(0, 12)}) temiz derlenmiyor ya da denetimlerden geçmiyor: ${baseline.failedStep}`, detail: "", evidence: baseline.steps.filter((s) => s.status !== "passed").map((s) => `${s.name}: ${s.tail.slice(-300)}`), pages: [], fixable: false, status: "reported" });
        findingsOnly = true;
        notes.push("taban derlenemedi; değişiklik denenmedi");
      }
      det.push(...contentGateFindings(baseline.outputs.contentCheckJson));
      det.push(...checkHtmlFindings(baseline.outputs.checkHtml));
      if (baseline.scan) det.push(...siteScanFindings(baseline.scan, config.findings));
      det.push(...freshnessFindings(baseline.checkout, now, config.findings));
      search = await this.searchData(today);
      det.push(...searchFindings(search.available ? search : null, config.findings, config.siteOrigin));
      const known = await audits.addFindings(auditId, sortFindings(det), now);
      this.log(`${known.length} deterministic finding(s)`);

      // Model review (+ fixes unless findings-only).
      const maxChanges = findingsOnly ? 0 : config.maxChanges;
      const pages = baseline.scan
        ? samplePages(baseline.scan, known.flatMap((f) => f.pages)).map((facts) => ({ facts, html: readPage(baseline.checkout, facts.path) }))
        : [];
      // The week's share list: chosen here from stored data; the model only writes the sentences.
      const checkout = baseline.checkout;
      share = baseline.scan
        ? selectSharePages({ scan: baseline.scan, html: (p) => readPage(checkout, p), posts: readPostMeta(checkout), search: search.available ? search : null, today: now, minWords: config.findings.thinWords })
        : null;
      const taskIn = { maxChanges, today, findings: known, pages, search, share: share ?? [], baseCommit: base };
      const extraWriteDeny = gate.protectedPaths ? await gate.protectedPaths(base) : [];
      let r = await this.modelRun(buildAuditTask(taskIn), dryRun, opts.signal, extraWriteDeny);
      runs.push(r);
      let parsed = parseAuditOutput(r.structuredOutput);
      if (r.status !== "succeeded" || !parsed.ok) {
        status = "failed";
        reason = r.status !== "succeeded" ? `denetçi model çalıştırması başarısız (${r.status}): ${r.error ?? ""}` : `denetçi modelin çıktısı geçersiz: ${parsed.ok ? "" : parsed.error}`;
        await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
        return this.outcome(status, auditId, reason, r.transient, head, cost());
      }
      outputs.push(parsed.value);
      // Which files changed comes from the tree check (r.changes), never from the model's claim.
      const filesChanged = r.changes.length > 0 && maxChanges > 0;
      const recorded = await audits.addFindings(auditId, modelFindings(parsed.value, known, { filesChanged }).findings, this.clock());

      // The model's own affiliation judgement: any text it changed that states or implies a tie
      // between the site and a covered company stops the change before the gate (and the share
      // sentences are screened again in share.ts whatever it says).
      const selfReported = parsed.value.affiliationClaims.map((c) => cleanUntrusted(c, 300)).filter(Boolean);
      if (selfReported.length > 0 && r.changes.length > 0 && maxChanges > 0) {
        await workspace.resetTo(base);
        await audits.setFindingStatus(recorded.filter((f) => f.status === "proposed").map((f) => f.id), "gate_failed");
        status = "gate_failed";
        reason = `denetçi, değişikliğinin site ile bir şirket arasında bağ kurduğunu bildirdi: ${selfReported.slice(0, 3).map((c) => `«${c}»`).join("; ")}`;
        await this.event(r.runId, "audit_affiliation_self_reported", "critical", `auditor change dropped: the model reported affiliation claims in its own change (${selfReported.length})`, { claims: selfReported.slice(0, 10) });
        await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
        return this.outcome(status, auditId, reason, false, head, cost());
      }
      if (r.changes.length === 0 || maxChanges === 0) {
        if (r.changes.length > 0) {
          notes.push("model dosya değiştirdi ama bu çalıştırmada değişiklik kapalı; değişiklik atıldı");
          await workspace.resetTo(base);
        }
        status = "no_changes";
        await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
        return this.outcome(status, auditId, null, false, null, cost());
      }

      // Commit and gate, with repair rounds.
      let outcome: GateOutcome | null = null;
      for (let round = 0; ; round++) {
        if (aborted()) throw new Error("aborted");
        const summary = parsed.ok ? parsed.value.changes.map((c) => c.summary).join("; ") : "site fixes";
        const c = await workspace.commitOnto(base, auditCommitMessage({ runId: r.runId!, auditId, summary, files: r.changes.length }), (p) => checkAuditorPath(p).ok);
        head = c.sha;
        changedFiles = c.paths;
        await audits.updateAudit(auditId, { headCommit: head });
        this.log(`round ${round}: commit ${head.slice(0, 12)} (${changedFiles.length} file(s)); running the code gate`);
        outcome = await gate.evaluate(base, head, baseline);
        if (outcome.flaky?.length) notes.push(`kararsız kapı adımı (zaman aşımı, yeniden denemede geçti): ${outcome.flaky.join(", ")}; aynı adım bir sonraki kapıda da kararsız olursa kapı geçmez`);
        gateRecord = await audits.recordGateResult(
          { auditId, baseCommit: base, headCommit: head, status: outcome.status, failedStep: outcome.failedStep, steps: outcome.steps, diffSummary: outcome.diff ? { ...outcome.diff.summary, problems: outcome.diff.problems, files: outcome.diff.entries.map((e) => `${e.status} ${e.path}`) } : null, comparison: outcome.comparison, logDir: outcome.logDir },
          this.clock(),
        );
        await this.event(r.runId, `audit_gate_${outcome.status}`, outcome.status === "passed" ? "info" : "warning", `code gate ${outcome.status} for ${head.slice(0, 12)}${outcome.reason ? `: ${outcome.reason}` : ""}`, { failedStep: outcome.failedStep });
        if (outcome.status === "passed" || !outcome.repairable || round >= config.repairRounds) break;
        await workspace.resetTo(head);
        r = await this.modelRun(buildAuditTask({ ...taskIn, repair: { failedStep: outcome.failedStep ?? "?", output: outcome.steps.find((s) => s.status !== "passed")?.tail ?? outcome.reason ?? "", round: round + 1 } }), dryRun, opts.signal, extraWriteDeny);
        runs.push(r);
        parsed = parseAuditOutput(r.structuredOutput);
        if (parsed.ok) outputs.push(parsed.value);
        if (r.status !== "succeeded") break;
        if (r.changes.length === 0) break;
        // A repair round whose own judgement lists an affiliation claim is not gated (the last gate result stands: failed).
        if (!parsed.ok || parsed.value.affiliationClaims.some((c) => cleanUntrusted(c, 300))) {
          notes.push("onarım turu: model değişikliğinin site ile bir şirket arasında bağ kurduğunu bildirdi (ya da çıktısı geçersizdi); değişiklik kapıya gönderilmedi");
          break;
        }
      }
      const proposed = recorded.filter((f) => f.status === "proposed").map((f) => f.id);
      if (!outcome || outcome.status !== "passed") {
        await audits.setFindingStatus(proposed, "gate_failed");
        status = "gate_failed";
        reason = outcome?.reason ?? "kod kapısı çalışmadı";
        if (this.deps.archive && head) this.deps.archive.write(today, auditId, "change.patch", await workspace.diffText(base, head));
        await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
        return this.outcome(status, auditId, reason, false, head, cost());
      }
      if (this.deps.archive) this.deps.archive.write(today, auditId, "change.patch", await workspace.diffText(base, head!));

      if (dryRun || !this.deps.deploy) {
        status = "dry_run";
        notes.push(`deneme modu: ${head!.slice(0, 12)} kapıdan geçti; main'e birleştirilmedi, arşivlendi`);
        await this.event(r.runId, "audit_dry_run", "info", `dry run: gated commit ${head!.slice(0, 12)} would be merged to main (archived, not pushed)`, { base, head, files: changedFiles });
        await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
        return this.outcome(status, auditId, null, false, head, cost());
      }

      deployOutcome = await this.deps.deploy.deploy({ auditId, runId: r.runId, base, commit: head! });
      deployRecord = deployOutcome.deploymentId !== null ? await audits.getDeployment(deployOutcome.deploymentId) : null;
      if (deployOutcome.status === "healthy") {
        await audits.setFindingStatus(proposed, "merged");
        status = "merged_healthy";
      } else if (deployOutcome.status === "reverted") {
        await audits.setFindingStatus(proposed, "reverted");
        status = "reverted";
        reason = deployRecord?.error ?? "geri alındı";
      } else if (deployOutcome.status === "revert_failed") {
        status = "revert_failed";
        reason = deployOutcome.reason;
      } else {
        status = "not_merged";
        reason = `${deployOutcome.reason}: ${deployOutcome.detail}`;
      }
      await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share });
      return { ...this.outcome(status, auditId, reason, deployOutcome.status === "not_merged" && deployOutcome.reason === "workspace_busy", head, cost()), deploy: deployOutcome };
    } catch (e) {
      status = "failed";
      reason = errorMessage(e);
      this.log(`failed: ${reason}`);
      await this.finish(auditId, { status, reason, dryRun, base, head, runs, notes, outputs, changedFiles, gateRecord, deployRecord, today, search, share }).catch(() => undefined);
      return this.outcome(status, auditId, reason, false, head, cost());
    }
  }

  private outcome(status: AuditOutcome["status"], auditId: string, reason: string | null, transient: boolean, head: string | null, costUsd: number): AuditOutcome {
    return { status, auditId, reason, transient, findings: 0, headCommit: head, costUsd };
  }

  private async modelRun(input: { task: string; data: Array<{ source: string; content: string }> }, dryRun: boolean, signal: AbortSignal | undefined, extraWriteDeny: readonly string[]): Promise<RunResult> {
    return this.deps.orchestrator.runRoleLocked("auditor", { task: input.task, data: input.data, dryRun, signal, extraWriteDeny, outputSchema: AUDIT_OUTPUT_SCHEMA as unknown as Record<string, unknown> });
  }

  /** The stored Search Console snapshot (never the API); unavailable with a reason when there is none. */
  private async searchData(today: string): Promise<SearchResult> {
    try {
      return await this.deps.search.snapshot({ today, days: this.deps.config.searchDays });
    } catch (e) {
      return { available: false, reason: `arama verisi okunamadı: ${cleanUntrusted(errorMessage(e), 200)}` };
    }
  }

  private async finish(
    auditId: string,
    s: {
      status: AuditOutcome["status"];
      reason: string | null;
      dryRun: boolean;
      base: string | null;
      head: string | null;
      runs: RunResult[];
      notes: string[];
      outputs: AuditOutput[];
      changedFiles: string[];
      gateRecord: GateResultRecord | null;
      deployRecord: DeploymentRecord | null;
      today: string;
      search: SearchResult;
      share: ShareCandidate[] | null;
    },
  ): Promise<void> {
    const { audits, archive } = this.deps;
    const findings: FindingRecord[] = await audits.findingsFor(auditId);
    const costUsd = s.runs.reduce((a, r) => a + r.costUsd, 0);
    const last = s.outputs.at(-1);
    const shared = s.share ? attachSentences(s.share, shareSentences(last)) : null;
    const reportInput = {
      date: s.today,
      dryRun: s.dryRun,
      status: s.status,
      reason: s.reason,
      baseCommit: s.base,
      headCommit: s.head,
      findings,
      gate: s.gateRecord,
      deployment: s.deployRecord,
      changeSummary: last?.changes.map((c) => cleanUntrusted(c.summary, 600)) ?? [],
      changedFiles: s.changedFiles,
      share: shared ? { items: shared.items, ignored: shared.ignored, minWords: this.deps.config.findings.thinWords } : null,
      siteOrigin: this.deps.config.siteOrigin,
      injectionAttempts: [...new Set(s.outputs.flatMap((o) => o.injectionAttempts.map((i) => cleanUntrusted(i, 300))))],
      search: s.search,
      costUsd,
      notes: s.notes,
    };
    const text = renderAuditReport(reportInput);
    // Model text that looks English is marked in the report; the run records a warning as well.
    const language = languageWarnings(reportInput);
    if (language.length) {
      await this.event(null, "audit_language_warning", "warning", `audit ${auditId.slice(0, 8)}: ${language.length} model-written text(s) look English; marked in the Turkish report`, { auditId, where: language.map((w) => w.where).slice(0, 20) });
    }
    const summary = {
      status: s.status,
      reason: s.reason,
      dryRun: s.dryRun,
      base: s.base,
      head: s.head,
      changedFiles: s.changedFiles,
      findings: findings.length,
      byPriority: Object.fromEntries(["P0", "P1", "P2", "P3"].map((p) => [p, findings.filter((f) => f.priority === p).length])),
      gate: s.gateRecord ? { status: s.gateRecord.status, failedStep: s.gateRecord.failedStep, steps: s.gateRecord.steps.map((x) => ({ name: x.name, status: x.status, durationMs: x.durationMs })) } : null,
      deploy: s.deployRecord ? { phase: s.deployRecord.phase, revertCommit: s.deployRecord.revertCommit } : null,
      runs: s.runs.map((r) => ({ runId: r.runId, status: r.status, costUsd: r.costUsd, reportedCostUsd: r.reportedCostUsd, costBasis: r.costBasis, durationMs: r.durationMs, denials: r.denials.length, violations: r.violations, changes: r.changes.map((c) => `${c.kind} ${c.path}`), usage: r.usage })),
      costUsd,
      share: shared ? shared.items.map((i) => ({ page: i.page, score: i.score, reasons: i.reasons, sentence: i.sentence })) : null,
      shareIgnored: shared?.ignored ?? 0,
      languageWarnings: language,
      search: s.search.available ? { available: true, from: s.search.from, to: s.search.to, days: s.search.days } : { available: false, reason: s.search.reason },
    };
    let reportPath: string | null = null;
    if (archive) {
      archive.write(s.today, auditId, "summary.json", summary);
      archive.write(s.today, auditId, "findings.json", findings);
      archive.write(s.today, auditId, "model-output.json", s.outputs);
      if (s.gateRecord) archive.write(s.today, auditId, "gate.json", s.gateRecord);
      reportPath = archive.write(s.today, auditId, "report.md", text);
    }
    if (this.deps.report) {
      try {
        reportPath = (await this.deps.report(auditReportPath(s.today), text, { dryRun: s.dryRun, label: `audit ${s.today}` })) ?? reportPath;
      } catch (e) {
        s.notes.push(`rapor yazılamadı: ${errorMessage(e)}`);
      }
    }
    await audits.updateAudit(auditId, {
      status: s.status === "failed" ? "failed" : "completed",
      finishedAt: this.clock(),
      runIds: s.runs.map((r) => r.runId).filter((x): x is string => Boolean(x)),
      summary: { ...summary, reportPath },
      error: s.reason,
    });
    await this.event(null, "audit_finished", s.status === "failed" || s.status === "revert_failed" ? "warning" : "info", `audit ${auditId.slice(0, 8)}: ${s.status}${s.reason ? ` (${s.reason.slice(0, 200)})` : ""}`, { auditId, status: s.status, head: s.head, findings: findings.length });
    await this.deps.notifier
      .notify({ type: "audit_completed", auditId, status: s.status, findings: findings.length, p0: findings.filter((f) => f.priority === "P0").length, change: s.head, dryRun: s.dryRun })
      .catch(() => undefined);
  }
}

function readPage(checkout: string, sitePath: string): string | null {
  const rel = sitePath.endsWith("/") ? `${sitePath}index.html` : sitePath;
  const file = path.join(checkout, "web", "out", rel.replace(/^\//, ""));
  if (!file.startsWith(path.join(checkout, "web", "out"))) return null;
  try {
    return fs.readFileSync(file, "utf8").slice(0, 2_000_000);
  } catch {
    return null;
  }
}
