/**
 * Environment configuration, validated once at startup.
 *
 * Mode and authentication (see Agent SDK docs, code.claude.com/docs/en/agent-sdk/overview
 * and /en/legal-and-compliance#authentication-and-credential-use):
 * - production: ANTHROPIC_API_KEY is required. The process refuses to start without it,
 *   and never forwards an OAuth token to the SDK.
 * - development: the API key is used if set. Otherwise the developer's own local
 *   Claude Code login is used, but only when AGENT_ALLOW_LOCAL_LOGIN=true is set
 *   explicitly, because Anthropic's terms direct Agent SDK products to API keys.
 *   Development is always a dry run: the orchestrator never commits or pushes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { buildGscConfig, gscEnvShape, gscIssues, type GscConfig } from "../gsc/config.js";
import { auditEnvShape, buildAuditSettings, type AuditSettings } from "../audit/config.js";
import { buildPublishConfig, publishEnvShape, type PublishConfig } from "../publish/config.js";
import { ROLE_IDS, type RoleId } from "../roles/ids.js";
import { registerSecret } from "../util/redact.js";

const usd = (fallback: number) =>
  z.coerce
    .number()
    .positive("must be a positive number of US dollars")
    .max(10_000, "is implausibly large")
    .default(fallback);

const bool = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback ? "true" : "false")
    .transform((v) => v === "true" || v === "1");

const modelId = (fallback: string) =>
  z
    .string()
    .regex(/^claude-[a-z0-9-]+$/, "must be a Claude model id such as claude-opus-5-5")
    .default(fallback);

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const envSchema = z
  .object({
    AGENT_MODE: z.enum(["production", "development"]).default("development"),
    ANTHROPIC_API_KEY: z
      .string()
      .trim()
      .min(1)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    AGENT_ALLOW_LOCAL_LOGIN: bool(false),
    AGENT_DRY_RUN: bool(false),
    DATABASE_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection string")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    AGENT_REPO_DIR: z.string().trim().min(1).default(path.resolve(AGENT_DIR, "..")),
    AGENT_TIMEZONE: z
      .string()
      .default("UTC")
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat("en-CA", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "must be an IANA time zone such as UTC or Europe/Istanbul"),
    AGENT_INSTANCE_ID: z
      .string()
      .trim()
      .min(1)
      .regex(/^[\x21-\x7e]+$/, "must be printable ASCII without spaces")
      .default(`${os.hostname()}:${process.pid}`),

    // Budget defaults. Monthly: the spec's $200 (the earlier $250 default was never approved).
    //   Costs from the live runs (booked at the SDK's figures): one article incl. a gate repair
    //   and a verifier revision $1.5-2.1 (writer runs $0.36-0.84, verifier runs $0.15-0.24); a hub
    //   refresh about one article; a scout pass with changes a few Haiku calls (cents).
    //   Daily: $6.40, so that 31 days at the daily cap ($198.40) stay under the monthly cap: the
    //   monthly cap halts the whole system until an operator resumes it, the daily cap only stops
    //   runs until the next day (AGENT_TIMEZONE), so the daily cap is the one that should bind.
    //   A run reserves its whole per-run cap before it starts, and a writer starts only if the
    //   day can also cover its verifier ($3 + $1 = $4): a day fits one article (two when the
    //   first is cheap) or one article plus a hub refresh on light days, plus the scout.
    //   Month: typical ~$110-130; the heaviest possible month under these caps $198.40 (31 days).
    //   Per run: writer $3 (3.5x the largest writer run seen; the SDK stops at 80%, $2.40),
    //   verifier $1 (4x the largest verifier run seen; SDK stop $0.80).
    AGENT_BUDGET_MONTHLY_USD: usd(200),
    AGENT_BUDGET_DAILY_USD: usd(6.4),
    AGENT_BUDGET_RUN_SCOUT_USD: usd(0.5),
    AGENT_BUDGET_RUN_WRITER_USD: usd(3),
    AGENT_BUDGET_RUN_VERIFIER_USD: usd(1),
    // Auditor (revised 2026-12-22 from the first live audit runs on Opus: review + 3 fixes $0.73,
    //   repair round $0.46): $4 is ~5x the largest run seen (the SDK stops at 80%, $3.20). Runs
    //   are sequential and each reserves $4: review (actual <= ~$1) + repair reservation $4 fits
    //   the $6.40 daily cap; the audit runs Monday 03:00, so that day's content gets what is left.
    AGENT_BUDGET_RUN_AUDITOR_USD: usd(4),

    AGENT_MODEL_SCOUT: modelId("claude-haiku-5-5"),
    AGENT_MODEL_WRITER: modelId("claude-opus-5-5"),
    AGENT_MODEL_VERIFIER: modelId("claude-sonnet-5-5"),
    AGENT_MODEL_AUDITOR: modelId("claude-opus-5-5"),

    // Scheduling and liveness
    AGENT_ENABLE_AUDITOR: bool(false),
    AGENT_GATE_ISOLATION: z.enum(["auto", "bwrap", "env"]).default("auto"),
    AGENT_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
    AGENT_HEARTBEAT_MAX_AGE_S: z.coerce.number().int().min(10).max(86_400).default(180),
    AGENT_MAX_TOPIC_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(3),
    // Hub overview upkeep: at most one hub refresh a day when no news topic qualifies.
    AGENT_HUB_REFRESH: bool(true),
    AGENT_HUB_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    // Dry-run week: where every dry-run pipeline run is archived (outside the clone), its size
    // cap, and the daily broken-draft check of the verifier.
    AGENT_DRY_RUN_ARCHIVE_DIR: z.string().trim().optional(),
    AGENT_DRY_RUN_ARCHIVE_MAX_MB: z.coerce.number().int().min(10).max(100_000).default(500),
    AGENT_DRY_RUN_BROKEN_DRAFT_CHECK: bool(true),
    // Reports (security audit C2): full daily, monthly and audit reports go to this private
    // directory, outside the clone (default: model-ledger-reports next to AGENT_REPO_DIR, i.e.
    // /data/model-ledger-reports on the volume). Committing a redacted public summary
    // (reports/public/) is an explicit opt-in.
    AGENT_REPORTS_DIR: z.string().trim().optional(),
    AGENT_COMMIT_PUBLIC_REPORTS: bool(false),
    // Hard bounds: database connect and statement timeouts, bounded shutdown.
    AGENT_DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(5_000),
    AGENT_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
    AGENT_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1_000).max(600_000).default(45_000),

    ...publishEnvShape,
    ...gscEnvShape,
    ...auditEnvShape,
  })
  .superRefine((env, ctx) => {
    if (env.AGENT_MODE === "production") {
      if (!env.ANTHROPIC_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["ANTHROPIC_API_KEY"],
          message: "is required in production (the local Claude Code login is never used in production)",
        });
      }
      if (!env.DATABASE_URL) {
        ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "is required in production" });
      }
      if (env.AGENT_ALLOW_LOCAL_LOGIN) {
        ctx.addIssue({
          code: "custom",
          path: ["AGENT_ALLOW_LOCAL_LOGIN"],
          message: "must not be set in production",
        });
      }
    } else if (!env.ANTHROPIC_API_KEY && !env.AGENT_ALLOW_LOCAL_LOGIN) {
      ctx.addIssue({
        code: "custom",
        path: ["ANTHROPIC_API_KEY"],
        message:
          "is not set. Set it, or set AGENT_ALLOW_LOCAL_LOGIN=true to use your own Claude Code login for local development",
      });
    }
    for (const [key, value] of Object.entries(env)) {
      if (key.startsWith("AGENT_BUDGET_RUN_") && typeof value === "number" && value > env.AGENT_BUDGET_DAILY_USD) {
        ctx.addIssue({ code: "custom", path: [key], message: "must not exceed AGENT_BUDGET_DAILY_USD" });
      }
    }
    for (const issue of buildPublishConfig(env, env.AGENT_MODE).issues) ctx.addIssue({ code: "custom", path: [], message: issue });
    for (const issue of gscIssues(env, env.AGENT_REPO_DIR)) ctx.addIssue({ code: "custom", path: [], message: issue });
    for (const issue of buildAuditSettings(env, env.AGENT_REPO_DIR, env.AGENT_MODE).issues) ctx.addIssue({ code: "custom", path: [], message: issue });
    if (env.AGENT_ENABLE_AUDITOR && env.AGENT_MODE === "production" && env.AGENT_GATE_ISOLATION === "env") {
      ctx.addIssue({ code: "custom", path: ["AGENT_GATE_ISOLATION"], message: "must not be env when the auditor is enabled in production (gates must run under bwrap)" });
    }
    if (env.AGENT_BUDGET_DAILY_USD > env.AGENT_BUDGET_MONTHLY_USD) {
      ctx.addIssue({
        code: "custom",
        path: ["AGENT_BUDGET_DAILY_USD"],
        message: "must not exceed AGENT_BUDGET_MONTHLY_USD",
      });
    }
  });

export type AuthMode = "api-key" | "local-login";

export interface AgentConfig {
  mode: "production" | "development";
  auth: AuthMode;
  /** Present only when auth is "api-key". Never log this. */
  apiKey: string | undefined;
  /** Every run is a dry run: no commit, no push. Always true in development. */
  dryRun: boolean;
  databaseUrl: string | undefined;
  repoDir: string;
  timeZone: string;
  instanceId: string;
  budget: {
    monthlyUsd: number;
    dailyUsd: number;
    perRunUsd: Record<RoleId, number>;
  };
  models: Record<RoleId, string>;
  publish: PublishConfig;
  /** Search Console (src/gsc); no credentials configured means no access, not an error. */
  gsc: GscConfig;
  /** The auditor's weekly job runs only when this is set (deploy/agent/README.md, "Auditor"). */
  enableAuditor: boolean;
  /** Auditor and code gate settings (src/audit/config.ts). */
  audit: AuditSettings;
  gateIsolation: "auto" | "bwrap" | "env";
  heartbeat: { intervalMs: number; maxAgeMs: number };
  maxTopicAttempts: number;
  /** Hub overview refresh (topics/hubs.ts). */
  hubs: { enabled: boolean; maxAgeDays: number };
  /**
   * Reports: `dir` is the private directory for full reports (outside the clone, never
   * committed); `commitPublicSummary` commits a redacted summary under reports/public/.
   */
  reports: { dir: string; commitPublicSummary: boolean };
  /** Dry-run archive (only used when dryRun is on); dir null = no archive. */
  dryRunArchive: { dir: string | null; maxBytes: number; brokenDraftCheck: boolean };
  /** Database connect and statement timeouts (a silent database never hangs a caller). */
  db: { connectTimeoutMs: number; statementTimeoutMs: number };
  /** How long the scheduler waits for running jobs on shutdown before it returns anyway. */
  shutdownGraceMs: number;
}

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid agent configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Parses and validates the environment. Throws ConfigError with a readable, secret-free message. */
/** realpath of the longest existing prefix of `p`, with the rest appended (the directory itself may not exist yet). */
function realPathLoose(p: string): string {
  const rest: string[] = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function loadConfig(source: Record<string, string | undefined> = process.env): AgentConfig {
  // An empty or whitespace-only variable (as in a copied .env.example) means "use the default".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    // Messages name the variable and the rule, never the received value.
    throw new ConfigError(parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")} ${i.message}` : i.message)));
  }
  const env = parsed.data;
  registerSecret(env.ANTHROPIC_API_KEY);
  registerSecret(env.GSC_SERVICE_ACCOUNT_KEY_B64);
  if (env.DATABASE_URL) {
    try {
      registerSecret(decodeURIComponent(new URL(env.DATABASE_URL).password));
    } catch {
      // The regex above already validated the scheme; an unparsable password is simply not registered.
    }
  }
  const perRunUsd = {
    scout: env.AGENT_BUDGET_RUN_SCOUT_USD,
    writer: env.AGENT_BUDGET_RUN_WRITER_USD,
    verifier: env.AGENT_BUDGET_RUN_VERIFIER_USD,
    auditor: env.AGENT_BUDGET_RUN_AUDITOR_USD,
  } satisfies Record<RoleId, number>;
  const models = {
    scout: env.AGENT_MODEL_SCOUT,
    writer: env.AGENT_MODEL_WRITER,
    verifier: env.AGENT_MODEL_VERIFIER,
    auditor: env.AGENT_MODEL_AUDITOR,
  } satisfies Record<RoleId, string>;
  for (const role of ROLE_IDS) if (!(role in perRunUsd)) throw new ConfigError([`missing budget for ${role}`]);
  // The archive lives outside the clone: the clone is reset to origin/main before every run,
  // and nothing in it may ever be staged.
  const repoDir = path.resolve(env.AGENT_REPO_DIR);
  const archiveDir = env.AGENT_DRY_RUN_ARCHIVE_DIR ? path.resolve(env.AGENT_DRY_RUN_ARCHIVE_DIR) : null;
  // Compared as REAL paths: a symlink (or a symlinked parent) into the clone is inside it.
  const realRepo = realPathLoose(repoDir);
  const realArchive = archiveDir ? realPathLoose(archiveDir) : null;
  if (realArchive && (realArchive === realRepo || realArchive.startsWith(`${realRepo}${path.sep}`))) {
    throw new ConfigError(["AGENT_DRY_RUN_ARCHIVE_DIR must be outside AGENT_REPO_DIR (the clone is reset before every run)"]);
  }
  const reportsDir = env.AGENT_REPORTS_DIR ? path.resolve(env.AGENT_REPORTS_DIR) : path.join(path.dirname(repoDir), "model-ledger-reports");
  const realReports = realPathLoose(reportsDir);
  if (realReports === realRepo || realReports.startsWith(`${realRepo}${path.sep}`)) {
    throw new ConfigError(["AGENT_REPORTS_DIR must be outside AGENT_REPO_DIR (reports hold spend and Search Console data and must never be committed to the public repository)"]);
  }

  return {
    mode: env.AGENT_MODE,
    auth: env.ANTHROPIC_API_KEY ? "api-key" : "local-login",
    apiKey: env.ANTHROPIC_API_KEY,
    dryRun: env.AGENT_MODE === "development" ? true : env.AGENT_DRY_RUN,
    databaseUrl: env.DATABASE_URL,
    repoDir: path.resolve(env.AGENT_REPO_DIR),
    timeZone: env.AGENT_TIMEZONE,
    instanceId: env.AGENT_INSTANCE_ID,
    budget: { monthlyUsd: env.AGENT_BUDGET_MONTHLY_USD, dailyUsd: env.AGENT_BUDGET_DAILY_USD, perRunUsd },
    models,
    publish: buildPublishConfig(env, env.AGENT_MODE).config,
    gsc: buildGscConfig(env),
    enableAuditor: env.AGENT_ENABLE_AUDITOR,
    audit: buildAuditSettings(env, env.AGENT_REPO_DIR, env.AGENT_MODE).settings,
    gateIsolation: env.AGENT_GATE_ISOLATION,
    heartbeat: { intervalMs: env.AGENT_HEARTBEAT_INTERVAL_MS, maxAgeMs: env.AGENT_HEARTBEAT_MAX_AGE_S * 1000 },
    maxTopicAttempts: env.AGENT_MAX_TOPIC_ATTEMPTS,
    hubs: { enabled: env.AGENT_HUB_REFRESH, maxAgeDays: env.AGENT_HUB_MAX_AGE_DAYS },
    reports: { dir: reportsDir, commitPublicSummary: env.AGENT_COMMIT_PUBLIC_REPORTS },
    dryRunArchive: { dir: archiveDir, maxBytes: env.AGENT_DRY_RUN_ARCHIVE_MAX_MB * 1024 * 1024, brokenDraftCheck: env.AGENT_DRY_RUN_BROKEN_DRAFT_CHECK },
    db: { connectTimeoutMs: env.AGENT_DB_CONNECT_TIMEOUT_MS, statementTimeoutMs: env.AGENT_DB_STATEMENT_TIMEOUT_MS },
    shutdownGraceMs: env.AGENT_SHUTDOWN_GRACE_MS,
  };
}
