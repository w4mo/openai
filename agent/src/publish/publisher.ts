/**
 * GitPublisher: the orchestrator-side publish step. The model never runs git.
 *
 * Guards, in order, before anything is touched: run id shape, system halted,
 * code changes paused (code flow only), the run record (role, succeeded, not a
 * dry run), the dedicated-clone checks, the workspace lock. A dry run (global,
 * per call, per run record, or local mode) only reads and reports.
 *
 * Content flow:  status -> allowlist check -> file checks (regular files only, normal
 *   modes, no symlinks/gitlinks/devices) -> size and count limits -> entity pre-check ->
 *   verification check (every changed path needs an approving verdict whose content hash
 *   matches the file now) -> gate -> re-check tree (names, content hashes, modes, tree id)
 *   -> re-check once more immediately before `add -- <paths>` -> check the staged set
 *   (each entry's mode is 100644 and its blob id is the approved hash) -> commit -> push
 *   HEAD:main (never forced; before every push the commit the run was based on must still
 *   be an ancestor of origin/main, else the remote was rewound: abort, resync, requeue; on
 *   non-fast-forward: fetch, rebase, re-gate, retry).
 * Code flow:     file checks and limits -> branch -> add/commit -> check the staged set ->
 *   gates -> merge --no-ff -> push (same ancestry check) -> health check -> automatic
 *   revert commit + pause on failure.
 *
 * Why a merge commit for code: one commit (the merge) is the unit that was
 * gated and deployed, so reverting it with `git revert -m 1` undoes the whole
 * auditor change even if the branch had several commits, and history shows
 * what was gated as one unit. History is never rewritten on main.
 *
 * Any failure after the tree was touched ends with the clone hard-reset to
 * origin/main, so nothing partial survives for the next run.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Notifier, NotifyEvent } from "../notify.js";
import { addedAffiliationClaims } from "../policy/affiliation.js";
import { checkEntityChange, isEntityPath } from "../policy/entity-check.js";
import { checkHubChange, DEFAULT_HUB_CHECK, isHubPath } from "../policy/hub-check.js";
import { checkRunLimits, DEFAULT_ENTITY_MAX_PRICE_FACTOR, DEFAULT_RUN_LIMITS } from "../policy/limits.js";
import { checkWrite } from "../policy/paths.js";
import type { RoleId } from "../roles/ids.js";
import type { RoleDefinition } from "../roles/registry.js";
import type { RunRecord, Store } from "../store/types.js";
import { fileState, unsafeFileReasons } from "../tree/file-state.js";
import { TreeGuard } from "../tree/tree-guard.js";
import { errorMessage, redactDeep } from "../util/redact.js";
import { remoteHasCredentials, type PublishConfig } from "./config.js";
import { ExecGit, redactUrls, type GitRunner } from "./git.js";
import { NpmGateRunner } from "./gates.js";
import {
  buildContentCommitMessage,
  buildRevertMessage,
  isSafeRunId,
  sanitizeLine,
} from "./sanitize.js";
import {
  BUILD_GATE,
  CONTENT_CHECK_GATE,
  type GateResult,
  type GateRunner,
  type PublishOptions,
  type PublishResult,
  type Publisher,
  type PublishStatusReport,
} from "./types.js";

export interface GitPublisherDeps {
  config: PublishConfig;
  repoDir: string;
  roles: Record<RoleId, RoleDefinition>;
  store: Store;
  notifier: Notifier;
  /** Global dry run from AgentConfig. */
  dryRun: boolean;
  instanceId?: string;
  git?: GitRunner;
  gates?: GateRunner;
  clock?: () => Date;
  /** Set false if the caller already holds the workspace lock. */
  useLock?: boolean;
  /** Receives every git argument array (audit, tests). */
  onGitCommand?: (args: readonly string[]) => void;
}

class Refusal extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Change {
  path: string;
  deleted: boolean;
}

interface Ctx {
  runId: string;
  dryRun: boolean;
  run: RunRecord;
  sourcesCount: number;
  /** HEAD when the publish started: the synced commit the run's work sits on. */
  base: string;
  /** Content flow: an entity-only change set (no post) is acceptable. */
  entityOnly: boolean;
  /** Content flow: a hub refresh (hub overviews, possibly entity data, no post). */
  hubRefresh: boolean;
}

/**
 * The only paths the report flow ever stages: the opt-in redacted public summaries
 * (reports/public/daily|monthly). Full daily, monthly and audit reports hold spend, halts and
 * Search Console data and are kept in the agent's state directory, never committed (C2).
 */
const REPORT_PATH_RE = /^reports\/public\/(?:daily\/\d{4}-\d{2}-\d{2}|monthly\/\d{4}-\d{2})\.md$/;
export const isPublishableReportPath = (p: string): boolean => REPORT_PATH_RE.test(p);
const REPORT_MAX_BYTES = 512 * 1024;

// [\s\S] not `.`: a hostile file name may contain a newline.
const POST_RE = /^content\/posts\/[\s\S]+\.mdx$/;
// A push that lost a RACE: git says the ref is behind ("[rejected] (non-fast-forward)" or
// "(fetch first)"). "failed to push some refs" is printed for EVERY refused push and says nothing
// about why; a "[remote rejected]" line is the remote's own decision (pre-receive hook,
// protected branch), which another re-sync cannot change.
const NON_FF_RE = /non-fast-forward|\(fetch first\)|updates were rejected because|\(stale info\)/i;
const REMOTE_REFUSED_RE = /\[remote rejected\]|pre-receive hook declined|hook declined|protected branch|GH006|GH013|permission denied|\b403\b/i;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

export function normalizeRemoteUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
}

export class GitPublisher implements Publisher {
  private readonly cfg: PublishConfig;
  private readonly repoDir: string;
  private readonly git: GitRunner;
  private readonly gates: GateRunner;
  private readonly clock: () => Date;

  constructor(private readonly deps: GitPublisherDeps) {
    this.cfg = deps.config;
    this.repoDir = fs.realpathSync.native(deps.repoDir);
    this.clock = deps.clock ?? (() => new Date());
    this.git =
      deps.git ??
      new ExecGit(this.repoDir, {
        author: this.cfg.author,
        sshCommand: sshCommandFor(this.cfg),
        onCommand: deps.onGitCommand,
      });
    this.gates = deps.gates ?? new NpmGateRunner(this.repoDir);
  }

  // ---- audit helpers -------------------------------------------------------

  private async event(runId: string | null, type: string, severity: "info" | "warning" | "critical", message: string, details: unknown = null) {
    const safeDetails = details === null ? null : (JSON.parse(redactUrls(JSON.stringify(details))) as unknown);
    await this.deps.store.recordEvent({ runId, type, severity, message: redactUrls(sanitizeLine(message, 500)), details: safeDetails, now: this.clock() });
  }

  private async refuse(runId: string | null, code: string, message: string, extra: Partial<PublishResult> = {}): Promise<PublishResult> {
    await this.event(runId, "publish_refused", "warning", `publish refused (${code}): ${message}`, { code, ...extra });
    return { status: "refused", reason: code, message, runId, ...extra };
  }

  private async fail(runId: string | null, role: string, status: "failed" | "gate_failed", reason: string, message: string, extra: Partial<PublishResult> = {}): Promise<PublishResult> {
    const safe = redactUrls(message);
    await this.event(runId, "publish_failed", "warning", `publish failed (${reason}): ${safe}`, { reason, ...extra });
    await this.notify({ type: "publish_failed", runId, role, reason: `${reason}: ${sanitizeLine(safe, 300)}` });
    return { status, reason, message: safe, runId, ...extra };
  }

  /** Every notifier payload is redacted here, whatever the notifier implementation does. */
  private async notify(event: NotifyEvent): Promise<void> {
    await this.deps.notifier.notify(redactDeep(event)).catch(() => undefined);
  }

  // ---- git helpers ---------------------------------------------------------

  private async out(args: readonly string[]): Promise<string> {
    return (await this.git.run(args)).stdout.trim();
  }

  /** Throws Refusal unless repoDir is the dedicated clone we were configured for. */
  async assertRepo(): Promise<void> {
    const inside = await this.git.run(["rev-parse", "--is-inside-work-tree"], { allowFail: true });
    if (inside.code !== 0 || inside.stdout.trim() !== "true") throw new Refusal("not_a_git_repo", "AGENT_REPO_DIR is not a git working tree");
    if (this.cfg.mode !== "remote") return;

    if (!this.cfg.dedicatedClone) throw new Refusal("not_dedicated", "AGENT_REPO_DEDICATED is not set; refusing to reset a clone that is not declared dedicated");
    const top = fs.realpathSync.native(await this.out(["rev-parse", "--show-toplevel"]));
    if (top !== this.repoDir) throw new Refusal("not_clone_root", "AGENT_REPO_DIR is not the root of its git repository");
    const gitDir = fs.realpathSync.native(path.resolve(this.repoDir, await this.out(["rev-parse", "--absolute-git-dir"])));
    const common = fs.realpathSync.native(path.resolve(this.repoDir, await this.out(["rev-parse", "--git-common-dir"])));
    if (gitDir !== common) throw new Refusal("linked_worktree", "AGENT_REPO_DIR is a linked worktree of another repository");
    const remotes = (await this.out(["remote"])).split("\n").filter(Boolean);
    if (remotes.length !== 1 || remotes[0] !== this.cfg.remote) throw new Refusal("unexpected_remotes", `expected exactly one remote named ${this.cfg.remote}`);
    const url = await this.out(["remote", "get-url", this.cfg.remote]);
    if (remoteHasCredentials(url)) throw new Refusal("credentials_in_remote", "the remote URL contains credentials; use a deploy key");
    if (!this.cfg.expectedRemoteUrl || normalizeRemoteUrl(url) !== normalizeRemoteUrl(this.cfg.expectedRemoteUrl)) {
      throw new Refusal("wrong_remote", `origin is ${redactUrls(url)}, which is not the configured AGENT_GIT_REMOTE`);
    }
  }

  /** Fetch, hard reset to origin/main, clean, drop agent branches. Only ever in remote mode. */
  private async syncToRemote(): Promise<string> {
    const { remote, branch } = this.cfg;
    await this.git.run(["rebase", "--abort"], { allowFail: true });
    await this.git.run(["merge", "--abort"], { allowFail: true });
    await this.git.run(["revert", "--abort"], { allowFail: true });
    await this.git.run(["fetch", remote, branch]);
    await this.git.run(["checkout", "--force", "-B", branch, `${remote}/${branch}`]);
    await this.git.run(["reset", "--hard", `${remote}/${branch}`]);
    // No -x: ignored files (node_modules, .env, build output) are not ours to delete, and never staged.
    await this.git.run(["clean", "-fd"]);
    const branches = (await this.out(["for-each-ref", "--format=%(refname:short)", "refs/heads/agent/"])).split("\n").filter(Boolean);
    for (const b of branches) await this.git.run(["branch", "-D", b]);
    return this.out(["rev-parse", "HEAD"]);
  }

  private async cleanup(): Promise<boolean> {
    if (this.cfg.mode !== "remote") return false;
    try {
      await this.syncToRemote();
      return true;
    } catch {
      return false;
    }
  }

  private async changes(): Promise<Change[]> {
    const raw = (await this.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"])).stdout;
    const tokens = raw.split("\0");
    const out: Change[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.length < 4) continue;
      const xy = t.slice(0, 2);
      const p = t.slice(3);
      if (/[RC]/.test(xy)) {
        out.push({ path: p, deleted: false });
        const orig = tokens[++i];
        if (orig) out.push({ path: orig, deleted: xy.includes("R") });
      } else out.push({ path: p, deleted: xy.includes("D") });
    }
    return out;
  }

  private static key(changes: readonly Change[]): string {
    return changes.map((c) => `${c.deleted ? "-" : "+"}${c.path}`).sort().join("\0");
  }

  private async stageExactly(paths: readonly string[]): Promise<void> {
    await this.git.run(["add", "--", ...paths]);
    const staged = (await this.git.run(["diff", "--cached", "--name-only", "-z"])).stdout.split("\0").filter(Boolean);
    const want = new Set(paths);
    const extra = staged.filter((p) => !want.has(p));
    if (extra.length > 0) throw new Refusal("unexpected_staged", `index holds paths that were not selected: ${extra.slice(0, 5).join(", ")}`);
    if (staged.length === 0) throw new Refusal("nothing_staged", "nothing was staged");
  }

  /** Push HEAD to main. Never forced. Returns ok, or the reason. */
  private async pushOnce(): Promise<{ ok: true } | { ok: false; nonFastForward: boolean; detail: string }> {
    const { remote, branch } = this.cfg;
    const r = await this.git.run(["push", "--porcelain", remote, `HEAD:refs/heads/${branch}`], { allowFail: true });
    if (r.code === 0) return { ok: true };
    const text = `${r.stderr}\n${r.stdout}`;
    const clean = redactUrls(text);
    // What the remote said ("remote: ..." lines: the hook's message) comes first; else the tail of the output.
    const remoteSaid = clean.split("\n").filter((l) => /^remote:/i.test(l.trim()) && l.replace(/^remote:\s*/i, "").trim() !== "");
    const lines = remoteSaid.length > 0 ? remoteSaid.map((l) => l.replace(/^remote:\s*/i, "").trim()) : clean.trim().split("\n").slice(-3);
    return { ok: false, nonFastForward: NON_FF_RE.test(text) && !REMOTE_REFUSED_RE.test(text), detail: `the remote refused the push: ${lines.join(" | ")}`.slice(0, 400) };
  }

  /**
   * Pushes the current HEAD (our unpushed commits sit on top of origin/main).
   * On non-fast-forward: fetch, rebase onto origin/main, re-run the gate, retry.
   */
  private async pushWithResync(regate: () => Promise<GateResult>, base: string): Promise<{ ok: true } | { ok: false; reason: string; detail: string; gate?: GateResult }> {
    const { remote, branch } = this.cfg;
    for (let attempt = 0; ; attempt++) {
      const rewound = await this.remoteRewound(base);
      if (rewound) return { ok: false, reason: "remote_rewound", detail: rewound };
      const r = await this.pushOnce();
      if (r.ok) return { ok: true };
      if (!r.nonFastForward) return { ok: false, reason: "push_failed", detail: r.detail };
      if (attempt >= this.cfg.pushRetries) return { ok: false, reason: "non_fast_forward_exhausted", detail: `still behind ${remote}/${branch} after ${attempt} re-syncs` };
      await this.git.run(["fetch", remote, branch]);
      const rb = await this.git.run(["rebase", `${remote}/${branch}`], { allowFail: true });
      if (rb.code !== 0) {
        await this.git.run(["rebase", "--abort"], { allowFail: true });
        return { ok: false, reason: "rebase_conflict", detail: "could not re-apply the commit on the new origin/main" };
      }
      const g = await regate();
      if (!g.ok) return { ok: false, reason: "gate_failed_after_resync", detail: `${g.failedGate}: ${g.output.slice(-300)}`, gate: g };
    }
  }

  /**
   * Fetches and checks that `base` (the commit prepare() synced to, which the run's work
   * sits on) is still an ancestor of origin/main. If not, someone rewound main (a force
   * push removing commits): pushing now would fast-forward the removed commits back.
   * Returns a reason when rewound, null when safe.
   */
  private async remoteRewound(base: string): Promise<string | null> {
    const { remote, branch } = this.cfg;
    await this.git.run(["fetch", remote, branch]);
    const ok = await this.git.run(["merge-base", "--is-ancestor", base, `${remote}/${branch}`], { allowFail: true });
    if (ok.code === 0) return null;
    return `${remote}/${branch} no longer contains ${base.slice(0, 12)} (history was rewritten); nothing was pushed`;
  }

  /** Mode of a path in HEAD ("100644", "100755", ...) or null when HEAD does not have it. */
  private async headMode(rel: string): Promise<string | null> {
    const r = await this.git.run(["ls-tree", "-z", "HEAD", "--", rel], { allowFail: true });
    const m = /^(\d{6}) /.exec(r.stdout);
    return r.code === 0 && m ? m[1]! : null;
  }

  /** Text of a path in HEAD, or null. */
  private async headText(rel: string): Promise<string | null> {
    const r = await this.git.run(["cat-file", "blob", `HEAD:${rel}`], { allowFail: true });
    return r.code === 0 ? r.stdout : null;
  }

  /** Paths (added or changed) that are not regular files with a normal mode, with reasons. */
  private async unsafeFiles(changes: readonly Change[], opts: { allowExistingExecutable: boolean }): Promise<string[]> {
    const out: string[] = [];
    for (const c of changes) {
      if (c.deleted) continue;
      const wasExecutable = opts.allowExistingExecutable && (await this.headMode(c.path)) === "100755";
      const reasons = unsafeFileReasons(this.repoDir, c.path, { wasExecutable });
      if (reasons.length > 0) out.push(`${c.path}: ${reasons.join(", ")}`);
    }
    return out;
  }

  private limitProblems(changes: readonly Change[]): string[] {
    return checkRunLimits(
      changes.map((c) => ({ path: c.path, size: c.deleted ? null : fileState(this.repoDir, c.path).size })),
      this.cfg.limits ?? DEFAULT_RUN_LIMITS,
    );
  }

  /** Content state of every changed path (kind, mode, blob id): what the gate must not change. */
  private stateOf(changes: readonly Change[]): string {
    return changes
      .map((c) => {
        const s = fileState(this.repoDir, c.path);
        return `${c.path}\0${s.kind}:${s.mode}:${s.hash ?? "-"}`;
      })
      .sort()
      .join("\n");
  }

  /**
   * Checks what `git add` put into the index: only the expected paths, each with mode
   * 100644 (100755 only if HEAD already had it so), and, where given, exactly the expected
   * blob id (the content that was approved).
   */
  private async verifyStaged(expected: ReadonlyMap<string, string | null>): Promise<string[]> {
    const raw = (await this.git.run(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev"])).stdout.split("\0");
    const problems: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const head = raw[i]!;
      const p = raw[i + 1]!;
      const m = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(head);
      if (!m) continue;
      seen.add(p);
      const [, srcMode, dstMode, , dstSha, status] = m;
      if (!expected.has(p)) {
        problems.push(`${p}: staged but not selected`);
        continue;
      }
      if (status === "D") {
        if (expected.get(p) !== null) problems.push(`${p}: staged as a deletion`);
        continue;
      }
      if (!(dstMode === "100644" || (dstMode === "100755" && srcMode === "100755"))) problems.push(`${p}: staged with mode ${dstMode}`);
      const want = expected.get(p);
      if (want && dstSha !== want) problems.push(`${p}: staged content differs from the approved content`);
    }
    for (const p of expected.keys()) if (!seen.has(p)) problems.push(`${p}: not staged`);
    return problems;
  }

  // ---- guards --------------------------------------------------------------

  private async guarded(
    kind: "content" | "code",
    opts: PublishOptions,
    body: (ctx: Ctx) => Promise<PublishResult>,
  ): Promise<PublishResult> {
    const { store } = this.deps;
    const role = kind === "content" ? "writer" : "auditor";
    const runId = opts.runId;
    if (typeof runId !== "string" || !isSafeRunId(runId)) return this.refuse(null, "invalid_run_id", "run id has an unexpected shape");
    const state = await store.getSystemState();
    if (state.halted) return this.refuse(runId, "halted", `system halted (${sanitizeLine(state.haltedReason ?? "no reason")})`);
    if (kind === "code" && state.codeChangesPaused) {
      return this.refuse(runId, "code_changes_paused", `code changes paused (${sanitizeLine(state.codeChangesPausedReason ?? "no reason")})`);
    }
    const run = await store.getRun(runId);
    if (!run) return this.refuse(runId, "run_not_found", "no such run");
    if (run.role !== role) return this.refuse(runId, "wrong_role", `a ${run.role} run cannot use the ${kind} flow`);
    if (run.status !== "succeeded") return this.refuse(runId, "run_not_succeeded", `run status is ${run.status}`);
    try {
      await this.assertRepo();
    } catch (e) {
      if (e instanceof Refusal) return this.refuse(runId, e.code, e.message);
      return this.fail(runId, role, "failed", "repo_check_failed", errorMessage(e));
    }

    const localMode = this.cfg.mode !== "remote";
    const dryRun = opts.dryRun === true || this.deps.dryRun || run.dryRun || localMode;
    const base = (await this.git.run(["rev-parse", "HEAD"], { allowFail: true })).stdout.trim();
    const ctx: Ctx = { runId, dryRun, run, sourcesCount: opts.sourcesCount ?? 0, base, entityOnly: kind === "content" && opts.entityOnly === true, hubRefresh: kind === "content" && opts.hubRefresh === true };

    const lockName = `workspace:${this.repoDir}`;
    const owner = `${this.deps.instanceId ?? "publisher"}:publish:${randomUUID()}`;
    const useLock = this.deps.useLock !== false;
    if (useLock && !(await store.tryAcquireLock(lockName, owner, 90 * 60_000, this.clock()))) {
      return this.refuse(runId, "workspace_busy", "another run holds the workspace lock");
    }
    try {
      return await body(ctx);
    } catch (e) {
      if (!dryRun) await this.cleanup();
      if (e instanceof Refusal) return this.refuse(runId, e.code, e.message);
      return this.fail(runId, role, "failed", "publish_error", errorMessage(e));
    } finally {
      if (useLock) await store.releaseLock(lockName, owner);
    }
  }

  private async dryResult(ctx: Ctx, kind: string, wouldDo: string[], extra: Partial<PublishResult> = {}): Promise<PublishResult> {
    const why = this.cfg.mode !== "remote" ? " (local mode: never changes the repository)" : "";
    await this.event(ctx.runId, "publish_dry_run", "info", `dry run${why}: ${kind} publish would ${wouldDo.length} steps`, { wouldDo, ...extra });
    return { status: "dry_run", runId: ctx.runId, wouldDo, ...extra };
  }

  // ---- public API ----------------------------------------------------------

  async prepare(): Promise<{ synced: boolean; head: string | null }> {
    await this.assertRepo();
    if (this.cfg.mode !== "remote") return { synced: false, head: null };
    const head = await this.syncToRemote();
    return { synced: true, head };
  }

  async publishContent(opts: PublishOptions): Promise<PublishResult> {
    return this.guarded("content", opts, (ctx) => this.contentFlow(ctx));
  }

  private contentGates() {
    return this.cfg.buildInContentGate ? [CONTENT_CHECK_GATE, BUILD_GATE] : [CONTENT_CHECK_GATE];
  }

  // ---- content flow --------------------------------------------------------

  private async contentFlow(ctx: Ctx): Promise<PublishResult> {
    const { store } = this.deps;
    const globs = this.deps.roles.writer.writeGlobs;
    const before = await this.changes();
    if (before.length === 0) {
      await this.event(ctx.runId, "publish_nothing", "info", "writer run left no changes to publish");
      return { status: "nothing_to_publish", runId: ctx.runId };
    }
    const rejected = before.filter((c) => !checkWrite(c.path, globs).ok).map((c) => c.path);
    if (rejected.length > 0) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "unexpected_changes", `${rejected.length} changed path(s) are outside the writer allowlist`, { paths: rejected.slice(0, 20) });
    }
    const posts = before.filter((c) => POST_RE.test(c.path));
    if (posts.some((c) => c.deleted)) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "post_deletion", "the writer flow never deletes published posts");
    }
    // Hub overviews change only in a declared hub refresh, are never deleted, and a hub
    // refresh carries no post.
    const hubs = before.filter((c) => isHubPath(c.path));
    if (hubs.some((c) => c.deleted)) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "hub_deletion", "the writer flow never deletes a hub overview");
    }
    if (hubs.length > 0 && (!ctx.hubRefresh || posts.length > 0)) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "unexpected_hub_change", "hub overviews change only in a hub refresh, without posts", { paths: hubs.map((c) => c.path).slice(0, 20) });
    }
    // An entity-only change set is accepted only when the pipeline declared it AND every
    // change is entity data; a hub refresh only when every change is a hub or entity data
    // and at least one hub changed; anything else without a post is refused as before.
    const entityOnly = ctx.entityOnly && before.every((c) => isEntityPath(c.path));
    const hubOnly = ctx.hubRefresh && hubs.length > 0 && before.every((c) => isHubPath(c.path) || isEntityPath(c.path));
    if (posts.length === 0 && !entityOnly && !hubOnly) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "no_post", "content changes without a post are not published by the writer flow");
    }
    // Posts and entity data are never executable, so no HEAD lookup is needed here.
    const unsafe = await this.unsafeFiles(before, { allowExistingExecutable: false });
    if (unsafe.length > 0) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "unsafe_file", `${unsafe.length} changed path(s) are not plain regular files`, { paths: unsafe.slice(0, 20) });
    }
    const limits = this.limitProblems(before);
    if (limits.length > 0) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "limits_exceeded", limits.join("; "));
    }
    // Every staged path (posts AND entity data) needs an approving verdict for exactly the
    // content it has now: the latest verdict must be "approved" and carry this blob id.
    const approved = new Map<string, string>();
    const unverified: string[] = [];
    for (const c of before) {
      const vs = (await store.verificationsFor(c.path)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.attempt - b.attempt);
      const last = vs.at(-1);
      const hash = c.deleted ? null : fileState(this.repoDir, c.path).hash;
      if (c.deleted || last?.verdict !== "approved" || !last.contentHash || last.contentHash !== hash) unverified.push(c.path);
      else approved.set(c.path, hash!);
    }
    if (unverified.length > 0) {
      if (!ctx.dryRun) await this.cleanup();
      return this.refuse(ctx.runId, "not_verified", "a changed file has no approving verification of its current content", { paths: unverified });
    }

    const paths = before.map((c) => c.path);
    const message = buildContentCommitMessage({
      runId: ctx.runId,
      slugs:
        posts.length > 0
          ? posts.map((c) => path.posix.basename(c.path, ".mdx"))
          : before.map((c) => (isHubPath(c.path) ? `hub-${c.path.split("/")[2]}-${path.posix.basename(c.path, ".mdx")}` : `data-${path.posix.basename(c.path, ".json")}`)),
      sourcesCount: ctx.sourcesCount,
    });

    if (ctx.dryRun) {
      return this.dryResult(
        ctx,
        "content",
        [
          `run gate: ${this.contentGates().map((g) => g.name).join(", ")}`,
          `stage ${paths.length} path(s): ${paths.slice(0, 10).join(", ")}`,
          `commit as ${this.cfg.author.name}: ${message.split("\n")[0]}`,
          `push HEAD to ${this.cfg.remote}/${this.cfg.branch} (no force)`,
        ],
        { paths },
      );
    }

    // Deterministic entity pre-check, again (the pipeline already ran it before asking the
    // verifier): destructive changes are refused whatever the verdict says.
    const entityProblems: string[] = [];
    for (const c of before.filter((x) => isEntityPath(x.path))) {
      const now = c.deleted ? null : fs.readFileSync(path.join(this.repoDir, c.path), "utf8");
      const check = checkEntityChange(await this.headText(c.path), now, { maxPriceFactor: this.cfg.entityMaxPriceFactor ?? DEFAULT_ENTITY_MAX_PRICE_FACTOR });
      if (!check.ok) entityProblems.push(`${c.path}: ${check.reasons.join("; ")}`);
    }
    if (entityProblems.length > 0) {
      await this.cleanup();
      return this.refuse(ctx.runId, "entity_check_failed", "destructive entity changes are never published", { paths: entityProblems.slice(0, 20) });
    }
    // Deterministic hub pre-check, again: no deletion, shrink, lost independence statement,
    // affiliation claim, lost sources or stale dates, whatever the verdict says.
    const hubProblems: string[] = [];
    for (const c of hubs) {
      const now = fs.readFileSync(path.join(this.repoDir, c.path), "utf8");
      const check = checkHubChange(c.path, await this.headText(c.path), now, { ...DEFAULT_HUB_CHECK, ...this.cfg.hubCheck });
      if (!check.ok) hubProblems.push(`${c.path}: ${check.reasons.join("; ")}`);
    }
    if (hubProblems.length > 0) {
      await this.cleanup();
      return this.refuse(ctx.runId, "hub_check_failed", "hub overview changes that fail the hub pre-check are never published", { paths: hubProblems.slice(0, 20) });
    }
    // Affiliation claims, again, on the exact bytes about to be staged (the version that
    // carries the approved blob id) against the base: a claim the run added to a post is never
    // published, whatever the verdict says. (Hubs: the hub pre-check above already refuses any
    // affiliation claim in a changed hub, both rules of policy/affiliation.ts included.)
    const claimProblems: string[] = [];
    for (const c of posts) {
      const now = fs.readFileSync(path.join(this.repoDir, c.path), "utf8");
      const added = fileState(this.repoDir, c.path).hash === approved.get(c.path) ? addedAffiliationClaims(c.path, await this.headText(c.path), now) : ["the file changed after verification"];
      if (added.length > 0) claimProblems.push(`${c.path}: ${added.map((a) => `"${a}"`).join("; ")}`);
    }
    if (claimProblems.length > 0) {
      await this.cleanup();
      return this.refuse(ctx.runId, "affiliation_claim", "a post claims affiliation with, endorsement by or official status for a covered company; it is never published", { paths: claimProblems.slice(0, 20) });
    }

    // What the gate must leave untouched: the changed set, each file's kind, mode and
    // content, and the whole non-ignored tree (a gate can run in a sandbox that cannot write
    // content/, or with env isolation that can: any change invalidates the approval).
    const tree = new TreeGuard(this.repoDir);
    const baseline = { key: GitPublisher.key(before), state: this.stateOf(before), tree: await tree.treeId() };
    const unchanged = async () => {
      const now = await this.changes();
      return GitPublisher.key(now) === baseline.key && this.stateOf(now) === baseline.state && (await tree.treeId()) === baseline.tree;
    };

    const gate = await this.gates.run(this.contentGates());
    if (!gate.ok) {
      await this.cleanup();
      return this.fail(ctx.runId, "writer", "gate_failed", "gate_failed", `${gate.failedGate}: ${gate.output.slice(-500)}`, { paths });
    }
    if (!(await unchanged())) {
      await this.cleanup();
      return this.refuse(ctx.runId, "gate_changed_tree", "the gate changed files in the working tree");
    }

    // Immediately before staging: anything written after the run's own tree check (a
    // leftover process, a late write) is caught here, and the index is checked afterwards so
    // the commit holds exactly the approved bytes.
    if (!(await unchanged()) || (await this.unsafeFiles(before, { allowExistingExecutable: false })).length > 0) {
      await this.cleanup();
      return this.refuse(ctx.runId, "tree_changed_before_staging", "the working tree changed after verification");
    }
    await this.stageExactly(paths);
    const staged = await this.verifyStaged(approved);
    if (staged.length > 0) {
      await this.cleanup();
      return this.refuse(ctx.runId, "staged_mismatch", "the staged content is not the approved content", { paths: staged.slice(0, 20) });
    }
    await this.git.run(["commit", "-m", message]);
    const commit = await this.out(["rev-parse", "HEAD"]);

    const pushed = await this.pushWithResync(() => this.gates.run(this.contentGates()), ctx.base);
    if (!pushed.ok) {
      await this.cleanup();
      return this.fail(ctx.runId, "writer", pushed.gate ? "gate_failed" : "failed", pushed.reason, pushed.detail, { paths });
    }
    const head = await this.out(["rev-parse", "HEAD"]);
    await this.event(ctx.runId, "publish_succeeded", "info", `content published (${commit.slice(0, 12)})`, { flow: "content", commit: head, paths: paths.slice(0, 50), sourcesCount: ctx.sourcesCount });
    return { status: "published", runId: ctx.runId, commit: head, paths };
  }

  // ---- report flow ---------------------------------------------------------

  /**
   * Commits report files and pushes them. Same rules as the other flows where they apply:
   * refused while halted, dedicated-clone checks, dry run in local mode, the working tree
   * must hold exactly the given report paths (each matching reports/public/daily|monthly/<date>.md,
   * a plain regular file, at most 512 KiB), the staged set is checked against the files'
   * blob ids, never forced, the ancestry check before every push.
   */
  async publishReports(opts: { paths: readonly string[]; label: string; dryRun?: boolean }): Promise<PublishResult> {
    const label = sanitizeLine(opts.label, 60) || "report";
    const state = await this.deps.store.getSystemState();
    if (state.halted) return this.refuse(null, "halted", `system halted (${sanitizeLine(state.haltedReason ?? "no reason")})`);
    const bad = opts.paths.filter((p) => !REPORT_PATH_RE.test(p));
    if (bad.length > 0) return this.refuse(null, "not_a_report", "only reports/public/daily|monthly/<date>.md summaries are published by the report flow", { paths: bad.slice(0, 5) });
    try {
      await this.assertRepo();
    } catch (e) {
      if (e instanceof Refusal) return this.refuse(null, e.code, e.message);
      return this.fail(null, "reports", "failed", "repo_check_failed", errorMessage(e));
    }
    const dryRun = opts.dryRun === true || this.deps.dryRun || this.cfg.mode !== "remote";
    const lockName = `workspace:${this.repoDir}`;
    const owner = `${this.deps.instanceId ?? "publisher"}:reports:${randomUUID()}`;
    const useLock = this.deps.useLock !== false;
    if (useLock && !(await this.deps.store.tryAcquireLock(lockName, owner, 30 * 60_000, this.clock()))) {
      return this.refuse(null, "workspace_busy", "another run holds the workspace lock");
    }
    try {
      const changes = await this.changes();
      if (changes.length === 0) return { status: "nothing_to_publish", runId: null };
      const want = new Set(opts.paths);
      const unexpected = changes.filter((c) => c.deleted || !want.has(c.path)).map((c) => c.path);
      if (unexpected.length > 0) {
        if (!dryRun) await this.cleanup();
        return this.refuse(null, "unexpected_changes", `${unexpected.length} changed path(s) are not the reports being published`, { paths: unexpected.slice(0, 20) });
      }
      const unsafe = await this.unsafeFiles(changes, { allowExistingExecutable: false });
      const big = changes.filter((c) => (fileState(this.repoDir, c.path).size ?? 0) > REPORT_MAX_BYTES).map((c) => c.path);
      if (unsafe.length > 0 || big.length > 0) {
        if (!dryRun) await this.cleanup();
        return this.refuse(null, "unsafe_file", "a report file is not a plain regular file of reasonable size", { paths: [...unsafe, ...big].slice(0, 20) });
      }
      const paths = changes.map((c) => c.path).sort();
      const message = [`reports: ${label}`, "", "Agent-Role: reports", `Files: ${paths.length}`].join("\n");
      if (dryRun) {
        const why = this.cfg.mode !== "remote" ? " (local mode: never changes the repository)" : "";
        const wouldDo = [`stage ${paths.length} report file(s): ${paths.join(", ")}`, `commit as ${this.cfg.author.name}: reports: ${label}`, `push HEAD to ${this.cfg.remote}/${this.cfg.branch} (no force)`];
        await this.event(null, "publish_dry_run", "info", `dry run${why}: report publish would ${wouldDo.length} steps`, { wouldDo, paths });
        return { status: "dry_run", runId: null, wouldDo, paths };
      }
      const base = (await this.git.run(["rev-parse", "HEAD"])).stdout.trim();
      const expected = new Map(changes.map((c) => [c.path, fileState(this.repoDir, c.path).hash] as const));
      await this.stageExactly(paths);
      const staged = await this.verifyStaged(expected);
      if (staged.length > 0) {
        await this.cleanup();
        return this.refuse(null, "staged_mismatch", "the staged set is not exactly the report files", { paths: staged.slice(0, 20) });
      }
      await this.git.run(["commit", "-m", message]);
      const pushed = await this.pushWithResync(async () => ({ ok: true, output: "" }), base);
      if (!pushed.ok) {
        await this.cleanup();
        return this.fail(null, "reports", "failed", pushed.reason, pushed.detail, { paths });
      }
      const head = await this.out(["rev-parse", "HEAD"]);
      await this.event(null, "publish_succeeded", "info", `reports published (${head.slice(0, 12)})`, { flow: "reports", commit: head, paths });
      return { status: "published", runId: null, commit: head, paths };
    } catch (e) {
      if (!dryRun) await this.cleanup();
      if (e instanceof Refusal) return this.refuse(null, e.code, e.message);
      return this.fail(null, "reports", "failed", "publish_error", errorMessage(e));
    } finally {
      if (useLock) await this.deps.store.releaseLock(lockName, owner);
    }
  }

  // ---- revert --------------------------------------------------------------

  async revertCommit(sha: string, reason: string, opts: { runId?: string | null; dryRun?: boolean } = {}): Promise<PublishResult> {
    const runId = opts.runId && isSafeRunId(opts.runId) ? opts.runId : null;
    if (!SHA_RE.test(sha)) return this.refuse(runId, "invalid_sha", "revert needs a hex commit id (7 to 40 characters)");
    try {
      await this.assertRepo();
    } catch (e) {
      if (e instanceof Refusal) return this.refuse(runId, e.code, e.message);
      return this.fail(runId, "operator", "failed", "repo_check_failed", errorMessage(e));
    }
    const dryRun = opts.dryRun === true || this.deps.dryRun || this.cfg.mode !== "remote";
    if (dryRun) {
      const wouldDo = [
        `verify ${sha.slice(0, 12)} is on ${this.cfg.remote}/${this.cfg.branch}`,
        `git revert (new commit, -m 1 if merge) with reason: ${sanitizeLine(reason, 100)}`,
        `push to ${this.cfg.remote}/${this.cfg.branch} (no force)`,
      ];
      await this.event(runId, "publish_dry_run", "info", "dry run: revert would be made", { wouldDo, sha });
      return { status: "dry_run", runId, wouldDo };
    }
    const lockName = `workspace:${this.repoDir}`;
    const owner = `${this.deps.instanceId ?? "publisher"}:revert:${randomUUID()}`;
    const useLock = this.deps.useLock !== false;
    if (useLock && !(await this.deps.store.tryAcquireLock(lockName, owner, 30 * 60_000, this.clock()))) {
      return this.refuse(runId, "workspace_busy", "another run holds the workspace lock");
    }
    try {
      const r = await this.revertInternal(sha, reason, runId);
      if (r.status === "reverted") {
        await this.notify({ type: "code_change_reverted", runId, sha, revertSha: r.commit ?? null, reason: sanitizeLine(reason, 300) });
      }
      return r;
    } finally {
      if (useLock) await this.deps.store.releaseLock(lockName, owner);
    }
  }

  /** Lock must be held. Creates and pushes a commit that undoes `sha`; never rewrites history. */
  private async revertInternal(sha: string, reason: string, runId: string | null): Promise<PublishResult> {
    const { remote, branch } = this.cfg;
    try {
      const synced = await this.syncToRemote();
      const full = (await this.git.run(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { allowFail: true })).stdout.trim();
      if (!full) return this.fail(runId, "operator", "failed", "unknown_commit", `commit ${sha.slice(0, 12)} does not exist in this clone`);
      const onMain = await this.git.run(["merge-base", "--is-ancestor", full, `${remote}/${branch}`], { allowFail: true });
      if (onMain.code !== 0) return this.fail(runId, "operator", "failed", "not_on_main", `commit ${full.slice(0, 12)} is not part of ${remote}/${branch}`);
      const parents = (await this.out(["rev-list", "--parents", "-n", "1", full])).split(" ").length - 1;
      const args = ["revert", "--no-commit", ...(parents > 1 ? ["-m", "1"] : []), full];
      const rv = await this.git.run(args, { allowFail: true });
      if (rv.code !== 0) {
        await this.git.run(["revert", "--abort"], { allowFail: true });
        await this.cleanup();
        return this.fail(runId, "operator", "failed", "revert_conflict", `reverting ${full.slice(0, 12)} conflicts with later changes; manual revert needed`);
      }
      await this.git.run(["commit", "--allow-empty", "-m", buildRevertMessage(full, reason, runId)]);
      const pushed = await this.pushWithResync(async () => ({ ok: true, output: "" }), synced);
      if (!pushed.ok) {
        await this.cleanup();
        return this.fail(runId, "operator", "failed", pushed.reason, pushed.detail);
      }
      const head = await this.out(["rev-parse", "HEAD"]);
      await this.event(runId, "publish_reverted", "critical", `commit ${full.slice(0, 12)} reverted by ${head.slice(0, 12)}`, { reverted: full, revert: head, reason: sanitizeLine(reason, 300) });
      return { status: "reverted", reason: "reverted", runId, commit: head };
    } catch (e) {
      await this.cleanup();
      return this.fail(runId, "operator", "failed", "revert_error", errorMessage(e));
    }
  }

  // ---- recovery ------------------------------------------------------------

  async findPublishedCommit(runId: string): Promise<string | null> {
    if (!isSafeRunId(runId)) return null;
    if (this.cfg.mode !== "remote") return null;
    const { remote, branch } = this.cfg;
    await this.assertRepo();
    await this.git.run(["fetch", remote, branch]);
    const r = await this.git.run(["log", "--format=%H", "-n", "1", "--fixed-strings", `--grep=Agent-Run: ${runId}`, `${remote}/${branch}`]);
    const sha = r.stdout.trim();
    return SHA_RE.test(sha) ? sha : null;
  }

  // ---- status --------------------------------------------------------------

  async status(): Promise<PublishStatusReport> {
    const state = await this.deps.store.getSystemState();
    const events = await this.deps.store.recentEvents(300);
    const recent = events
      .filter((e) => e.type.startsWith("publish_") || e.type === "code_changes_paused")
      .slice(0, 10)
      .map((e) => ({ at: e.createdAt, type: e.type, severity: e.severity, runId: e.runId, message: e.message }));
    return {
      halted: state.halted,
      haltedReason: state.haltedReason,
      codeChangesPaused: state.codeChangesPaused,
      codeChangesPausedReason: state.codeChangesPausedReason,
      mode: this.cfg.mode,
      recent,
    };
  }
}

/**
 * GIT_SSH_COMMAND for the deploy key: the same options the container entrypoint writes
 * to the clone's core.sshCommand (key only, pinned host keys, no agent, no prompts).
 */
export function sshCommandFor(cfg: Pick<PublishConfig, "sshKeyPath" | "knownHostsPath">): string | undefined {
  if (!cfg.sshKeyPath) return undefined;
  const parts = [`ssh -i ${shellQuote(cfg.sshKeyPath)}`, "-o IdentitiesOnly=yes", "-o BatchMode=yes", "-o StrictHostKeyChecking=yes", "-o IdentityAgent=none"];
  if (cfg.knownHostsPath) parts.push(`-o UserKnownHostsFile=${shellQuote(cfg.knownHostsPath)}`, "-o GlobalKnownHostsFile=/dev/null");
  return parts.join(" ");
}

/** For GIT_SSH_COMMAND, which git passes to a shell: single-quote the key path. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
