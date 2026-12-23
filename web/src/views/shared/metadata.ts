import type { Metadata } from "next";
import type { Lang } from "@/lib/i18n";
import {
  absoluteUrl,
  indexableLangs,
  pageNumberOf,
  pageUrl,
  staticPageUrl,
  type PageRef,
} from "@/lib/routes";

/* -------------------------------------------------------------------------- */
/* Rules (one place; tests in __tests__/metadata.test.ts, export checks in     */
/* scripts/check-html.mjs)                                                     */
/* -------------------------------------------------------------------------- */

export const SITE_NAME = "Model Ledger";
export const TITLE_SUFFIX = ` | ${SITE_NAME}`;
/** Longest `<title>` we aim for, suffix included. */
export const TITLE_MAX = 60;

/** `og:locale` per language. */
export const OG_LOCALE: Record<Lang, string> = { en: "en_US", tr: "tr_TR" };

/** Indexable pages: allow large image previews and full-length snippets. */
export const INDEX_ROBOTS = {
  index: true,
  follow: true,
  "max-image-preview": "large",
  "max-snippet": -1,
} as const satisfies Metadata["robots"];

/** Pages kept out of the index whose links are still worth following. */
export const NOINDEX_ROBOTS = { index: false, follow: true } as const satisfies Metadata["robots"];

const PAGE_LABEL: Record<Lang, (n: number) => string> = {
  en: (n) => `page ${n}`,
  tr: (n) => `sayfa ${n}`,
};

/* -------------------------------------------------------------------------- */
/* Input                                                                       */
/* -------------------------------------------------------------------------- */

/** A share image (absolute URL). Wire it from the share-image helper. */
export type ShareImage = { url: string; width: number; height: number; alt: string };

/** Open Graph `article:*` data for posts. */
export type ArticleMeta = {
  /** ISO 8601 date or date-time. */
  publishedTime: string;
  modifiedTime: string;
  /** Primary section (the post's first topic). */
  section?: string;
  tags?: readonly string[];
};

export type PageMeta = {
  /** Page title without the site suffix; `buildMetadata` adds " | Model Ledger" when it fits. */
  title: string;
  /**
   * Shorter title for `<title>`/`og:title` only (a post's `seoTitle`); the
   * page's h1 keeps `title`.
   */
  seoTitle?: string;
  description: string;
  /** Page identity; enough to derive canonical and hreflang URLs. */
  page: PageRef;
  /** Use the title as-is, without the site suffix (home page). */
  absoluteTitle?: boolean;
  /** Force `noindex, follow` (404). Thin model pages get it from their `PageRef`. */
  noindex?: boolean;
  /** Present for posts: `og:type` becomes `article`. */
  article?: ArticleMeta;
  /** Share image; `og:image`/`twitter:image` are emitted only when given. */
  image?: ShareImage;
};

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The `<title>` text. Rule: `{seoTitle ?? title}` (plus ", page N" past the
 * first page) followed by " | Model Ledger" when the whole fits 60
 * characters; otherwise the bare title, so a long title is never cut
 * mid-brand. `absoluteTitle` (home) is used as written.
 */
export function documentTitle(lang: Lang, meta: Pick<PageMeta, "title" | "seoTitle" | "absoluteTitle" | "page">): string {
  const n = pageNumberOf(meta.page);
  const base = (meta.seoTitle ?? meta.title).trim();
  const paged = n > 1 ? `${base} (${PAGE_LABEL[lang](n)})` : base;
  if (meta.absoluteTitle) return paged;
  const withSuffix = paged + TITLE_SUFFIX;
  return withSuffix.length <= TITLE_MAX ? withSuffix : paged;
}


/** Is this version of the page meant to be indexed? */
export function isIndexable(lang: Lang, meta: Pick<PageMeta, "page" | "noindex">): boolean {
  return !meta.noindex && indexableLangs(meta.page).includes(lang);
}

/**
 * hreflang map for a page, or null when it should carry none (noindex
 * pages). Rule: every indexable language version lists itself and every
 * other indexable version; `x-default` points to the English version when
 * there is one. A page with no equivalent lists only itself (plus x-default
 * when it is English). Pages past the first of a paginated list have no
 * cross-language equivalent (different items), so they list only themselves.
 */
export function hreflangs(lang: Lang, meta: Pick<PageMeta, "page" | "noindex">): Record<string, string> | null {
  if (!isIndexable(lang, meta)) return null;
  const cluster = pageNumberOf(meta.page) > 1 ? [lang] : indexableLangs(meta.page);
  const out: Record<string, string> = {};
  for (const l of cluster) out[l] = absoluteUrl(pageUrl(l, meta.page)!);
  if (out.en) out["x-default"] = out.en;
  return out;
}

/* -------------------------------------------------------------------------- */
/* Builder                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The single place that turns a view's `PageMeta` into Next `Metadata`.
 * Every route's `generateMetadata` goes through here: title, description,
 * canonical, hreflang, robots, Open Graph, Twitter and publisher.
 */
export function buildMetadata(lang: Lang, meta: PageMeta): Metadata {
  const title = documentTitle(lang, meta);
  const n = pageNumberOf(meta.page);
  const pagePrefix = n > 1 ? `${PAGE_LABEL[lang](n).replace(/^./, (c) => c.toUpperCase())}. ` : "";
  // Descriptions are validated, not cut: view-built ones are bounded by
  // `fitSentences`, post descriptions over 160 get a content:check warning
  // (the h1 subtitle shows the same text, so it is kept whole), and
  // check-html enforces 120-160 on every indexable page.
  const description = (pagePrefix + meta.description).trim();
  const path = pageUrl(lang, meta.page);
  const url = path ? absoluteUrl(path) : undefined;
  const indexable = isIndexable(lang, meta);
  const languages = hreflangs(lang, meta);
  const alternateLocale = Object.keys(languages ?? {})
    .filter((l): l is Lang => l !== lang && l !== "x-default")
    .map((l) => OG_LOCALE[l]);
  // og:title carries the page's own title; og:site_name carries the brand.
  const ogTitle = meta.absoluteTitle ? title : n > 1 ? title.replace(TITLE_SUFFIX, "") : (meta.seoTitle ?? meta.title);
  const images = meta.image ? [{ ...meta.image }] : undefined;
  const about = absoluteUrl(staticPageUrl(lang, "about"));

  return {
    title: { absolute: title },
    description,
    // Next already emits `<meta name="robots" content="noindex">` on its
    // not-found output; a second tag would only duplicate it.
    ...(meta.page.type === "notFound" ? {} : { robots: indexable ? INDEX_ROBOTS : NOINDEX_ROBOTS }),
    ...(url ? { alternates: { canonical: url, ...(languages ? { languages } : {}) } } : {}),
    // Content is AI-written and published by Model Ledger; no human byline is invented.
    publisher: SITE_NAME,
    ...(meta.article ? { authors: [{ name: SITE_NAME, url: about }] } : {}),
    openGraph: {
      siteName: SITE_NAME,
      locale: OG_LOCALE[lang],
      ...(alternateLocale.length ? { alternateLocale } : {}),
      title: ogTitle,
      description,
      ...(url ? { url } : {}),
      ...(images ? { images } : {}),
      ...(meta.article
        ? {
            type: "article" as const,
            publishedTime: meta.article.publishedTime,
            modifiedTime: meta.article.modifiedTime,
            ...(meta.article.section ? { section: meta.article.section } : {}),
            ...(meta.article.tags?.length ? { tags: [...meta.article.tags] } : {}),
          }
        : { type: "website" as const }),
    },
    twitter: {
      card: images ? "summary_large_image" : "summary",
      title: ogTitle,
      description,
      ...(images ? { images } : {}),
    },
  };
}
