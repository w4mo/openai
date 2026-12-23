/**
 * Every page the static export emits, derived from content alone. Pure (no
 * Node or server-only imports): the content check (`readContent`), the
 * content store, internal-link validation and the automatic entity linker
 * all read it, so "does this link target exist and is it indexable?" has one
 * answer at check time and at render time.
 *
 * The rules mirror the views: topic pages exist per language only with
 * posts; model pages are noindex where thin (`assessModelPage`, also used by
 * ModelView through `modelAssessment` below); growing post lists are split
 * into pages of `FEED_PAGE_SIZE` / `ARCHIVE_PAGE_SIZE`. scripts/check-html.mjs
 * crawls the real export and fails on any link that does not resolve, so a
 * drift between this index and the routes cannot ship silently.
 */
import { assessModelPage, type ModelPageAssessment } from "@/components/model-list";
import { ARCHIVE_PAGE_SIZE, FEED_PAGE_SIZE, pageCount } from "@/lib/pagination";
import { indexableLangs, pageUrl, STATIC_PAGES, type PageRef } from "@/lib/routes";
import { LANGS, type Lang } from "./langs";
import type { Company, Comparison, Model, Topic } from "./schemas";

/** The post fields the index needs (a full `Post` satisfies it). */
export interface IndexPost {
  lang: Lang;
  slug: string;
  translationKey: string;
  publishedAt: string;
  companies: readonly string[];
  models: readonly string[];
  topics: readonly string[];
}

/** Visible content: posts already filtered to what the export publishes (no drafts in production). */
export interface SiteData<P extends IndexPost = IndexPost> {
  posts: readonly P[];
  companies: readonly Company[];
  models: readonly Model[];
  topics: readonly Topic[];
  comparisons: readonly Comparison[];
}

export interface IndexedPage {
  lang: Lang;
  /** Root-relative URL with trailing slash, as `pageUrl` builds it. */
  path: string;
  ref: PageRef;
  /** False for exported `noindex, follow` pages (thin model pages). */
  indexable: boolean;
}

export interface SiteIndex {
  get(lang: Lang, path: string): IndexedPage | undefined;
  pages(lang: Lang): IndexedPage[];
}

/** Newest first (publishedAt desc, then slug): the order of every post list. */
export function byNewest(a: Pick<IndexPost, "publishedAt" | "slug">, b: Pick<IndexPost, "publishedAt" | "slug">): number {
  const diff = Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  return diff !== 0 ? diff : a.slug.localeCompare(b.slug);
}

export function postsIn<P extends IndexPost>(data: SiteData<P>, lang: Lang): P[] {
  return data.posts.filter((p) => p.lang === lang).sort(byNewest);
}

/** Thin-page assessment of a model page in `lang` (the single rule ModelView renders). */
export function modelAssessment(data: SiteData, model: Model, lang: Lang): ModelPageAssessment {
  return assessModelPage({
    hasPricing: Boolean(model.pricing),
    hasReleaseDate: Boolean(model.releaseDate),
    hasContextWindow: Boolean(model.contextWindowTokens),
    hasRetirementDate: Boolean(model.retirementDate),
    priceHistoryEntries: model.priceHistory.length,
    articles: data.posts.filter((p) => p.lang === lang && p.models.includes(model.id)).length,
    comparisons: data.comparisons.filter((c) => c.kind === "models" && c.items.includes(model.id)).length,
  });
}

export function modelThinLangs(data: SiteData, model: Model): Lang[] {
  return LANGS.filter((l) => modelAssessment(data, model, l).thin);
}

/** Languages with at least one post on the topic (the only ones with a topic page). */
export function topicLangs(data: SiteData, slug: string): Lang[] {
  return LANGS.filter((l) => data.posts.some((p) => p.lang === l && p.topics.includes(slug)));
}

/** Each page of a paginated list: `{ ...ref }` for page 1, `{ ...ref, pageNumber: n }` after. */
function paged<R extends PageRef>(ref: R, pages: number): PageRef[] {
  return Array.from({ length: pages }, (_, i) => (i === 0 ? ref : ({ ...ref, pageNumber: i + 1 } as PageRef)));
}

/** Every page reference of `lang` (including continuation pages), in a stable order. */
export function pageRefsIn(data: SiteData, lang: Lang): PageRef[] {
  const posts = postsIn(data, lang);
  const refs: PageRef[] = [
    ...paged({ type: "home" }, pageCount(posts.length, FEED_PAGE_SIZE)),
    ...paged({ type: "blog" }, pageCount(posts.length, ARCHIVE_PAGE_SIZE)),
  ];
  const byKey = new Map(data.posts.map((p) => [`${p.lang}:${p.translationKey}`, p]));
  for (const p of posts) {
    const other = LANGS.filter((l) => l !== lang).map((l) => byKey.get(`${l}:${p.translationKey}`)).find(Boolean);
    refs.push({ type: "post", post: { lang, slug: p.slug }, translation: other ? { lang: other.lang, slug: other.slug } : null });
  }
  for (const c of data.companies) {
    const n = posts.filter((p) => p.companies.includes(c.id)).length;
    refs.push(...paged({ type: "company", slug: c.slug }, pageCount(n, FEED_PAGE_SIZE)));
  }
  refs.push({ type: "models" });
  for (const m of data.models) refs.push({ type: "model", slug: m.slug, thinLangs: modelThinLangs(data, m) });
  refs.push({ type: "compareIndex" });
  for (const c of data.comparisons) refs.push({ type: "compare", slug: c.id });
  refs.push({ type: "pricing" });
  for (const t of data.topics) {
    const n = posts.filter((p) => p.topics.includes(t.slug)).length;
    if (n === 0) continue;
    refs.push(...paged({ type: "topic", slug: t.slug, langs: topicLangs(data, t.slug) }, pageCount(n, FEED_PAGE_SIZE)));
  }
  for (const page of STATIC_PAGES) refs.push({ type: "static", page });
  return refs;
}

export function buildSiteIndex(data: SiteData): SiteIndex {
  const byLang = new Map<Lang, Map<string, IndexedPage>>();
  for (const lang of LANGS) {
    const map = new Map<string, IndexedPage>();
    for (const ref of pageRefsIn(data, lang)) {
      const path = pageUrl(lang, ref);
      if (!path) continue;
      map.set(path, { lang, path, ref, indexable: indexableLangs(ref).includes(lang) });
    }
    byLang.set(lang, map);
  }
  return {
    get: (lang, path) => byLang.get(lang)?.get(path),
    pages: (lang) => [...(byLang.get(lang)?.values() ?? [])],
  };
}
