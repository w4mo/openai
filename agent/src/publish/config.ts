/**
 * Publish configuration. The variables are part of the one startup schema in
 * config/env.ts (loadConfig validates them with everything else, so a misconfigured
 * publisher stops the process at start); this module owns their shape and rules.
 *
 *   AGENT_PUBLISH_MODE        remote | local | off. Default: in production remote when
 *                             AGENT_GIT_REMOTE is set, else off; local in development.
 *                             local = no remote needed; never fetches, resets,
 *                             commits or pushes (every publish is a dry run). off = no
 *                             publishing and no role jobs (the container's idle mode).
 *   AGENT_GIT_REMOTE          required in remote mode: the URL of the repository (no
 *                             credentials). The entrypoint clones it; the publisher refuses
 *                             a clone whose origin differs.
 *   AGENT_GIT_BRANCH          branch to publish to (default main).
 *   AGENT_REPO_DEDICATED      must be "true" in remote mode: AGENT_REPO_DIR is a clone owned
 *                             by the agent, because it is hard-reset before every pipeline.
 *   AGENT_GIT_AUTHOR_NAME / AGENT_GIT_AUTHOR_EMAIL   fixed commit identity.
 *   AGENT_GIT_SSH_KEY_PATH    path of the deploy key file (the container's entrypoint
 *                             writes it from AGENT_GIT_DEPLOY_KEY_B64 and sets this).
 *   AGENT_GIT_KNOWN_HOSTS_PATH  pinned known_hosts file (likewise).
 *   AGENT_PUBLISH_PUSH_RETRIES  re-sync attempts after a non-fast-forward (default 3).
 *   AGENT_PUBLISH_BUILD_GATE  also run `npm run build` in the content gate (default false).
 *   AGENT_HEALTH_URLS         comma-separated URLs (unused since the legacy code-publish flow was removed;
 *                             the auditor's deploy check uses AGENT_SITE_URL; still validated).
 *   AGENT_HEALTH_MARKER       text that must appear in each body (optional).
 *   AGENT_HEALTH_STATUS / _TIMEOUT_MS / _RETRIES / _RETRY_DELAY_MS / _INITIAL_DELAY_MS
 */
import { z } from "zod";
import { DEFAULT_ENTITY_MAX_PRICE_FACTOR, DEFAULT_RUN_LIMITS, type RunLimits } from "../policy/limits.js";
import { DEFAULT_HUB_CHECK } from "../policy/hub-check.js";
import type { HealthSpec } from "./types.js";

const bool = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback ? "true" : "false")
    .transform((v) => v === "true" || v === "1");

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

export const DEFAULT_GIT_AUTHOR = { name: "Model Ledger Agent", email: "agent@model-ledger.invalid" } as const;

export const publishEnvShape = {
  AGENT_PUBLISH_MODE: z.enum(["remote", "local", "off"]).optional(),
  AGENT_REPO_DEDICATED: bool(false),
  AGENT_GIT_REMOTE: z.string().trim().min(1).optional(),
  AGENT_GIT_BRANCH: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._/-]+$/, "must be a plain branch name")
    .refine((b) => !b.startsWith("-") && !b.includes(".."), "must be a plain branch name")
    .default("main"),
  AGENT_GIT_AUTHOR_NAME: z.string().trim().min(1).max(100).default(DEFAULT_GIT_AUTHOR.name),
  AGENT_GIT_AUTHOR_EMAIL: z.string().trim().regex(/^[^\s<>]+@[^\s<>]+$/, "must be an email address").default(DEFAULT_GIT_AUTHOR.email),
  AGENT_GIT_SSH_KEY_PATH: z.string().trim().min(1).optional(),
  AGENT_GIT_KNOWN_HOSTS_PATH: z.string().trim().min(1).optional(),
  AGENT_PUBLISH_PUSH_RETRIES: int(3, 0, 10),
  AGENT_PUBLISH_BUILD_GATE: bool(false),
  AGENT_HEALTH_URLS: z.string().optional(),
  AGENT_HEALTH_MARKER: z.string().trim().min(1).optional(),
  AGENT_HEALTH_STATUS: int(200, 100, 599),
  AGENT_HEALTH_TIMEOUT_MS: int(10_000, 100, 120_000),
  AGENT_HEALTH_RETRIES: int(10, 0, 100),
  AGENT_HEALTH_RETRY_DELAY_MS: int(30_000, 0, 600_000),
  AGENT_HEALTH_INITIAL_DELAY_MS: int(60_000, 0, 3_600_000),
  AGENT_MAX_FILE_BYTES: int(DEFAULT_RUN_LIMITS.maxFileBytes, 1_024, 64 * 1024 * 1024),
  AGENT_MAX_FILES_PER_RUN: int(DEFAULT_RUN_LIMITS.maxFiles, 1, 10_000),
  AGENT_MAX_TOTAL_BYTES_PER_RUN: int(DEFAULT_RUN_LIMITS.maxTotalBytes, 1_024, 512 * 1024 * 1024),
  AGENT_MAX_POSTS_PER_RUN: int(DEFAULT_RUN_LIMITS.maxPosts, 1, 1_000),
  AGENT_ENTITY_MAX_PRICE_FACTOR: z.coerce.number().finite().min(1.01).max(1_000).default(DEFAULT_ENTITY_MAX_PRICE_FACTOR),
  AGENT_MAX_HUBS_PER_RUN: int(DEFAULT_RUN_LIMITS.maxHubs ?? 2, 0, 20),
  AGENT_HUB_MAX_SHRINK: z.coerce.number().finite().min(0).max(0.9).default(DEFAULT_HUB_CHECK.maxShrink),
  AGENT_HUB_MAX_REMOVED_SOURCES: int(DEFAULT_HUB_CHECK.maxRemovedSources, 0, 20),
};

const publishSchema = z.object(publishEnvShape);
export type PublishEnv = z.infer<typeof publishSchema>;

/**
 * True when a remote URL carries userinfo other than the conventional SSH user `git`
 * (`git@host:org/repo.git`, `ssh://git@host/org/repo.git`). Rejects `https://token@host/...`
 * (a bare token, no colon), `https://user:pass@host/...` and any other user name, so no
 * credential can end up in the clone's .git/config.
 */
export function remoteHasCredentials(url: string): boolean {
  const u = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u);
  if (scheme) {
    const rest = u.slice(scheme[0].length);
    const authority = rest.split(/[/?#]/, 1)[0] ?? "";
    const at = authority.lastIndexOf("@");
    if (at < 0) return false;
    const userinfo = authority.slice(0, at);
    return !(scheme[1]!.toLowerCase() === "ssh" && userinfo === "git");
  }
  // A local path has no userinfo; scp-like syntax is [user@]host:path.
  if (u.startsWith("/") || u.startsWith(".")) return false;
  const scp = /^([^/:]*)@[^/:]+:/.exec(u);
  if (scp) return scp[1] !== "git";
  return (u.split(/[/:]/, 1)[0] ?? "").includes("@");
}

export interface PublishConfig {
  mode: "remote" | "local" | "off";
  dedicatedClone: boolean;
  expectedRemoteUrl: string | undefined;
  remote: string;
  branch: string;
  author: { name: string; email: string };
  sshKeyPath: string | undefined;
  knownHostsPath?: string | undefined;
  pushRetries: number;
  buildInContentGate: boolean;
  health: HealthSpec;
  /** Per-run size and count limits (defaults when omitted). */
  limits?: RunLimits;
  /** Largest accepted entity price change factor (default 3). */
  entityMaxPriceFactor?: number;
  /** Hub pre-check: largest accepted loss of body words (fraction) and source URLs replaced per refresh. */
  hubCheck?: { maxShrink: number; maxRemovedSources: number };
}

export class PublishConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid publish configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "PublishConfigError";
  }
}

/** Cross-field rules and the resulting config. Issues name variables, never values. */
export function buildPublishConfig(env: PublishEnv, agentMode: "production" | "development"): { config: PublishConfig; issues: string[] } {
  // Production without a remote defaults to "off" (the container's idle mode, logged loudly
  // by the scheduler); asking for "remote" explicitly without one is an error.
  const mode = env.AGENT_PUBLISH_MODE ?? (agentMode === "production" ? (env.AGENT_GIT_REMOTE ? "remote" : "off") : "local");
  const issues: string[] = [];
  if (mode === "remote") {
    if (!env.AGENT_REPO_DEDICATED) issues.push("AGENT_REPO_DEDICATED=true is required in remote publish mode (the clone is hard-reset before every pipeline)");
    if (!env.AGENT_GIT_REMOTE) issues.push("AGENT_GIT_REMOTE is required in remote publish mode (or set AGENT_PUBLISH_MODE=off to run without publishing)");
  }
  if (agentMode === "production" && mode === "local") issues.push("AGENT_PUBLISH_MODE=local is not allowed in production");
  if (env.AGENT_GIT_REMOTE && remoteHasCredentials(env.AGENT_GIT_REMOTE)) {
    issues.push("AGENT_GIT_REMOTE must not contain credentials (use a deploy key)");
  }
  const urls = (env.AGENT_HEALTH_URLS ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  for (const u of urls) {
    try {
      const p = new URL(u);
      if (p.protocol !== "https:" && p.protocol !== "http:") throw new Error("scheme");
      if (p.username || p.password) issues.push("AGENT_HEALTH_URLS must not contain credentials");
    } catch {
      issues.push("AGENT_HEALTH_URLS contains an invalid URL");
    }
  }
  return {
    issues,
    config: {
      mode,
      dedicatedClone: env.AGENT_REPO_DEDICATED,
      expectedRemoteUrl: env.AGENT_GIT_REMOTE,
      remote: "origin",
      branch: env.AGENT_GIT_BRANCH,
      author: { name: env.AGENT_GIT_AUTHOR_NAME, email: env.AGENT_GIT_AUTHOR_EMAIL },
      sshKeyPath: env.AGENT_GIT_SSH_KEY_PATH,
      knownHostsPath: env.AGENT_GIT_KNOWN_HOSTS_PATH,
      pushRetries: env.AGENT_PUBLISH_PUSH_RETRIES,
      buildInContentGate: env.AGENT_PUBLISH_BUILD_GATE,
      health: {
        targets: urls.map((url) => ({ url, expectedStatus: env.AGENT_HEALTH_STATUS, marker: env.AGENT_HEALTH_MARKER })),
        initialDelayMs: env.AGENT_HEALTH_INITIAL_DELAY_MS,
        timeoutMs: env.AGENT_HEALTH_TIMEOUT_MS,
        retries: env.AGENT_HEALTH_RETRIES,
        retryDelayMs: env.AGENT_HEALTH_RETRY_DELAY_MS,
      },
      limits: {
        maxFileBytes: env.AGENT_MAX_FILE_BYTES,
        maxFiles: env.AGENT_MAX_FILES_PER_RUN,
        maxTotalBytes: env.AGENT_MAX_TOTAL_BYTES_PER_RUN,
        maxPosts: env.AGENT_MAX_POSTS_PER_RUN,
        maxHubs: env.AGENT_MAX_HUBS_PER_RUN,
      },
      entityMaxPriceFactor: env.AGENT_ENTITY_MAX_PRICE_FACTOR,
      hubCheck: { maxShrink: env.AGENT_HUB_MAX_SHRINK, maxRemovedSources: env.AGENT_HUB_MAX_REMOVED_SOURCES },
    },
  };
}

/** Publish config alone (tests, tools). loadConfig validates the same rules at start-up. */
export function loadPublishConfig(agent: { mode: "production" | "development" }, source: Record<string, string | undefined> = process.env): PublishConfig {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = publishSchema.safeParse(cleaned);
  if (!parsed.success) throw new PublishConfigError(parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`));
  const { config, issues } = buildPublishConfig(parsed.data, agent.mode);
  if (issues.length) throw new PublishConfigError(issues);
  return config;
}
