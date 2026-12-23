/**
 * Shell policy: a command runs only if it is, after whitespace normalisation, exactly
 * one of the role's allowlisted strings. There is no prefix or pattern matching, so
 * redirections, pipes, `;`, `$(...)`, extra arguments and environment prefixes are
 * all rejected simply by not being equal to an allowlisted string.
 */
import { ALLOW, deny, type Verdict } from "./paths.js";

/** Allowlist entries must be simple `cd <dir> && npm ...` style commands with no other shell syntax. */
const SAFE_ENTRY = /^(cd [a-z0-9][a-z0-9_-]* && )?npm (run [a-z][a-z0-9:_-]*|test)$/;

export function isSafeAllowlistEntry(entry: string): boolean {
  return SAFE_ENTRY.test(entry);
}

export function normalizeCommand(command: string): string {
  return command.trim().replace(/[ \t]+/g, " ");
}

export interface ShellInput {
  command?: unknown;
  run_in_background?: unknown;
  dangerouslyDisableSandbox?: unknown;
}

export function checkShell(input: ShellInput, allowlist: readonly string[] | null): Verdict {
  if (allowlist === null) return deny("shell_not_allowed", "this role may not run shell commands");
  if (typeof input.command !== "string") return deny("shell_not_in_allowlist", "command must be a string");
  if (/[\r\n]/.test(input.command) || input.command.includes("\0")) return deny("shell_not_in_allowlist", "multi-line commands are not allowed");
  if (input.run_in_background === true) return deny("shell_not_in_allowlist", "background commands are not allowed");
  if (input.dangerouslyDisableSandbox === true) return deny("shell_not_in_allowlist", "the sandbox cannot be disabled");
  const normalized = normalizeCommand(input.command);
  if (!allowlist.includes(normalized)) {
    return deny("shell_not_in_allowlist", `command is not in the allowlist: ${normalized.slice(0, 200)}`);
  }
  return ALLOW;
}
