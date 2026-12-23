/**
 * Source registry and change-detection types.
 *
 * A source is one official URL the scout watches (a pricing page, a changelog, a
 * feed). The registry file (agent/data/sources.json) is the desired set; the
 * `sources` table plus `source_state` hold what the agent has observed.
 */
import { z } from "zod";

export const SOURCE_KINDS = [
  "pricing_page",
  "model_list",
  "changelog",
  "blog",
  "research_list",
  "status_page",
  "deprecations",
  "feed",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const FETCH_METHODS = ["feed", "page"] as const;
export type FetchMethod = (typeof FETCH_METHODS)[number];

export const PRIORITIES = ["high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const FREQUENCIES = ["hourly", "daily", "weekly", "monthly", "irregular"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

const registryId = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and dashes");

export const SourceDefSchema = z
  .object({
    id: registryId,
    /** A tracked company entity id (content/entities/companies) or "industry". Other labs: lowercase slug. */
    company: registryId,
    kind: z.enum(SOURCE_KINDS),
    url: z
      .string()
      .url()
      .refine((u) => u.startsWith("https://"), "https only"),
    method: z.enum(FETCH_METHODS),
    priority: z.enum(PRIORITIES),
    frequency: z.enum(FREQUENCIES),
    notes: z.string().max(400).default(""),
    /** Other hostnames this source may legitimately redirect to (the URL's own host is always allowed). */
    alternateHosts: z.array(z.string().regex(/^[a-z0-9.-]+$/i, "a bare hostname")).max(10).optional(),
    /** false keeps the source registered but never fetched. */
    enabled: z.boolean().default(true),
    /** The URL the page ended at when it was last verified by hand (after redirects), for the record. */
    verifiedUrl: z.string().url().optional(),
    /** Date (YYYY-MM-DD) the URL was last confirmed to load and be the intended page. */
    verifiedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /**
     * Older or alternative URLs confirmed by hand (on `verifiedOn`) to redirect to this page,
     * or to the page whose Markdown view `url` is. Entity files may cite them; watching this
     * source covers them. Never fetched.
     */
    aliases: z
      .array(
        z
          .string()
          .url()
          .refine((u) => u.startsWith("https://"), "https only"),
      )
      .max(10)
      .optional(),
  })
  .strict();
export type SourceDef = z.infer<typeof SourceDefSchema>;

/**
 * The page a URL names, for deciding whether a cited URL is watched: no fragment, no
 * trailing slash, and a Markdown view (`page.md`) counts as the page itself.
 */
export function pageKey(u: string): string {
  const url = new URL(u);
  url.hash = "";
  return url.toString().replace(/\.md$/, "").replace(/\/+$/, "");
}

/** Every page this source covers (its URL, verified final URL and aliases), as `pageKey`s. */
export function watchedPages(d: SourceDef): string[] {
  return [d.url, d.verifiedUrl ?? d.url, ...(d.aliases ?? [])].map(pageKey);
}

export const RegistryFileSchema = z
  .object({
    version: z.literal(1),
    sources: z.array(SourceDefSchema).min(1),
  })
  .strict()
  .superRefine((file, ctx) => {
    const ids = new Set<string>();
    const urls = new Set<string>();
    file.sources.forEach((s, i) => {
      if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: ["sources", i, "id"], message: `duplicate id ${s.id}` });
      ids.add(s.id);
      const key = canonicalUrl(s.url);
      if (urls.has(key)) ctx.addIssue({ code: "custom", path: ["sources", i, "url"], message: `duplicate url ${s.url}` });
      urls.add(key);
    });
    // An alias names a page this source covers; it may not also be another source's page.
    const pages = new Map<string, string>();
    file.sources.forEach((s) => {
      for (const p of [s.url, s.verifiedUrl ?? s.url].map(pageKey)) if (!pages.has(p)) pages.set(p, s.id);
    });
    file.sources.forEach((s, i) => {
      (s.aliases ?? []).forEach((a, j) => {
        const owner = pages.get(pageKey(a));
        if (owner !== undefined && owner !== s.id) ctx.addIssue({ code: "custom", path: ["sources", i, "aliases", j], message: `alias ${a} is the page of source ${owner}` });
        else if (owner === undefined) pages.set(pageKey(a), s.id);
      });
    });
  });
export type RegistryFile = z.infer<typeof RegistryFileSchema>;

/** Registry URLs are compared and stored in this form (no fragment). */
export function canonicalUrl(u: string): string {
  const url = new URL(u);
  url.hash = "";
  return url.toString();
}

/** Outcome of one fetch attempt. Only "changed" and "new_items" lead to an LLM step. */
export type CheckOutcome =
  | "changed"
  | "new_items"
  | "unchanged"
  | "not_modified"
  | "baseline"
  | "noise_only"
  | "failed";

export type FailureKind =
  | "network"
  | "timeout"
  | "http_error"
  | "robots_disallowed"
  | "robots_unavailable"
  | "url_refused"
  | "too_large"
  | "empty_body"
  | "bot_challenge"
  | "login_wall"
  | "parse_error"
  | "redirect_loop";

export interface FeedEntry {
  /** GUID or id when present, else the link. */
  id: string;
  link: string;
  title: string;
  publishedAt: Date | null;
  summary: string;
}

export interface Diff {
  added: string[];
  removed: string[];
  /** Counts before capping. */
  addedTotal: number;
  removedTotal: number;
  truncated: boolean;
  /** Most of the page changed at once (a redesign or re-render), so line-level facts are unreliable. */
  bulk?: boolean;
}

/** What one changed source hands to the scout LLM step (and what is kept until it ran). */
export interface PendingChange {
  sourceId: number;
  registryId: string;
  company: string;
  kind: SourceKind;
  url: string;
  detectedAt: string;
  contentHash: string | null;
  /** Page sources: the page title. */
  title?: string;
  /** Page sources: the capped diff. */
  diff: Diff | null;
  /** Feed sources: the new entries. */
  items: Array<{ id: string; link: string; title: string; publishedAt: string | null; summary: string; /** source_items id, when stored */ itemId?: number }>;
  /** source_items ids stored for this change. */
  sourceItemIds: number[];
  /** Scout runs that failed on this change without a transient cause; dropped after a few. */
  attempts?: number;
}

export interface CheckDetail {
  outcome: CheckOutcome;
  failure: FailureKind | null;
  httpStatus: number | null;
  bytes: number | null;
  durationMs: number;
  changed: boolean;
}
