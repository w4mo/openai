/**
 * URL builders. Pure (no Node/server-only imports), usable anywhere.
 *
 * Every builder returns a root-relative path that ends with `/` (the site is
 * a static export with `trailingSlash: true`). English lives at the root,
 * Turkish under `/tr`, with the same path segments in both languages:
 *
 *   /  /blog/  /blog/{slug}/  /{company}/  /models/  /models/{slug}/  /compare/
 *   /compare/{a}-vs-{b}/  /pricing/  /topics/{slug}/  /about/ ...
 *
 * Entity slugs (companies, models, topics, comparisons) are the same in both
 * languages; only posts have per-language slugs.
 */
import { comparisonSlug } from "@/lib/content/compare-slug";
import { LANGS, type Lang } from "@/lib/content/langs";

export const DEFAULT_SITE_URL = "https://openai.com.tr";

export const STATIC_PAGES = ["about", "methodology", "corrections"] as const;
export type StaticPage = (typeof STATIC_PAGES)[number];

/** Path prefix of a language: "" for English, "/tr" for Turkish. */
export function langPrefix(lang: Lang): string {
  return lang === "en" ? "" : `/${lang}`;
}

function build(lang: Lang, ...segments: string[]): string {
  for (const s of segments) {
    if (!s || s.includes("/")) throw new Error(`routes: invalid path segment \`${s}\``);
  }
  const rest = segments.map(encodeURIComponent).join("/");
  return `${langPrefix(lang)}/${rest}${rest ? "/" : ""}`;
}

export const homeUrl = (lang: Lang) => build(lang);
export const postUrl = (post: { lang: Lang; slug: string }) => build(post.lang, "blog", post.slug);
/** The article archive (every post of a language, newest first, paginated). */
export const blogUrl = (lang: Lang) => build(lang, "blog");
export const companyUrl = (lang: Lang, slug: string) => build(lang, slug);
export const modelsUrl = (lang: Lang) => build(lang, "models");
export const modelUrl = (lang: Lang, slug: string) => build(lang, "models", slug);
export const compareIndexUrl = (lang: Lang) => build(lang, "compare");
/** `a`/`b` are entity slugs, in any order; the URL always uses the canonical order. */
export const compareUrl = (lang: Lang, a: string, b: string) => build(lang, "compare", comparisonSlug(a, b));
/** For an already-canonical comparison slug (a registry id). */
export const compareSlugUrl = (lang: Lang, pairSlug: string) => build(lang, "compare", pairSlug);
export const pricingUrl = (lang: Lang) => build(lang, "pricing");
export const topicUrl = (lang: Lang, slug: string) => build(lang, "topics", slug);
export const staticPageUrl = (lang: Lang, page: StaticPage) => build(lang, page);

/** Site origin without a trailing slash, from `NEXT_PUBLIC_SITE_URL` (default https://openai.com.tr). */
export function siteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim() || DEFAULT_SITE_URL;
  return raw.replace(/\/+$/, "");
}

/** Absolute URL for a root-relative path: `absoluteUrl("/tr/")` -> `https://openai.com.tr/tr/`. */
export function absoluteUrl(path: string): string {
  if (!path.startsWith("/")) throw new Error(`absoluteUrl: expected a root-relative path, got \`${path}\``);
  return `${siteUrl()}${path}`;
}

/**
 * List pages may later be split into `/page/2/`-style pages. `pageNumber` is
 * 1-based; absent or 1 means the first page (the plain URL). Every page of a
 * sequence is its own canonical URL (`.../page/2/`), as Google recommends.
 */
export type Paginated = { pageNumber?: number };

/**
 * Language-independent identity of a page. Every view describes its page with
 * one of these; it is enough to build the URL in either language and, in
 * `buildMetadata`, the canonical and hreflang tags (both directions of an
 * hreflang pair come from the same `PageRef`, so they are reciprocal).
 */
export type PageRef =
  | ({ type: "home" } & Paginated)
  | ({ type: "blog" } & Paginated)
  | {
      type: "post";
      /** The post being shown and its other-language version (null when none exists). */
      post: { lang: Lang; slug: string };
      translation: { lang: Lang; slug: string } | null;
    }
  | ({ type: "company"; slug: string } & Paginated)
  | ({ type: "models" } & Paginated)
  | {
      type: "model";
      slug: string;
      /**
       * Languages in which the page is thin (`assessModelPage`). A thin page
       * still exists (the switcher links to it) but is `noindex, follow` and
       * left out of hreflang sets until its data arrives.
       */
      thinLangs?: readonly Lang[];
    }
  | ({ type: "compareIndex" } & Paginated)
  | { type: "compare"; slug: string }
  | { type: "pricing" }
  | ({
      type: "topic";
      slug: string;
      /** Languages in which the topic page exists (topics only get a page in languages with posts on them). */
      langs: readonly Lang[];
    } & Paginated)
  | { type: "static"; page: StaticPage }
  | { type: "notFound" };

/** 1-based page number of a (possibly) paginated page; 1 for every other page. */
export function pageNumberOf(page: PageRef): number {
  const n = "pageNumber" in page ? page.pageNumber : undefined;
  if (n === undefined) return 1;
  if (!Number.isInteger(n) || n < 1) throw new Error(`routes: invalid page number \`${n}\``);
  return n;
}

/** The same page reference, pointing at the first page of its sequence. */
export function firstPageOf(page: PageRef): PageRef {
  if (!("pageNumber" in page)) return page;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { pageNumber, ...rest } = page;
  return rest as PageRef;
}

/** URL of `page` in `lang`, or null if that page does not exist in `lang`. */
export function pageUrl(lang: Lang, page: PageRef): string | null {
  const base = firstPageUrl(lang, page);
  const n = pageNumberOf(page);
  return base && n > 1 ? `${base}page/${n}/` : base;
}

function firstPageUrl(lang: Lang, page: PageRef): string | null {
  switch (page.type) {
    case "home":
      return homeUrl(lang);
    case "blog":
      return blogUrl(lang);
    case "post": {
      const version = [page.post, page.translation].find((p) => p?.lang === lang);
      return version ? postUrl(version) : null;
    }
    case "company":
      return companyUrl(lang, page.slug);
    case "models":
      return modelsUrl(lang);
    case "model":
      return modelUrl(lang, page.slug);
    case "compareIndex":
      return compareIndexUrl(lang);
    case "compare":
      return compareSlugUrl(lang, page.slug);
    case "pricing":
      return pricingUrl(lang);
    case "topic":
      return page.langs.includes(lang) ? topicUrl(lang, page.slug) : null;
    case "static":
      return staticPageUrl(lang, page.page);
    case "notFound":
      return null;
  }
}

/**
 * The equivalent page in the other language: for a post, its translation's
 * URL or null when there is no translation; for entity/section pages, the same
 * path under the other prefix (the first page, for a paginated list: page N
 * of a list in one language is not page N of the other). Null means "no
 * equivalent"; callers fall back to the other language's home.
 */
export function alternateLangUrl(lang: Lang, page: PageRef): string | null {
  return pageUrl(lang === "en" ? "tr" : "en", firstPageOf(page));
}

/**
 * Languages in which `page` exists and is meant to be indexed: where `pageUrl`
 * is non-null, minus a model page's thin languages. Both versions' hreflang
 * sets come from this one list, so they are reciprocal by construction.
 * Use it (with `pageNumberOf`) to decide what goes in a sitemap.
 */
export function indexableLangs(page: PageRef): Lang[] {
  return LANGS.filter(
    (l) => pageUrl(l, page) !== null && !(page.type === "model" && page.thinLangs?.includes(l)),
  );
}
