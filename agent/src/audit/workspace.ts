/**
 * The auditor's own working tree: a separate clone (AGENT_AUDIT_DIR, default /data/audit-repo),
 * never the content pipeline's clone. The model edits files here; the orchestrator (never the
 * model) commits, pushes and reverts with the hardened git runner (publish/git.ts: no hooks,
 * no system/global config, literal pathspecs, fixed identity, deploy key).
 *
 * Commits carry trailers: `Agent-Run: <runId>`, `Agent-Role: auditor`, `Agent-Audit: <id>`;
 * a revert carries `Agent-Revert-Of: <sha>` so a restarted agent finds a revert it already
 * pushed instead of pushing a second one.
 *
 * Dry run: push() is the ONE primitive through which anything reaches the remote (revert()
 * pushes through it too). It refuses when the workspace was built for a dry run or when the
 * caller runs inside withPushPolicy(true, ...) (the audit pipeline resolves its dry-run flag
 * once and runs the whole audit inside it, deployment resumes included). A dry-run scope
 * cannot be widened by an inner scope.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { ExecGit, redactUrls, type GitRunner } from "../publish/git.js";
import { sanitizeLine } from "../publish/sanitize.js";

export interface AuditGitConfig {
  /** Directory of the audit clone. */
  dir: string;
  /** URL (or local path) of the repository origin. */
  remoteUrl: string;
  branch: string;
  author: { name: string; email: string };
  sshCommand?: string;
  /** The agent's startup dry-run flag: when true, nothing is ever pushed from this workspace. */
  dryRun?: boolean;
}

const pushScope = new AsyncLocalStorage<{ dryRun: boolean }>();

/** Runs `fn` with pushes refused when `dryRun` (or when an enclosing scope already refuses them). */
export function withPushPolicy<T>(dryRun: boolean, fn: () => Promise<T>): Promise<T> {
  return pushScope.run({ dryRun: dryRun || pushScope.getStore()?.dryRun === true }, fn);
}

/** Whether the current async context is inside a dry-run scope. */
export const inDryRunScope = (): boolean => pushScope.getStore()?.dryRun === true;

export const DRY_RUN_PUSH_REFUSED = "dry run: pushing to the remote is refused";

const SHA = /^[0-9a-f]{40}$/;
const NON_FF = /non-fast-forward|fetch first|\[rejected\]|stale info|failed to push some refs/i;

export type PushResult = { ok: true } | { ok: false; nonFastForward: boolean; detail: string; dryRun?: true };

export class AuditWorkspace {
  readonly git: GitRunner;

  constructor(
    private readonly cfg: AuditGitConfig,
    git?: GitRunner,
  ) {
    fs.mkdirSync(cfg.dir, { recursive: true });
    this.git = git ?? new ExecGit(cfg.dir, { author: cfg.author, sshCommand: cfg.sshCommand, timeoutMs: 10 * 60_000 });
  }

  get dir(): string {
    return fs.realpathSync.native(this.cfg.dir);
  }

  private async out(args: readonly string[]): Promise<string> {
    return (await this.git.run(args)).stdout.trim();
  }

  /** Creates or repairs the clone, syncs it to origin/<branch> and cleans it completely. Returns the base commit. */
  async prepare(): Promise<string> {
    const { remoteUrl, branch } = this.cfg;
    if (!fs.existsSync(path.join(this.cfg.dir, ".git"))) {
      await this.git.run(["init", "-q"]);
    }
    const remotes = (await this.out(["remote"])).split("\n").filter(Boolean);
    for (const r of remotes) if (r !== "origin") await this.git.run(["remote", "remove", r]);
    if (remotes.includes("origin")) await this.git.run(["remote", "set-url", "origin", remoteUrl]);
    else await this.git.run(["remote", "add", "origin", remoteUrl]);
    for (const op of ["rebase", "merge", "revert", "cherry-pick"]) await this.git.run([op, "--abort"], { allowFail: true });
    await this.git.run(["fetch", "--prune", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    await this.git.run(["checkout", "--force", "-B", "audit", `origin/${branch}`]);
    await this.git.run(["reset", "--hard", `origin/${branch}`]);
    // -x too: this clone is the auditor's alone; nothing ignored here is anyone else's.
    await this.git.run(["clean", "-ffdx"]);
    return this.out(["rev-parse", "HEAD"]);
  }

  async fetch(): Promise<void> {
    const { branch } = this.cfg;
    await this.git.run(["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  }

  async remoteHead(): Promise<string> {
    await this.fetch();
    return this.out(["rev-parse", `origin/${this.cfg.branch}`]);
  }

  /** Paths changed in the working tree relative to HEAD (porcelain, NUL-separated). */
  async changedPaths(): Promise<string[]> {
    const raw = (await this.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"])).stdout.split("\0");
    return raw.filter((t) => t.length > 3).map((t) => t.slice(3));
  }

  /**
   * Commits the working tree's changes against `base` as ONE commit whose parent is `base`
   * (earlier repair-round commits are folded in) and returns its id. Every changed path must
   * pass `allowed` (the auditor path policy) or nothing is committed.
   */
  async commitOnto(base: string, message: string, allowed: (p: string) => boolean): Promise<{ sha: string; paths: string[] }> {
    if (!SHA.test(base)) throw new Error("commitOnto needs a full base commit id");
    await this.git.run(["reset", "--soft", base]);
    await this.git.run(["reset", "-q"]);
    const paths = await this.changedPaths();
    if (paths.length === 0) throw new Error("nothing to commit");
    const refused = paths.filter((p) => !allowed(p));
    if (refused.length) throw new Error(`paths outside the auditor policy: ${refused.slice(0, 5).join(", ")}`);
    await this.git.run(["add", "-A", "--", ...paths]);
    const staged = (await this.git.run(["diff", "--cached", "--name-only", "-z", "--no-renames"])).stdout.split("\0").filter(Boolean);
    const want = new Set(paths);
    const extra = staged.filter((p) => !want.has(p));
    if (extra.length) throw new Error(`index holds paths that were not selected: ${extra.slice(0, 5).join(", ")}`);
    if (staged.length === 0) throw new Error("nothing staged");
    await this.git.run(["commit", "-q", "-m", message]);
    return { sha: await this.out(["rev-parse", "HEAD"]), paths };
  }

  /** The diff base..head as text (archive and report). */
  async diffText(base: string, head: string): Promise<string> {
    return (await this.git.run(["diff", "--no-ext-diff", "--no-textconv", "--stat", "--patch", base, head])).stdout;
  }

  /** Puts the working tree back to `commit` (repair rounds start from the last gated tree). */
  async resetTo(commit: string): Promise<void> {
    await this.git.run(["reset", "--hard", commit]);
    await this.git.run(["clean", "-ffdx"]);
  }

  /** Fast-forwards origin/<branch> to exactly `commit`. Never forced. */
  /** Whether pushes are refused here and now (startup dry run, or a dry-run scope). */
  pushesRefused(): boolean {
    return this.cfg.dryRun === true || inDryRunScope();
  }

  async push(commit: string): Promise<PushResult> {
    if (this.pushesRefused()) return { ok: false, nonFastForward: false, detail: DRY_RUN_PUSH_REFUSED, dryRun: true };
    if (!SHA.test(commit)) return { ok: false, nonFastForward: false, detail: "invalid commit id" };
    const r = await this.git.run(["push", "--porcelain", "origin", `${commit}:refs/heads/${this.cfg.branch}`], { allowFail: true });
    if (r.code === 0) return { ok: true };
    const text = `${r.stderr}\n${r.stdout}`;
    return { ok: false, nonFastForward: NON_FF.test(text), detail: redactUrls(text).trim().split("\n").slice(-3).join(" | ").slice(0, 400) };
  }

  async isAncestor(a: string, b: string): Promise<boolean> {
    if (!SHA.test(a) || !/^[0-9a-f]{7,40}$/.test(b)) return false;
    const r = await this.git.run(["merge-base", "--is-ancestor", a, b], { allowFail: true });
    return r.code === 0;
  }

  /** Full id of a commit name if it exists here, else null. */
  async resolve(name: string): Promise<string | null> {
    if (!/^[0-9a-f]{7,40}$/.test(name)) return null;
    const r = await this.git.run(["rev-parse", "--verify", "--quiet", `${name}^{commit}`], { allowFail: true });
    const s = r.stdout.trim();
    return r.code === 0 && SHA.test(s) ? s : null;
  }

  /** A revert of `commit` already on origin/<branch> (trailer Agent-Revert-Of), or null. */
  async findRevert(commit: string): Promise<string | null> {
    await this.fetch();
    const r = await this.git.run(["log", "--format=%H", "-n", "1", "--fixed-strings", `--grep=Agent-Revert-Of: ${commit}`, `origin/${this.cfg.branch}`]);
    const s = r.stdout.trim();
    return SHA.test(s) ? s : null;
  }

  /**
   * Reverts `commit` with a new commit on top of the CURRENT origin/<branch> (content commits
   * that landed since are kept) and pushes it, retrying a non-fast-forward a few times.
   */
  async revert(commit: string, reason: string, trailers: Record<string, string>): Promise<{ ok: true; sha: string } | { ok: false; reason: string; detail: string }> {
    if (!SHA.test(commit)) return { ok: false, reason: "invalid_commit", detail: "invalid commit id" };
    if (this.pushesRefused()) return { ok: false, reason: "dry_run", detail: DRY_RUN_PUSH_REFUSED };
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.fetch();
      const head = await this.out(["rev-parse", `origin/${this.cfg.branch}`]);
      if (!(await this.isAncestor(commit, head))) return { ok: false, reason: "not_on_main", detail: `${commit.slice(0, 12)} is not on origin/${this.cfg.branch}` };
      await this.git.run(["checkout", "--force", "-B", "audit-revert", head]);
      await this.git.run(["clean", "-ffdx"]);
      const rv = await this.git.run(["revert", "--no-commit", commit], { allowFail: true });
      if (rv.code !== 0) {
        await this.git.run(["revert", "--abort"], { allowFail: true });
        return { ok: false, reason: "revert_conflict", detail: `reverting ${commit.slice(0, 12)} conflicts with later changes` };
      }
      const msg = [`audit: revert ${commit.slice(0, 12)}`, "", sanitizeLine(reason, 300), "", `Agent-Revert-Of: ${commit}`, ...Object.entries(trailers).map(([k, v]) => `${k}: ${sanitizeLine(v, 100)}`)].join("\n");
      await this.git.run(["commit", "-q", "--allow-empty", "-m", msg]);
      const sha = await this.out(["rev-parse", "HEAD"]);
      const p = await this.push(sha);
      if (p.ok) return { ok: true, sha };
      if (!p.nonFastForward) return { ok: false, reason: "push_failed", detail: p.detail };
    }
    return { ok: false, reason: "non_fast_forward_exhausted", detail: "origin kept moving" };
  }
}

export function auditCommitMessage(opts: { runId: string; auditId: string; summary: string; files: number }): string {
  return [`audit: ${sanitizeLine(opts.summary, 72) || "site fixes"}`, "", `Files: ${opts.files}`, "", "Agent-Role: auditor", `Agent-Run: ${opts.runId}`, `Agent-Audit: ${opts.auditId}`].join("\n");
}
