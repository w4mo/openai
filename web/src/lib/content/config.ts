import path from "node:path";

export { LANGS, isLang, type Lang } from "./langs";

/**
 * Absolute path of the content root (the folder holding `posts/` and `entities/`).
 *
 * Defaults to `<cwd>/../content`, which is the repo-root `content/` folder when
 * Next.js, the content:check script or vitest run from `web/`.
 * Override with the `CONTENT_DIR` env var (absolute, or relative to cwd).
 */
export function getContentRoot(): string {
  const fromEnv = process.env.CONTENT_DIR;
  if (fromEnv && fromEnv.trim() !== "") return path.resolve(fromEnv);
  return path.resolve(process.cwd(), "..", "content");
}

/** Drafts are hidden from lists and `getPost` unless explicitly enabled. */
export function shouldIncludeDrafts(): boolean {
  if (process.env.CONTENT_INCLUDE_DRAFTS === "1") return true;
  if (process.env.CONTENT_INCLUDE_DRAFTS === "0") return false;
  return process.env.NODE_ENV === "development";
}

/** Words per minute used for `readingTimeMinutes`. */
export const WORDS_PER_MINUTE = 200;

/**
 * First path segments that company slugs must not use, because company pages
 * live at the site root (`/{company}`) next to these sections.
 */
export const RESERVED_ROOT_SLUGS = [
  "en",
  "tr",
  "blog",
  "models",
  "compare",
  "pricing",
  "topics",
  "about",
  "methodology",
  "corrections",
  "rss",
  "feed",
  "sitemap",
  "robots",
  "llms",
  "api",
  "_next",
  // `/page/{n}/` continues the home feed (pagination).
  "page",
] as const;

/** Post slugs that would collide with fixed routes under `/blog/` (`/blog/page/{n}/` paginates the archive). */
export const RESERVED_POST_SLUGS = ["page"] as const;
