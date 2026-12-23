/**
 * Search Console configuration (validated with everything else in config/env.ts).
 *
 *   GSC_SERVICE_ACCOUNT_KEY_FILE  path of the service-account JSON key (outside the repository)
 *   GSC_SERVICE_ACCOUNT_KEY_B64   or the same JSON, base64 encoded. Set at most one. Neither: no
 *                                 Search Console access, every call reports "unavailable".
 *   GSC_PROPERTY                  default sc-domain:openai.com.tr
 *   GSC_TARGET_QUERY              the success-metric query, default "openai"
 *   GSC_COUNTRIES                 comma-separated ISO 3166-1 alpha-3 markets, default TUR,USA
 *   GSC_SITEMAP_URL               default https://openai.com.tr/sitemap.xml
 *   GSC_REFETCH_DAYS              latest days fetched again on every run (data is revised), default 5
 *   GSC_BACKFILL_DAYS             how far back missing days are filled in, default 30
 *   GSC_TOP_ROWS                  top queries / pages kept per day, default 50
 *   GSC_INSPECTIONS_PER_RUN       URL Inspection calls per daily run, default 200 (the quota is 2,000 per day per site)
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

export const gscEnvShape = {
  GSC_SERVICE_ACCOUNT_KEY_FILE: z.string().trim().min(1).optional(),
  GSC_SERVICE_ACCOUNT_KEY_B64: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9+/_-]+={0,2}$/, "must be base64 text")
    .optional(),
  GSC_PROPERTY: z
    .string()
    .trim()
    .regex(/^(sc-domain:[a-z0-9.-]+|https?:\/\/[^\s]+\/)$/i, "must be sc-domain:example.com or a URL-prefix property ending in /")
    .default("sc-domain:openai.com.tr"),
  GSC_TARGET_QUERY: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\p{L}\p{N} ._-]+$/u, "must be plain words (letters, digits, spaces, . _ -)")
    .default("openai"),
  GSC_COUNTRIES: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}(\s*,\s*[A-Za-z]{3})*$/, "must be comma-separated 3-letter country codes such as TUR,USA")
    .default("TUR,USA"),
  GSC_SITEMAP_URL: z.string().trim().url().refine((u) => u.startsWith("https://"), "must be an https URL").default("https://openai.com.tr/sitemap.xml"),
  GSC_REFETCH_DAYS: int(5, 1, 14),
  GSC_BACKFILL_DAYS: int(30, 1, 120),
  GSC_TOP_ROWS: int(50, 5, 500),
  GSC_INSPECTIONS_PER_RUN: int(200, 0, 1_800),
};

export interface GscConfig {
  keyFile: string | undefined;
  keyB64: string | undefined;
  property: string;
  targetQuery: string;
  countries: string[];
  sitemapUrl: string;
  refetchDays: number;
  backfillDays: number;
  topRows: number;
  inspectionsPerRun: number;
}

type GscEnv = z.output<z.ZodObject<typeof gscEnvShape>>;

/** Real path of `p`: symlinks resolved on its longest existing ancestor, the rest appended. */
export function realPathOf(p: string): string {
  const rest: string[] = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** Cross-field rules; returns issues (variable names and rules only, never values). */
export function gscIssues(env: GscEnv, repoDir: string): string[] {
  const issues: string[] = [];
  if (env.GSC_SERVICE_ACCOUNT_KEY_FILE && env.GSC_SERVICE_ACCOUNT_KEY_B64) {
    issues.push("GSC_SERVICE_ACCOUNT_KEY_FILE and GSC_SERVICE_ACCOUNT_KEY_B64 must not both be set");
  }
  if (env.GSC_SERVICE_ACCOUNT_KEY_FILE) {
    // Compared as real paths too (symlinks resolved on the existing part of each path): a
    // symlink into the clone, or a clone reached through a symlink, is still inside it.
    const inside = (file: string, repo: string) => file === repo || file.startsWith(`${repo}${path.sep}`);
    const file = path.resolve(env.GSC_SERVICE_ACCOUNT_KEY_FILE);
    const repo = path.resolve(repoDir);
    if (inside(file, repo) || inside(realPathOf(file), realPathOf(repo))) issues.push("GSC_SERVICE_ACCOUNT_KEY_FILE must be outside AGENT_REPO_DIR (a key inside the clone could be committed)");
  }
  try {
    const host = new URL(env.GSC_SITEMAP_URL).hostname;
    const prop = env.GSC_PROPERTY;
    const propHost = prop.startsWith("sc-domain:") ? prop.slice("sc-domain:".length) : new URL(prop).hostname;
    if (host !== propHost && !host.endsWith(`.${propHost}`)) issues.push("GSC_SITEMAP_URL must be on the host of GSC_PROPERTY");
  } catch {
    // an unparsable URL or property is reported by its own field rule
  }
  return issues;
}

export function buildGscConfig(env: GscEnv): GscConfig {
  return {
    keyFile: env.GSC_SERVICE_ACCOUNT_KEY_FILE,
    keyB64: env.GSC_SERVICE_ACCOUNT_KEY_B64,
    property: env.GSC_PROPERTY,
    targetQuery: env.GSC_TARGET_QUERY,
    countries: [...new Set(env.GSC_COUNTRIES.split(",").map((c) => c.trim().toUpperCase()))],
    sitemapUrl: env.GSC_SITEMAP_URL,
    refetchDays: env.GSC_REFETCH_DAYS,
    backfillDays: env.GSC_BACKFILL_DAYS,
    topRows: env.GSC_TOP_ROWS,
    inspectionsPerRun: env.GSC_INSPECTIONS_PER_RUN,
  };
}
