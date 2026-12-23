/**
 * Role registry: what each role may do. The definitions are data; enforcement lives
 * in policy/guard.ts (per tool call) and tree/tree-guard.ts (after the run).
 *
 * Global denials (policy/paths.ts GLOBAL_WRITE_DENY, SECRET_READ_DENY) are applied
 * before any role allowlist and cannot be overridden here. validateRole() rejects
 * definitions that are internally inconsistent or that try to allow a denied area.
 */
import picomatch from "picomatch";
import type { AgentConfig } from "../config/env.js";
import { AUDITOR_WRITE_DENY, AUDITOR_WRITE_GLOBS } from "../audit/policy.js";
import { matchesGlobalDeny } from "../policy/paths.js";
import { isSafeAllowlistEntry } from "../policy/shell.js";
import { ROLE_IDS, type RoleId } from "./ids.js";

/** Built-in Claude Code tools a role may be given. Everything else is unavailable. */
export const KNOWN_TOOLS = ["Read", "Glob", "Grep", "Write", "Edit", "Bash", "WebFetch", "WebSearch"] as const;
export type ToolName = (typeof KNOWN_TOOLS)[number];

export interface RoleDefinition {
  id: RoleId;
  description: string;
  model: string;
  tools: readonly ToolName[];
  /** Repo-relative globs (picomatch, dotfiles never match). Empty means no writes. */
  writeGlobs: readonly string[];
  /**
   * Role-specific denials applied after the global ones and before writeGlobs (case-insensitive,
   * dotfiles included): the auditor's judges, manifests and configs. Empty for most roles.
   */
  writeDeny: readonly string[];
  /** Exact command strings, or null for no shell. Commands run from the repo root. */
  shell: readonly string[] | null;
  web: { fetch: boolean; search: boolean; allowedDomains?: readonly string[] };
  limits: { budgetUsd: number; maxTurns: number; timeoutMs: number; maxDenials: number };
  /** True if the role may run after the daily cap is reached (the cheap scout). */
  dailyCapExempt: boolean;
}

const READ_TOOLS: readonly ToolName[] = ["Read", "Glob", "Grep"];

/**
 * The shell allowlist the auditor had before task 5.2. No role has a shell now (the code gate
 * builds and tests in its own sandbox); kept as the reference allowlist of the shell policy
 * tests (policy/shell.ts is generic).
 */
export const AUDITOR_COMMANDS = [
  "cd web && npm run build",
  "cd web && npm test",
  "cd web && npm run lint",
  "cd web && npm run content:check",
  "cd web && npm run check:html",
] as const;
const MINUTE = 60_000;

export function buildRoles(config: Pick<AgentConfig, "models" | "budget">): Record<RoleId, RoleDefinition> {
  const roles: Record<RoleId, RoleDefinition> = {
    scout: {
      id: "scout",
      description: "Reads sources and returns scored topic candidates as structured data.",
      model: config.models.scout,
      tools: [...READ_TOOLS, "WebFetch", "WebSearch"],
      writeGlobs: [],
      writeDeny: [],
      shell: null,
      web: { fetch: true, search: true },
      limits: { budgetUsd: config.budget.perRunUsd.scout, maxTurns: 30, timeoutMs: 15 * MINUTE, maxDenials: 5 },
      dailyCapExempt: true,
    },
    writer: {
      id: "writer",
      description: "Researches and writes one post (EN + TR), updates entity data, or refreshes one company hub overview (EN + TR).",
      model: config.models.writer,
      tools: [...READ_TOOLS, "Write", "Edit", "WebFetch", "WebSearch"],
      writeGlobs: ["content/posts/**/*.mdx", "content/entities/**/*.json", "content/hubs/**/*.mdx"],
      writeDeny: [],
      shell: null,
      web: { fetch: true, search: true },
      limits: { budgetUsd: config.budget.perRunUsd.writer, maxTurns: 80, timeoutMs: 45 * MINUTE, maxDenials: 5 },
      dailyCapExempt: false,
    },
    verifier: {
      id: "verifier",
      description: "Checks every figure and claim in a draft against its sources. Read-only.",
      model: config.models.verifier,
      tools: [...READ_TOOLS, "WebFetch", "WebSearch"],
      writeGlobs: [],
      writeDeny: [],
      shell: null,
      web: { fetch: true, search: true },
      limits: { budgetUsd: config.budget.perRunUsd.verifier, maxTurns: 60, timeoutMs: 30 * MINUTE, maxDenials: 5 },
      dailyCapExempt: false,
    },
    auditor: {
      id: "auditor",
      description: "Weekly site review: findings on the built site, and small SEO and structure fixes in web/src, gated by the code gate.",
      model: config.models.auditor,
      // No shell and no web access (deploy/agent/README.md, "Auditor"): the
      // orchestrator builds the site and runs every check itself and hands the results over as
      // data; the model reads the repository and edits web/src. The code gate, not the model,
      // builds and tests the change, in a separate checkout without secrets.
      tools: [...READ_TOOLS, "Write", "Edit"],
      writeGlobs: [...AUDITOR_WRITE_GLOBS],
      writeDeny: [...AUDITOR_WRITE_DENY],
      shell: null,
      web: { fetch: false, search: false },
      limits: { budgetUsd: config.budget.perRunUsd.auditor, maxTurns: 150, timeoutMs: 60 * MINUTE, maxDenials: 10 },
      dailyCapExempt: false,
    },
  };
  for (const id of ROLE_IDS) validateRole(roles[id]);
  return roles;
}

/**
 * Concrete paths inside every globally denied area. A role glob that matches any of
 * these (directly or under its own base directory) is rejected.
 */
export const DENIED_PROBES: readonly string[] = [
  "agent/src/cli.ts",
  "agent/package.json",
  ".git/config",
  ".git/hooks/pre-commit",
  ".env",
  ".env.local",
  ".env.production",
  ".envrc",
  "Dockerfile",
  "Dockerfile.prod",
  "docker-compose.yml",
  "docker-compose.prod.yaml",
  "compose.yaml",
  ".github/workflows/deploy.yml",
  ".gitlab-ci.yml",
  ".npmrc",
  ".claude/settings.json",
  ".mcp.json",
  "CLAUDE.md",
  "AGENTS.md",
  "node_modules/pkg/index.js",
  "reports/2026-12-22.md",
  "server.pem",
  "id_rsa",
  "coolify.json",
];

/** Throws if a role definition is inconsistent or could match a globally denied path. */
export function validateRole(role: RoleDefinition): void {
  const fail = (msg: string): never => {
    throw new Error(`Invalid role ${role.id}: ${msg}`);
  };
  for (const tool of role.tools) if (!(KNOWN_TOOLS as readonly string[]).includes(tool)) fail(`unknown tool ${tool}`);
  const has = (t: ToolName) => role.tools.includes(t);
  const writes = has("Write") || has("Edit");
  if (writes !== role.writeGlobs.length > 0) fail("Write/Edit tools must be present exactly when writeGlobs is non-empty");
  if (has("Bash") !== (role.shell !== null)) fail("Bash must be present exactly when a shell allowlist is set");
  if (has("WebFetch") !== role.web.fetch) fail("WebFetch tool and web.fetch disagree");
  if (has("WebSearch") !== role.web.search) fail("WebSearch tool and web.search disagree");
  for (const cmd of role.shell ?? []) if (!isSafeAllowlistEntry(cmd)) fail(`unsafe shell allowlist entry: ${cmd}`);
  if (role.limits.budgetUsd <= 0 || role.limits.maxTurns <= 0 || role.limits.timeoutMs <= 0) fail("limits must be positive");

  for (const glob of role.writeGlobs) {
    if (glob.startsWith("/") || glob.startsWith("~") || glob.split("/").includes("..")) fail(`glob must be repo-relative: ${glob}`);
    const scan = picomatch.scan(glob);
    if (!scan.isGlob && matchesGlobalDeny(glob)) fail(`glob targets a denied path: ${glob}`);
    if (scan.base === "" || scan.base === ".") fail(`glob must be rooted in a directory, not the repo root: ${glob}`);
    // Root-level denied areas must not be reachable by the glob itself. Denied names
    // below the glob's base (web/Dockerfile under web/**) are subtracted at check time
    // by checkWrite, which applies GLOBAL_WRITE_DENY first; test/roles.test.ts proves it.
    const match = picomatch(glob, { dot: true, nocase: true });
    for (const probe of DENIED_PROBES) if (match(probe)) fail(`glob ${glob} could match denied path ${probe}`);
    const base = scan.base.replace(/\/$/, "");
    if (matchesGlobalDeny(`${base}/x`)) fail(`glob base ${base} is inside a denied area`);
  }
}
