/**
 * Auditor configuration (part of the one startup schema in config/env.ts):
 *
 *   AGENT_AUDIT_DIR                  the auditor's own clone (default <repo dir>/../audit-repo);
 *                                    never the content clone, never inside it
 *   AGENT_AUDIT_WORK_DIR             gate checkouts and logs (default <repo dir>/../audit-work)
 *   AGENT_AUDIT_MAX_CHANGES          findings fixed in code per run (default 3, 0 = findings only)
 *   AGENT_AUDIT_REPAIR_ROUNDS        model repair rounds after a failed gate (default 1)
 *   AGENT_AUDIT_SEARCH_DAYS          days of search data read (default 28)
 *   AGENT_SITE_URL                   live site origin (default https://openai.com.tr)
 *   AGENT_AUDIT_HEALTH_PATHS         comma-separated paths for the post-deploy check (default:
 *                                    13 paths across page types in both languages)
 *   AGENT_AUDIT_DEPLOY_TIMEOUT_MS    how long to wait for a deploy to show the new commit (30 min)
 *   AGENT_AUDIT_DEPLOY_POLL_MS       version poll interval (30 s)
 *   AGENT_AUDIT_REQUIRE_VERSION_MARKER  refuse to merge when the live site has no /version.txt
 *                                    (default true)
 *   AGENT_GATE_BROWSER_SUITES        run the Playwright smoke/edge/SEO suites (default true)
 *   AGENT_GATE_PERF                  run the Lighthouse budgets (default true)
 *   AGENT_GATE_TEST_PORT             first port of the gate's test servers (default 4480; the
 *                                    suites use up to +24, the perf server uses +1)
 *   AGENT_GATE_TOTAL_TIMEOUT_MIN     hard cap for one gate evaluation (default 150)
 */
import path from "node:path";
import { z } from "zod";
import { DEFAULT_HEALTH_PATHS } from "./health.js";

const bool = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback ? "true" : "false")
    .transform((v) => v === "true" || v === "1");
const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

export const auditEnvShape = {
  AGENT_AUDIT_DIR: z.string().trim().min(1).optional(),
  AGENT_AUDIT_WORK_DIR: z.string().trim().min(1).optional(),
  AGENT_AUDIT_MAX_CHANGES: int(3, 0, 10),
  AGENT_AUDIT_REPAIR_ROUNDS: int(1, 0, 3),
  AGENT_AUDIT_SEARCH_DAYS: int(28, 1, 480),
  AGENT_SITE_URL: z.string().trim().url().default("https://openai.com.tr"),
  AGENT_AUDIT_HEALTH_PATHS: z.string().optional(),
  AGENT_AUDIT_DEPLOY_TIMEOUT_MS: int(30 * 60_000, 60_000, 6 * 3_600_000),
  AGENT_AUDIT_DEPLOY_POLL_MS: int(30_000, 1_000, 600_000),
  AGENT_AUDIT_REQUIRE_VERSION_MARKER: bool(true),
  AGENT_GATE_BROWSER_SUITES: bool(true),
  AGENT_GATE_PERF: bool(true),
  AGENT_GATE_TEST_PORT: int(4480, 1024, 65000),
  AGENT_GATE_TOTAL_TIMEOUT_MIN: int(150, 10, 600),
};

export const auditEnvSchema = z.object(auditEnvShape);
export type AuditEnv = z.infer<typeof auditEnvSchema>;

export interface AuditSettings {
  dir: string;
  workDir: string;
  maxChanges: number;
  repairRounds: number;
  searchDays: number;
  siteUrl: string;
  healthPaths: string[];
  deployTimeoutMs: number;
  deployPollMs: number;
  requireVersionMarker: boolean;
  gate: { browserSuites: boolean; perf: boolean; testPort: number; totalTimeoutMs: number };
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(`${parent}${path.sep}`);

export function buildAuditSettings(env: AuditEnv, repoDir: string, mode: "production" | "development"): { settings: AuditSettings; issues: string[] } {
  const issues: string[] = [];
  const repo = path.resolve(repoDir);
  const dir = path.resolve(env.AGENT_AUDIT_DIR ?? path.join(path.dirname(repo), "audit-repo"));
  const workDir = path.resolve(env.AGENT_AUDIT_WORK_DIR ?? path.join(path.dirname(repo), "audit-work"));
  if (inside(dir, repo) || inside(repo, dir)) issues.push("AGENT_AUDIT_DIR must be outside AGENT_REPO_DIR (the auditor never works in the content clone)");
  if (inside(workDir, repo) || inside(workDir, dir) || inside(dir, workDir)) issues.push("AGENT_AUDIT_WORK_DIR must be outside AGENT_REPO_DIR and AGENT_AUDIT_DIR");
  let site: URL;
  try {
    site = new URL(env.AGENT_SITE_URL);
  } catch {
    // The field's own rule reports it (the cross-field check can run on an invalid value).
    site = new URL("https://openai.com.tr");
  }
  if (site.protocol !== "https:" && site.protocol !== "http:") issues.push("AGENT_SITE_URL must be an http(s) URL");
  if (mode === "production" && site.protocol !== "https:") issues.push("AGENT_SITE_URL must be https in production");
  if (site.username || site.password) issues.push("AGENT_SITE_URL must not contain credentials");
  const paths = (env.AGENT_AUDIT_HEALTH_PATHS ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  for (const p of paths) if (!/^\/[A-Za-z0-9._~/-]*$/.test(p)) issues.push("AGENT_AUDIT_HEALTH_PATHS must be site paths starting with /");
  return {
    issues,
    settings: {
      dir,
      workDir,
      maxChanges: env.AGENT_AUDIT_MAX_CHANGES,
      repairRounds: env.AGENT_AUDIT_REPAIR_ROUNDS,
      searchDays: env.AGENT_AUDIT_SEARCH_DAYS,
      siteUrl: site.origin,
      healthPaths: paths.length ? paths : [...DEFAULT_HEALTH_PATHS],
      deployTimeoutMs: env.AGENT_AUDIT_DEPLOY_TIMEOUT_MS,
      deployPollMs: env.AGENT_AUDIT_DEPLOY_POLL_MS,
      requireVersionMarker: env.AGENT_AUDIT_REQUIRE_VERSION_MARKER,
      gate: { browserSuites: env.AGENT_GATE_BROWSER_SUITES, perf: env.AGENT_GATE_PERF, testPort: env.AGENT_GATE_TEST_PORT, totalTimeoutMs: env.AGENT_GATE_TOTAL_TIMEOUT_MIN * 60_000 },
    },
  };
}
