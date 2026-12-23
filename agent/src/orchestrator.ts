/**
 * Orchestrator: runs one role once, with every limit applied:
 *
 *   halted? -> workspace lock (runRole only; the pipeline holds it itself)
 *   -> budget reservation (creates the run record) -> tree snapshot
 *   -> runtime with per-call guard, timeout and denial limit
 *   -> removal of the runtime's own start-up stubs (tree/runtime-artifacts.ts)
 *   -> tree snapshot + diff -> rollback if the run failed or touched a path
 *      outside the role's allowlist -> settle cost atomically -> monthly cap check
 *
 * Every denial, refusal, violation and halt is written to the audit log; refusals
 * also get a run row with their reason. A run that provably never reached the API
 * (connection, DNS or authentication failure before any model response) is settled
 * as failed with zero cost and never halts the system. The orchestrator never
 * commits or pushes: publishing is the pipeline's job (src/pipeline).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { chargeableMicros, decideReservation, formatUsd, periodsFor, SDK_BUDGET_HEADROOM, toMicros, toUsd } from "./budget.js";
import type { AgentConfig } from "./config/env.js";
import { encodeMonthlyCapHalt } from "./reports/reasons.js";
import type { Notifier, NotifyEvent } from "./notify.js";
import { createRewritingGuard, type ToolCall, type ToolDecision } from "./policy/guard.js";
import { checkRunLimits, DEFAULT_RUN_LIMITS, type RunLimits } from "./policy/limits.js";
import { checkWrite } from "./policy/paths.js";
import type { RoleId } from "./roles/ids.js";
import { buildUserPrompt, STUB_TASKS, systemPromptFor, type UntrustedItem } from "./roles/prompts.js";
import type { RoleDefinition } from "./roles/registry.js";
import { RunContainment } from "./runtime/containment.js";
import type { AgentRuntime, RuntimeResult } from "./runtime/types.js";
import type { RefusalReason, RunStatus, Store, TokenUsage } from "./store/types.js";
import { ZERO_USAGE } from "./store/types.js";
import { fileState, unsafeFileReasons } from "./tree/file-state.js";
import { registerRepoSecrets } from "./tree/repo-secrets.js";
import { captureArtifactBaseline, cleanupRuntimeArtifacts, type ArtifactBaseline, type ArtifactCleanup } from "./tree/runtime-artifacts.js";
import { TreeGuard, type TreeChange, type TreeSnapshot } from "./tree/tree-guard.js";
import { errorMessage, redact, redactDeep } from "./util/redact.js";
import { say } from "./reasons/catalog.js";

export type { RefusalReason } from "./store/types.js";

export interface OrchestratorDeps {
  config: Pick<AgentConfig, "budget" | "dryRun" | "timeZone" | "instanceId" | "repoDir">;
  roles: Record<RoleId, RoleDefinition>;
  store: Store;
  runtime: AgentRuntime;
  notifier: Notifier;
  clock?: () => Date;
  /** Absolute paths a shell role's sandbox must not read (deploy key directory). */
  shellDenyRead?: readonly string[];
  /** Consecutive runs that could not reach the API before the operator is notified. */
  unreachableNotifyAfter?: number;
  /** What one run may add (size, count); defaults to DEFAULT_RUN_LIMITS. */
  limits?: RunLimits;
  /**
   * How long after a role's timeout (the abort) the run is forcibly ended: processes
   * killed, the runtime abandoned, the run settled. Default: 10% of the timeout, at least
   * 1 s, at most 60 s.
   */
  killGraceMs?: number;
}

/** Hard deadline after the abort: the runtime gets this long to return on its own. */
export function killGraceFor(timeoutMs: number, override?: number): number {
  if (override !== undefined) return override;
  return Math.min(60_000, Math.max(1_000, Math.round(timeoutMs * 0.1)));
}

const sanitizeUsage = (u: TokenUsage | undefined): TokenUsage => {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const out: TokenUsage = { inputTokens: n(u?.inputTokens), outputTokens: n(u?.outputTokens), cacheReadTokens: n(u?.cacheReadTokens), cacheCreationTokens: n(u?.cacheCreationTokens) };
  if (Array.isArray(u?.byModel)) {
    out.byModel = u.byModel.slice(0, 20).flatMap((m) =>
      m && typeof m.model === "string"
        ? [
            {
              model: redact(m.model).slice(0, 100),
              inputTokens: n(m.inputTokens),
              outputTokens: n(m.outputTokens),
              cacheReadTokens: n(m.cacheReadTokens),
              cacheCreationTokens: n(m.cacheCreationTokens),
              ...(m.cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens: Math.min(n(m.cacheWrite1hTokens), n(m.cacheCreationTokens)) } : {}),
              ...(typeof m.costUsd === "number" && Number.isFinite(m.costUsd) && m.costUsd >= 0 ? { costUsd: m.costUsd } : {}),
            },
          ]
        : [],
    );
  }
  return out;
};

export interface RunInput {
  /** Task text. Defaults to the role's harmless stub task. */
  task?: string;
  /** External text for the task, passed as delimited untrusted data. */
  data?: UntrustedItem[];
  dryRun?: boolean;
  outputSchema?: Record<string, unknown>;
  /**
   * Role instructions appended to the role's system prompt (after the shared preamble),
   * e.g. the versioned writer and verifier texts. Trusted text from this package only:
   * never put external data here (that goes in `data`).
   */
  instructions?: string;
  /** Aborts the run, e.g. on scheduler shutdown. */
  signal?: AbortSignal;
  /**
   * Roles that must run after this one for its output to be usable (the content pipeline's
   * writer is followed by the verifier). The run is refused, before anything is reserved or
   * spent, unless today's and this month's remaining budget also covers their per-run
   * reservations. Nothing is reserved for them here: each reserves when it starts.
   */
  followedBy?: readonly RoleId[];
  /**
   * Repo-relative paths this run may not write, on top of the role's deny list (exact paths,
   * not globs): the auditor's judge import closure computed from the base commit.
   */
  extraWriteDeny?: readonly string[];
}

/** A picomatch pattern that matches exactly this path (glob characters escaped). */
export const literalGlob = (p: string): string => p.replace(/[\\*?[\](){}!@+|]/g, (c) => `\\${c}`);

export interface RunResult {
  /** The run row's id; refused runs have one too. */
  runId: string | null;
  role: RoleId;
  status: RunStatus;
  refusedReason?: RefusalReason;
  dryRun: boolean;
  costUsd: number;
  text: string | null;
  structuredOutput: unknown;
  error: string | null;
  transient: boolean;
  denials: ToolDecision[];
  changes: TreeChange[];
  violations: string[];
  rolledBack: boolean;
  unrestorable: string[];
  /** True when the run provably never reached the API (charged nothing). */
  apiUnreachable: boolean;
  /** Runtime start-up stubs that were removed after the run. */
  sandboxArtifacts: string[];
  /** Pages the run fetched (WebFetch results as the model saw them, redacted, size-capped). */
  fetched: FetchedPage[];
  /** The cost the runtime (SDK) reported, before any substitution; null when unknown. */
  reportedCostUsd: number | null;
  /** Token usage as reported (per model when the runtime breaks it down). */
  usage: TokenUsage;
  /** How the booked cost was determined: the reported cost, the token estimate, or the reservation. */
  costBasis: "reported" | "estimate" | "reservation" | null;
  durationMs: number;
}

export interface FetchedPage {
  url: string;
  /** The prompt the role gave WebFetch (what it looked for), when known. */
  prompt: string | null;
  text: string;
}

const FETCH_TEXT_MAX = 120_000;
const FETCH_TOTAL_MAX = 1_500_000;

/** Extra wall-clock beyond a role's timeout before a "running" row is considered dead. */
export const STALE_GRACE_MS = 10 * 60_000;
export const DEFAULT_UNREACHABLE_NOTIFY_AFTER = 3;

export const workspaceLockName = (repoRoot: string): string => `workspace:${repoRoot}`;

function summarizeInput(toolInput: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["file_path", "path", "pattern", "glob", "command", "url", "query"]) {
    const v = toolInput[key];
    if (typeof v === "string") out[key] = redact(v).slice(0, 300);
  }
  return out;
}

function outcomeFlag(outcome: unknown, key: string): boolean {
  return Boolean(outcome && typeof outcome === "object" && (outcome as Record<string, unknown>)[key] === true);
}

export class Orchestrator {
  private readonly clock: () => Date;
  private readonly repoRoot: string;
  private readonly tree: TreeGuard;

  constructor(private readonly deps: OrchestratorDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.repoRoot = fs.realpathSync.native(deps.config.repoDir);
    this.tree = new TreeGuard(this.repoRoot);
  }

  /** Name of the store lock that serialises everything touching this working copy. */
  get workspaceLockName(): string {
    return workspaceLockName(this.repoRoot);
  }

  get repoDir(): string {
    return this.repoRoot;
  }

  /** The orchestrator's own dry-run flag (every run is a dry run when it is set). */
  get dryRun(): boolean {
    return this.deps.config.dryRun;
  }

  /** The model a role runs on (for bookkeeping). */
  modelFor(role: RoleId): string {
    return this.deps.roles[role].model;
  }

  get roles(): Record<RoleId, RoleDefinition> {
    return this.deps.roles;
  }

  private async event(
    runId: string | null,
    type: string,
    severity: "info" | "warning" | "critical",
    message: string,
    details: unknown = null,
  ): Promise<void> {
    await this.deps.store.recordEvent({ runId, type, severity, message: redact(message), details: redactDeep(details), now: this.clock() });
  }

  /** Every notifier payload is redacted here, whatever the notifier implementation does. */
  private async notify(event: NotifyEvent): Promise<void> {
    await this.deps.notifier.notify(redactDeep(event)).catch(() => undefined);
  }

  /**
   * Halts the system. Only the call that actually changes the state notifies, so
   * concurrent runs crossing a cap together send one notification.
   */
  private async halt(reason: string, runId: string | null): Promise<boolean> {
    const first = await this.deps.store.haltOnce(reason, this.clock());
    await this.event(runId, first ? "system_halted" : "halt_reason_added", "critical", reason);
    if (first) await this.notify({ type: "system_halted", reason });
    return first;
  }

  /** Monthly cap: halt, and notify about the cap only if this call halted the system. */
  private async monthlyCapReached(spentMicros: number, runId: string | null): Promise<void> {
    const { config } = this.deps;
    // The stored reason and the event carry a code plus values; the Turkish reports render the sentence.
    const code = encodeMonthlyCapHalt(spentMicros, config.budget.monthlyUsd);
    const first = await this.deps.store.haltOnce(code, this.clock());
    if (!first) return;
    await this.notify({ type: "monthly_cap_reached", spentUsd: toUsd(spentMicros), capUsd: config.budget.monthlyUsd });
    await this.event(runId, "system_halted", "critical", code, { code: "monthly_cap_reached", spentMicros, capUsd: config.budget.monthlyUsd });
    await this.notify({ type: "system_halted", reason: `monthly budget cap reached (${formatUsd(spentMicros)} of $${config.budget.monthlyUsd})` });
  }

  /** Runs one role, taking and releasing the workspace lock around it. */
  async runRole(roleId: RoleId, input: RunInput = {}): Promise<RunResult> {
    const role = this.deps.roles[roleId];
    const halted = await this.refuseIfHalted(roleId, input);
    if (halted) return halted;
    const lockOwner = `${this.deps.config.instanceId}:${randomUUID()}`;
    const lockTtl = role.limits.timeoutMs + STALE_GRACE_MS;
    if (!(await this.deps.store.tryAcquireLock(this.workspaceLockName, lockOwner, lockTtl, this.clock()))) {
      return this.refuse(roleId, input, "workspace_busy");
    }
    try {
      return await this.runRoleLocked(roleId, input);
    } finally {
      await this.deps.store.releaseLock(this.workspaceLockName, lockOwner);
    }
  }

  private base(roleId: RoleId, input: RunInput): RunResult {
    return {
      runId: null,
      role: roleId,
      status: "refused",
      dryRun: this.deps.config.dryRun || input.dryRun === true,
      costUsd: 0,
      text: null,
      structuredOutput: undefined,
      error: null,
      transient: false,
      denials: [],
      changes: [],
      violations: [],
      rolledBack: false,
      unrestorable: [],
      apiUnreachable: false,
      sandboxArtifacts: [],
      fetched: [],
      reportedCostUsd: null,
      usage: { ...ZERO_USAGE },
      costBasis: null,
      durationMs: 0,
    };
  }

  /** Records a refusal that happens before any reservation as a run row with its reason. */
  async refuse(roleId: RoleId, input: RunInput, reason: "halted" | "workspace_busy", detail?: string): Promise<RunResult> {
    const role = this.deps.roles[roleId];
    const now = this.clock();
    const runId = randomUUID();
    await this.deps.store.recordRefusal({
      runId,
      role: roleId,
      model: role.model,
      dryRun: this.deps.config.dryRun || input.dryRun === true,
      inputSummary: redact((input.task ?? STUB_TASKS[roleId]).slice(0, 500)),
      reason,
      period: periodsFor(now, this.deps.config.timeZone),
      now,
    });
    const message = reason === "halted" ? `${roleId} refused: system halted (${detail ?? "no reason"})` : `${roleId} refused: workspace busy`;
    await this.event(runId, "run_refused", "info", message, { reason });
    return { ...this.base(roleId, input), runId, refusedReason: reason, transient: reason === "workspace_busy", error: `refused: ${reason}` };
  }

  private async refuseIfHalted(roleId: RoleId, input: RunInput): Promise<RunResult | null> {
    const state = await this.deps.store.getSystemState();
    return state.halted ? this.refuse(roleId, input, "halted", state.haltedReason ?? undefined) : null;
  }

  /**
   * Runs one role. The caller must hold the workspace lock (runRole does; the content
   * pipeline holds it across run, verification and publish).
   */
  async runRoleLocked(roleId: RoleId, input: RunInput = {}): Promise<RunResult> {
    const { store, config } = this.deps;
    const role = this.deps.roles[roleId];
    const dryRun = config.dryRun || input.dryRun === true;
    const base = this.base(roleId, input);
    const halted = await this.refuseIfHalted(roleId, input);
    if (halted) return halted;

    const now = this.clock();
    const period = periodsFor(now, config.timeZone);
    const reservedMicros = toMicros(role.limits.budgetUsd);
    const runId = randomUUID();
    const caps = { dailyMicros: toMicros(config.budget.dailyUsd), monthlyMicros: toMicros(config.budget.monthlyUsd) };
    // The whole unit must fit before its first run starts: a writer whose verifier cannot be
    // paid for today only produces a draft that is thrown away.
    const followers = (input.followedBy ?? []).map((r) => this.deps.roles[r]);
    if (followers.length > 0) {
      const spend = await store.spend(period);
      const unit = reservedMicros + followers.reduce((sum, r) => sum + toMicros(r.limits.budgetUsd), 0);
      const exempt = role.dailyCapExempt && followers.every((r) => r.dailyCapExempt);
      const fits = decideReservation(unit, spend.day, spend.month, caps, exempt);
      // When this run alone does not fit either, the reservation below refuses it as usual
      // (and a monthly cap halts the system); this check only adds the follow-up runs.
      if (!fits.ok && decideReservation(reservedMicros, spend.day, spend.month, caps, role.dailyCapExempt).ok) {
        await store.recordRefusal({ runId, role: roleId, model: role.model, dryRun, inputSummary: redact((input.task ?? STUB_TASKS[roleId]).slice(0, 500)), reason: fits.reason, period, now });
        const what = say("budget/unit-does-not-fit", { role: roleId, period: fits.reason === "daily_cap" ? "daily" : "monthly", followers: followers.map((r) => r.id).join(" + "), needed: formatUsd(unit) });
        await this.event(runId, "budget_refused", "warning", what, { code: "budget/unit-does-not-fit", spentMicros: spend.day.spentMicros, reservedMicros: spend.day.reservedMicros, unitMicros: unit, followedBy: followers.map((r) => r.id), reason: fits.reason });
        if (fits.reason === "daily_cap") await this.notify({ type: "daily_cap_reached", role: roleId, spentUsd: toUsd(spend.day.spentMicros), capUsd: config.budget.dailyUsd });
        return { ...base, runId, refusedReason: fits.reason, error: `refused: ${fits.reason}` };
      }
    }
    const reservation = await store.reserveRun({
      runId,
      role: roleId,
      model: role.model,
      dryRun,
      inputSummary: redact((input.task ?? STUB_TASKS[roleId]).slice(0, 500)),
      amountMicros: reservedMicros,
      period,
      caps,
      dailyCapExempt: role.dailyCapExempt,
      now,
    });
    if (!reservation.ok) {
      const spend = await store.spend(period);
      if (reservation.reason === "monthly_cap") {
        await this.monthlyCapReached(spend.month.spentMicros, runId);
      } else {
        await this.event(runId, "budget_refused", "warning", `${roleId} refused: daily cap would be exceeded`, {
          spentMicros: spend.day.spentMicros,
          reservedMicros: spend.day.reservedMicros,
        });
        await this.notify({ type: "daily_cap_reached", role: roleId, spentUsd: toUsd(spend.day.spentMicros), capUsd: config.budget.dailyUsd });
      }
      return { ...base, runId, refusedReason: reservation.reason, error: `refused: ${reservation.reason}` };
    }
    // Paths computed for this run (the auditor's judge import closure): denied by the tool
    // guard and the post-run tree check exactly like the role's static deny list.
    const effective = input.extraWriteDeny?.length ? { ...role, writeDeny: [...role.writeDeny, ...input.extraWriteDeny.map(literalGlob)] } : role;
    return this.execute(effective, runId, reservedMicros, input, dryRun, base);
  }

  private async execute(
    role: RoleDefinition,
    runId: string,
    reservedMicros: number,
    input: RunInput,
    dryRun: boolean,
    base: RunResult,
  ): Promise<RunResult> {
    const { store, runtime } = this.deps;
    const denials: ToolDecision[] = [];
    const abort = new AbortController();
    let abortReason: string | null = null;
    const stop = (reason: string) => {
      if (!abort.signal.aborted) {
        abortReason = reason;
        abort.abort();
      }
    };

    let before: TreeSnapshot;
    let artifactBaseline: ArtifactBaseline;
    try {
      before = await this.tree.snapshot();
      artifactBaseline = await captureArtifactBaseline(this.repoRoot);
    } catch (e) {
      const error = `pre-run tree snapshot failed: ${errorMessage(e)}`;
      await store.settleRun({ runId, status: "failed", costMicros: 0, usage: ZERO_USAGE, outcome: null, error, now: this.clock() });
      await this.event(runId, "run_failed", "warning", error);
      return { ...base, runId, status: "failed", error };
    }

    // Wall-clock time of the first tool call: nothing the model does can touch the
    // disk earlier (every tool call passes this guard first).
    let firstGuardAt: number | null = null;
    const check = createRewritingGuard(role, this.repoRoot);
    // Values in the clone's secret-policy files are masked in every tool result and output.
    try {
      registerRepoSecrets(this.repoRoot);
    } catch {
      // best effort: the read policy still applies
    }
    const guard = async (call: ToolCall): Promise<ToolDecision> => {
      firstGuardAt ??= Date.now();
      let decision: ToolDecision;
      try {
        decision = check(call);
      } catch (e) {
        decision = { ok: false, code: "invalid_path", reason: `guard error: ${errorMessage(e)}`, toolName: call.toolName };
      }
      if (!decision.ok) {
        denials.push(decision);
        await this.event(runId, "permission_denied", "warning", `${role.id}: ${call.toolName} denied (${decision.code})`, {
          tool: call.toolName,
          code: decision.code,
          reason: redact(decision.reason),
          input: summarizeInput(call.input),
        });
        if (denials.length >= role.limits.maxDenials) stop(`too many denied tool calls (${denials.length})`);
      }
      return decision;
    };

    // Hard deadline: the abort fires at the role's timeout; a runtime that has not returned
    // killGrace later is abandoned, every process of the run is killed and the run settles.
    const containment = new RunContainment();
    const redactedTools: string[] = [];
    const fetched: FetchedPage[] = [];
    let fetchedBytes = 0;
    const startedMs = Date.now();
    const onToolResult = (r: { toolName: string; input: unknown; output: string }) => {
      if (r.toolName !== "WebFetch" || fetchedBytes >= FETCH_TOTAL_MAX) return;
      const inp = r.input && typeof r.input === "object" ? (r.input as Record<string, unknown>) : {};
      if (typeof inp.url !== "string") return;
      const text = r.output.slice(0, Math.min(FETCH_TEXT_MAX, FETCH_TOTAL_MAX - fetchedBytes));
      fetchedBytes += text.length;
      fetched.push({ url: redact(inp.url).slice(0, 2000), prompt: typeof inp.prompt === "string" ? redact(inp.prompt).slice(0, 1000) : null, text });
    };
    const timer = setTimeout(() => stop(`timeout after ${role.limits.timeoutMs} ms`), role.limits.timeoutMs);
    const onShutdown = () => stop("shutdown requested");
    if (input.signal?.aborted) onShutdown();
    input.signal?.addEventListener("abort", onShutdown, { once: true });
    let forceTimer: NodeJS.Timeout | undefined;
    let forced = false;
    const deadline = new Promise<RuntimeResult>((resolve) => {
      const arm = () => {
        forceTimer = setTimeout(() => {
          forced = true;
          resolve({
            status: "aborted",
            costUsd: null,
            usage: ZERO_USAGE,
            numTurns: 0,
            text: null,
            structuredOutput: undefined,
            errors: [`the runtime did not stop within ${killGraceFor(role.limits.timeoutMs, this.deps.killGraceMs)} ms of the abort; run terminated`],
            transient: false,
            authSource: null,
            apiContact: "unknown",
            firstModelOutputAt: null,
          });
        }, killGraceFor(role.limits.timeoutMs, this.deps.killGraceMs));
      };
      if (abort.signal.aborted) arm();
      else abort.signal.addEventListener("abort", arm, { once: true });
    });
    let result: RuntimeResult;
    try {
      const running = Promise.resolve().then(() =>
        runtime.run({
          runId,
          model: role.model,
          cwd: this.repoRoot,
          systemPrompt: input.instructions ? `${systemPromptFor(role)}\n\n${input.instructions}` : systemPromptFor(role),
          prompt: buildUserPrompt({ task: input.task ?? STUB_TASKS[role.id], data: input.data }),
          tools: role.tools,
          shell: role.shell,
          shellDenyRead: role.shell ? (this.deps.shellDenyRead ?? []) : [],
          shellWritableDirs: role.shell ? role.writeGlobs.map((g) => g.split("/")[0]!).filter((d, i, a) => a.indexOf(d) === i) : [],
          maxTurns: role.limits.maxTurns,
          maxBudgetUsd: Math.max(0.01, role.limits.budgetUsd * SDK_BUDGET_HEADROOM),
          outputSchema: input.outputSchema,
          guard,
          signal: abort.signal,
          containment,
          onOutputRedacted: (tool) => void redactedTools.push(tool),
          onToolResult,
        }),
      );
      running.catch(() => undefined); // an abandoned runtime may still reject later
      result = await Promise.race([running, deadline]);
    } catch (e) {
      result = {
        status: "error",
        costUsd: null,
        usage: ZERO_USAGE,
        numTurns: 0,
        text: null,
        structuredOutput: undefined,
        errors: [errorMessage(e)],
        transient: false,
        authSource: null,
        apiContact: "unknown",
        firstModelOutputAt: null,
      };
    } finally {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      input.signal?.removeEventListener("abort", onShutdown);
      // On every exit path: nothing the run started outlives it.
      await containment.terminate().catch(() => undefined);
    }
    if (forced && !abortReason) abortReason = "terminated after the hard deadline";
    result = { ...result, usage: sanitizeUsage(result.usage), text: typeof result.text === "string" ? redact(result.text) : null, structuredOutput: redactDeep(result.structuredOutput) };

    // The runtime's own start-up stubs are removed by an exact rule before the tree
    // check, so they are neither reported as the model's writes nor hide one.
    let artifacts: ArtifactCleanup = { removed: [], restored: [], kept: [] };
    let treeError: string | null = null;
    try {
      const acted = [firstGuardAt as number | null, result.firstModelOutputAt].filter((x): x is number => x !== null);
      artifacts = await cleanupRuntimeArtifacts(this.repoRoot, artifactBaseline, acted.length ? Math.min(...acted) : null);
    } catch (e) {
      treeError = `runtime stub cleanup failed: ${errorMessage(e)}`;
    }

    // Layer (b): independent check of what actually changed on disk.
    let changes: TreeChange[] = [];
    let violations: string[] = [];
    let unrestorable: string[] = [];
    let rolledBack = false;
    if (!treeError) {
      try {
        const after = await this.tree.snapshot();
        // A file put back byte-for-byte (the runtime's .git/info/exclude block) is not a change.
        changes = (await this.tree.diff(before, after)).filter((c) => !(c.kind === "modified" && artifacts.restored.includes(c.path)));
        violations = changes.filter((c) => !checkWrite(c.path, role.writeGlobs, role.writeDeny).ok).map((c) => c.path);
        // Inside the allowlist, only regular files with normal modes may be added or changed,
        // and the run must stay within the size and count limits.
        for (const c of changes) {
          if (c.kind === "deleted" || violations.includes(c.path)) continue;
          const sig = before.files.get(c.path);
          // lstat signature "f:size:ctime:mtime:ino:mode:nlink" (tree-guard.ts)
          const wasExecutable = sig?.startsWith("f:") === true && (Number(sig.split(":").at(-2)) & 0o111) !== 0;
          if (unsafeFileReasons(this.repoRoot, c.path, { wasExecutable }).length > 0) violations.push(c.path);
        }
        const limitProblems = checkRunLimits(
          changes.map((c) => ({ path: c.path, size: c.kind === "deleted" ? null : fileState(this.repoRoot, c.path).size })),
          this.deps.limits ?? DEFAULT_RUN_LIMITS,
        );
        for (const p of limitProblems) violations.push(`limit: ${p}`);
        if (changes.length > 0 && (violations.length > 0 || result.status !== "success")) {
          unrestorable = (await this.tree.restore(before, changes)).unrestorable;
          rolledBack = true;
        }
      } catch (e) {
        treeError = `post-run tree check failed: ${errorMessage(e)}`;
      }
    }

    const aborted = abortReason as string | null;
    const apiUnreachable = result.apiContact === "none" && !aborted;
    let status: RunStatus;
    if (violations.length > 0 || treeError) status = "violation";
    else if (result.status === "budget_exceeded") status = "budget_exceeded";
    else if (result.status === "success" && !aborted) status = "succeeded";
    else status = "failed";

    // A run that provably never reached the API costs nothing. Otherwise an unknown or
    // invalid cost (crash, abort before a result, NaN, negative, infinite) is charged at the
    // full reservation, and a cost implausibly low for the tokens used is replaced by the
    // token-based estimate.
    const charge = apiUnreachable ? { micros: 0, basis: "reported" as const } : chargeableMicros(result.costUsd, reservedMicros, role.model, result.usage);
    const costMicros = charge.micros;
    const error =
      status === "succeeded"
        ? null
        : redact(
            [apiUnreachable ? `api_unreachable (${result.noContactReason ?? "network"})` : null, aborted, treeError, ...result.errors]
              .filter((x): x is string => Boolean(x))
              .join("; ") || result.status,
          );
    const transient = status === "failed" && result.transient;
    const outcome = redactDeep({
      runtimeStatus: result.status,
      numTurns: result.numTurns,
      authSource: result.authSource,
      dryRun,
      changedPaths: changes.map((c) => `${c.kind}:${c.path}`).slice(0, 200),
      violations,
      rolledBack,
      unrestorable,
      denials: denials.length,
      costKnown: charge.basis === "reported" || apiUnreachable,
      costBasis: charge.basis,
      apiContact: result.apiContact,
      apiUnreachable,
      ...(apiUnreachable ? { noContactReason: result.noContactReason ?? "network" } : {}),
      transient,
      forcedTermination: forced,
      outputRedactedFor: [...new Set(redactedTools)],
      runtimeArtifactsRemoved: artifacts.removed,
      runtimeArtifactsKept: artifacts.kept,
    });
    const settle = { runId, status: status as Exclude<RunStatus, "running" | "refused">, costMicros, usage: result.usage, outcome, error, now: this.clock() };
    let summary;
    try {
      summary = await store.settleRun(settle);
    } catch (e) {
      // Settlement must never leave the run "running" with its reservation held: retry once
      // with the reservation as the cost and a minimal outcome.
      summary = await store.settleRun({ ...settle, costMicros: reservedMicros, usage: ZERO_USAGE, outcome: { settleRetry: true }, error: redact(`${error ?? ""}; settlement retried: ${errorMessage(e)}`) });
    }
    if (redactedTools.length > 0) {
      await this.event(runId, "tool_output_redacted", "warning", `${role.id}: secrets were masked in ${redactedTools.length} tool result(s)`, { tools: [...new Set(redactedTools)] });
    }
    if (charge.basis === "estimate") {
      await this.event(runId, "cost_estimated", "warning", `${role.id}: reported cost was implausibly low for the tokens used; charged the estimate ${formatUsd(costMicros)}`, { reportedUsd: result.costUsd, estimateUsd: "estimateUsd" in charge ? charge.estimateUsd : null });
    }

    if (artifacts.removed.length > 0 || artifacts.restored.length > 0) {
      await this.event(runId, "runtime_artifacts_removed", "info", `${role.id}: removed ${artifacts.removed.length} runtime start-up stub(s)`, {
        removed: artifacts.removed,
        restored: artifacts.restored,
        kept: artifacts.kept,
      });
    }
    if (violations.length > 0 || treeError) {
      await this.event(runId, "tree_violation", "critical", `${role.id} changed paths outside its allowlist`, {
        violations,
        rolledBack,
        unrestorable,
        treeError,
      });
      await this.notify({ type: "run_violation", runId, role: role.id, paths: violations, restored: unrestorable.length === 0 && !treeError });
    }
    if (unrestorable.length > 0 || treeError) {
      await this.halt(`run ${runId} left changes that could not be verified or restored`, runId);
    }
    if (status === "budget_exceeded") {
      await this.event(runId, "run_budget_exceeded", "warning", `${role.id} stopped at its per-run cap`, { costMicros });
      await this.notify({ type: "run_budget_exceeded", runId, role: role.id, costUsd: toUsd(costMicros), capUsd: role.limits.budgetUsd });
    } else if (status === "failed" && apiUnreachable) {
      await this.event(runId, "api_unreachable", "warning", `${role.id} could not reach the API (${result.noContactReason ?? "network"}); nothing was charged`, {
        reason: result.noContactReason ?? "network",
        error: (error ?? "").slice(0, 300),
      });
      await this.notifyIfRepeatedlyUnreachable(role.id, result.noContactReason ?? "network", error ?? "");
    } else if (status === "failed") {
      await this.event(runId, "run_failed", "warning", `${role.id} failed: ${error ?? "unknown"}`);
      if (!result.transient) await this.notify({ type: "run_failed", runId, role: role.id, error: error ?? "unknown" });
    }
    if (costMicros > reservedMicros) {
      await this.event(runId, "budget_overrun", "warning", `${role.id} cost ${formatUsd(costMicros)} above its reservation`);
    }
    if (summary.month.spentMicros >= toMicros(this.deps.config.budget.monthlyUsd)) {
      await this.monthlyCapReached(summary.month.spentMicros, runId);
    }

    return {
      ...base,
      runId,
      status,
      costUsd: toUsd(costMicros),
      text: result.text,
      structuredOutput: result.structuredOutput,
      error,
      transient,
      denials,
      changes,
      violations,
      rolledBack,
      unrestorable,
      apiUnreachable,
      sandboxArtifacts: artifacts.removed,
      fetched,
      reportedCostUsd: typeof result.costUsd === "number" && Number.isFinite(result.costUsd) ? result.costUsd : null,
      usage: result.usage,
      costBasis: charge.basis,
      durationMs: Date.now() - startedMs,
    };
  }

  /**
   * An unreachable API is retried by the scheduler; when it keeps happening (the last N
   * finished runs all failed to reach it, an authentication failure at once) the operator
   * is notified. The system is never halted for it.
   */
  private async notifyIfRepeatedlyUnreachable(role: RoleId, reason: "network" | "auth", error: string): Promise<void> {
    const n = this.deps.unreachableNotifyAfter ?? DEFAULT_UNREACHABLE_NOTIFY_AFTER;
    const finished = (await this.deps.store.recentRuns(n * 4)).filter((r) => r.status !== "running" && r.status !== "refused").slice(0, n);
    let consecutive = 0;
    for (const r of finished) {
      if (!outcomeFlag(r.outcome, "apiUnreachable")) break;
      consecutive += 1;
    }
    if (reason === "auth" || consecutive === n) {
      await this.notify({ type: "api_unreachable", role, reason, consecutive, error: error.slice(0, 300) });
    }
  }

  /**
   * Marks runs whose process died as crashed and releases their reservations,
   * charging the full reservation since the real cost is unknown.
   */
  async recoverStaleRuns(): Promise<number> {
    const maxTimeout = Math.max(...Object.values(this.deps.roles).map((r) => r.limits.timeoutMs));
    const now = this.clock();
    const stale = await this.deps.store.staleRuns(new Date(now.getTime() - maxTimeout - STALE_GRACE_MS));
    for (const run of stale) {
      await this.deps.store.settleRun({
        runId: run.id,
        status: "crashed",
        costMicros: run.reservedMicros,
        usage: ZERO_USAGE,
        outcome: { recovered: true },
        error: "process died during the run; reservation charged in full; the working tree may hold partial changes",
        now,
      });
      await this.event(run.id, "run_crashed", "warning", `${run.role} run ${run.id} was left running and has been marked crashed`);
    }
    return stale.length;
  }
}
