/**
 * Path policy: pure functions, no I/O.
 *
 * Inputs are repo-relative POSIX paths that the caller has already canonicalised
 * (symlinks and `..` resolved, see resolve.ts). The rules:
 *
 * - GLOBAL_WRITE_DENY is checked first, case-insensitively and including dotfiles,
 *   and no role definition can override it.
 * - A write is then allowed only if a role allow glob matches, case-sensitively and
 *   without dotfiles, so `content/posts/**` never matches `content/posts/.env`.
 * - SECRET_READ_DENY blocks reads of secret-looking files anywhere in the repo.
 */
import picomatch from "picomatch";

export const GLOBAL_WRITE_DENY: readonly string[] = [
  // The agent's own code and the repository metadata.
  "agent",
  "agent/**",
  "**/.git",
  "**/.git/**",
  "**/.gitmodules",
  "**/.gitattributes",
  "**/.husky/**",
  "**/.githooks/**",
  // Secrets and credentials.
  "**/.env",
  "**/.env*",
  "**/.envrc",
  "**/.npmrc",
  "**/.yarnrc",
  "**/.yarnrc.yml",
  "**/.pnpmrc",
  "**/.netrc",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/id_ecdsa*",
  // Containers, CI and deploy configuration.
  "**/Dockerfile",
  "**/Dockerfile.*",
  "**/*.dockerfile",
  "**/.dockerignore",
  "**/docker-compose*.yml",
  "**/docker-compose*.yaml",
  "**/compose.yml",
  "**/compose.yaml",
  "**/compose.*.yml",
  "**/compose.*.yaml",
  "**/.github/**",
  "**/.gitlab-ci.yml",
  "**/.gitlab/**",
  "**/.circleci/**",
  "**/.buildkite/**",
  "**/Jenkinsfile",
  "**/azure-pipelines.yml",
  "**/bitbucket-pipelines.yml",
  "**/*coolify*",
  "**/nixpacks.toml",
  "**/Procfile",
  "**/fly.toml",
  "**/vercel.json",
  "**/netlify.toml",
  "**/render.yaml",
  // Agent instructions and tool configuration: a write here would persist a prompt injection.
  "**/.claude",
  "**/.claude/**",
  "**/.mcp.json",
  "**/CLAUDE.md",
  "**/CLAUDE.local.md",
  "**/AGENTS.md",
  // Installed dependencies and orchestrator-owned output.
  "**/node_modules/**",
  "reports/**",
];

export const SECRET_READ_DENY: readonly string[] = [
  "**/.env",
  "**/.env.*",
  "**/.envrc",
  "**/.npmrc",
  "**/.yarnrc",
  "**/.yarnrc.yml",
  "**/.pnpmrc",
  "**/.netrc",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/id_ecdsa*",
  "**/.ssh/**",
  "**/.aws/**",
  "**/.git/**",
  "**/.git",
  "**/.claude/**",
  "**/secrets/**",
  "**/credentials*.json",
  "**/service-account*.json",
];

/** Files that look secret by name but are safe and useful to read. */
export const SECRET_READ_EXCEPTIONS: readonly string[] = ["**/.env.example"];

const DENY_OPTS = { dot: true, nocase: true } as const;
const isGloballyDenied = picomatch(GLOBAL_WRITE_DENY as string[], DENY_OPTS);
const isSecret = picomatch(SECRET_READ_DENY as string[], DENY_OPTS);
const isSecretException = picomatch(SECRET_READ_EXCEPTIONS as string[], DENY_OPTS);

export type DenyCode =
  | "invalid_path"
  | "outside_repo"
  | "global_deny"
  | "role_deny"
  | "not_in_allowlist"
  | "secret_path"
  | "symlink_escape"
  | "hard_link"
  | "unknown_field"
  | "tool_not_allowed"
  | "shell_not_allowed"
  | "shell_not_in_allowlist"
  | "web_not_allowed"
  | "url_not_allowed";

export type Verdict = { ok: true } | { ok: false; code: DenyCode; reason: string };

export const ALLOW: Verdict = { ok: true };
export function deny(code: DenyCode, reason: string): Verdict {
  return { ok: false, code, reason };
}

/**
 * Syntactic checks on a path string as supplied by the model, before any resolution.
 * Returns the NFC-normalised path or a denial.
 */
export function validateRawPath(raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "path must be a non-empty string" };
  if (raw.length > 4096) return { ok: false, reason: "path is too long" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: "path contains control characters" };
  if (raw.includes("\\")) return { ok: false, reason: "backslashes are not allowed in paths" };
  if (raw.startsWith("~")) return { ok: false, reason: "home-relative paths are not allowed" };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { ok: false, reason: "URL-style paths are not allowed" };
  return { ok: true, value: raw.normalize("NFC") };
}

/**
 * Validates a repo-relative path produced by canonicalisation. Rejects anything that
 * still contains `.`/`..` segments, empty segments or leading slashes.
 */
export function isCleanRelative(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith("/")) return false;
  return rel.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export function matchesGlobalDeny(rel: string): boolean {
  return isGloballyDenied(rel.normalize("NFC"));
}

/**
 * Decides a write to a canonical repo-relative path for a role with the given allow globs.
 * `denyGlobs` (a role's own deny list, e.g. the auditor's judges and manifests) is applied
 * right after the global deny list, case-insensitively and including dotfiles.
 */
export function checkWrite(rel: string, allowGlobs: readonly string[], denyGlobs: readonly string[] = []): Verdict {
  const p = rel.normalize("NFC");
  if (!isCleanRelative(p)) return deny("invalid_path", `not a clean repo-relative path: ${p}`);
  if (matchesGlobalDeny(p)) return deny("global_deny", `writes to ${p} are globally denied`);
  if (denyGlobs.length > 0 && picomatch(denyGlobs as string[], DENY_OPTS)(p)) return deny("role_deny", `writes to ${p} are denied for this role`);
  if (allowGlobs.length === 0) return deny("not_in_allowlist", "this role may not write files");
  const allowed = picomatch(allowGlobs as string[], { dot: false, nocase: false });
  if (!allowed(p)) return deny("not_in_allowlist", `${p} is outside this role's write allowlist`);
  return ALLOW;
}

/** Decides a read of a canonical repo-relative path. The repo root itself ("") is readable. */
export function checkRead(rel: string): Verdict {
  const p = rel.normalize("NFC");
  if (p !== "" && !isCleanRelative(p)) return deny("invalid_path", `not a clean repo-relative path: ${p}`);
  if (p !== "" && isSecret(p) && !isSecretException(p)) return deny("secret_path", `${p} may hold secrets`);
  return ALLOW;
}

/** Checks a glob pattern given to Glob/Grep: it must stay relative and must not target secrets. */
export function checkSearchPattern(pattern: unknown): Verdict {
  if (pattern === undefined) return ALLOW;
  if (typeof pattern !== "string") return deny("invalid_path", "pattern must be a string");
  if (pattern.startsWith("/") || pattern.startsWith("~")) return deny("outside_repo", "absolute patterns are not allowed");
  if (pattern.split("/").includes("..")) return deny("outside_repo", "patterns must not contain '..'");
  if (/\.env|\.git(\/|$)|\.ssh|\.aws|\.npmrc|\.netrc|\.pem|id_rsa|id_ed25519|secrets?\//i.test(pattern)) {
    return deny("secret_path", "patterns must not target secret files");
  }
  return ALLOW;
}
