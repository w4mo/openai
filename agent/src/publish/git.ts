/**
 * Thin wrapper over the git binary. Every call is execFile with an argument
 * array (no shell), a minimal explicit environment, hooks disabled and literal
 * pathspecs, so neither repository content nor model-written text can turn into
 * a command, a glob or an option.
 */
import { execFile } from "node:child_process";
import { redact } from "../util/redact.js";

export interface GitRunOptions {
  /** Written to stdin. */
  input?: string;
  /** Return non-zero exits instead of throwing. */
  allowFail?: boolean;
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface GitRunner {
  run(args: readonly string[], opts?: GitRunOptions): Promise<GitResult>;
}

export class GitError extends Error {
  constructor(
    message: string,
    public readonly result: GitResult,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/** Masks credentials embedded in URLs (https://user:token@host, ssh://user:pw@host) and then known secrets. */
export function redactUrls(text: string): string {
  return redact(
    text
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]*:[^/@\s]*@/gi, "$1***@")
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1***@"),
  );
}

export interface ExecGitOptions {
  /** Identity used for commits made through this runner. */
  author: { name: string; email: string };
  /** Value for GIT_SSH_COMMAND (deploy key), or undefined. */
  sshCommand?: string;
  /** Called with the argument array of every command, for audit and tests. */
  onCommand?: (args: readonly string[]) => void;
  timeoutMs?: number;
}

const BASE_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.quotepath=off",
  "--literal-pathspecs",
] as const;

export class ExecGit implements GitRunner {
  constructor(
    private readonly cwd: string,
    private readonly opts: ExecGitOptions,
  ) {}

  private env(): NodeJS.ProcessEnv {
    const { author, sshCommand } = this.opts;
    return {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LC_ALL: "C",
      LANG: "C",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      ...(process.env.GIT_ASKPASS ? { GIT_ASKPASS: process.env.GIT_ASKPASS } : {}),
      ...(sshCommand ? { GIT_SSH_COMMAND: sshCommand } : {}),
    };
  }

  run(args: readonly string[], opts: GitRunOptions = {}): Promise<GitResult> {
    this.opts.onCommand?.(args);
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        [...BASE_ARGS, ...args],
        { cwd: this.cwd, env: this.env(), maxBuffer: 64 * 1024 * 1024, timeout: this.opts.timeoutMs ?? 5 * 60_000 },
        (error, stdout, stderr) => {
          const raw = error ? (error as { code?: unknown }).code : 0;
          const code = typeof raw === "number" ? raw : error ? 128 : 0;
          const result: GitResult = { code, stdout: String(stdout), stderr: redactUrls(String(stderr)) };
          if (code !== 0 && !opts.allowFail) {
            const tail = result.stderr.trim().split("\n").slice(-5).join(" | ").slice(0, 600);
            reject(new GitError(`git ${args[0] ?? ""} failed (exit ${code}): ${tail}`, result));
          } else resolve(result);
        },
      );
      child.stdin?.end(opts.input);
    });
  }
}
