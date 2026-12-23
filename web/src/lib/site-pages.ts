import "server-only";
/**
 * One enumeration of every page the static export emits, in both languages.
 * Sitemap, feeds and llms.txt derive from this, so they cannot drift from the
 * routes: the list is built from the same loaders and the same
 * `get*StaticParams` helpers the route files call (placeholder params, which
 * `postbuild` prunes, are dropped).
 *
 * Indexability and language alternates are NOT decided here: each entry
 * carries the very `PageRef` its view hands to `buildMetadata`, and both are
 * read through the same functions the HTML metadata uses (`isIndexable`,
 * `hreflangs` in views/shared/metadata.ts, which rest on `indexableLangs`).
 * So a page's sitemap entry and its HTML robots/hreflang tags cannot disagree
 * (scripts/check-seo.mjs compares them across the whole export).
 */
import {
  LANGS,
  getAllPosts,
  getComparisons,
  getCompanies,
  getModels,
  getPostsByCompany,
  getPostsByModel,
  getPostsByTopic,
  type Comparison,
  type Lang,
  type Model,
  type Post,
} from "@/lib/content";
import { companyPageDate, newestDate, pricingDates } from "@/lib/page-dates";
import { ARCHIVE_PAGE_SIZE, FEED_PAGE_SIZE, pageCount, pageSlice } from "@/lib/pagination";
import { absoluteUrl, pageUrl, postUrl, STATIC_PAGES, type PageRef } from "@/lib/routes";
import { getCompanyStaticParams } from "@/views/CompanyView";
import { getCompareStaticParams } from "@/views/CompareView";
import { getModelPageRef, getModelStaticParams } from "@/views/ModelView";
import { getPostPageRef, getPostStaticParams } from "@/views/PostView";
import { hreflangs, isIndexable } from "@/views/shared/metadata";
import { PLACEHOLDER_PARAM } from "@/views/shared/params";
import { getTopicPageRef, getTopicStaticParams } from "@/views/TopicView";

export type SitePage = {
  /** The page identity its view passes to `buildMetadata`. */
  ref: PageRef;
  lang: Lang;
  /** Root-relative path with trailing slash. */
  path: string;
  /** Absolute URL. */
  url: string;
  /** ISO date (YYYY-MM-DD) from real data; absent when the page has no honest date. */
  lastmod?: string;
  /**
   * `isIndexable(lang, { page: ref })`: false for pages that are exported but
   * carry `noindex` and stay out of the sitemap (thin model pages).
   */
  indexable: boolean;
};

export { newestDate };

const real = (values: Record<string, string>[], key: string) =>
  values.map((v) => v[key]).filter((v) => v !== PLACEHOLDER_PARAM);


/** Posts that bear on a comparison: the two models' posts, or the two companies' posts. */
function comparisonPosts(lang: Lang, c: Comparison) {
  return c.items.flatMap((id) => (c.kind === "models" ? getPostsByModel(lang, id) : getPostsByCompany(lang, id)));
}

function comparisonModels(c: Comparison): Model[] {
  const all = getModels();
  return c.kind === "models" ? all.filter((m) => c.items.includes(m.id)) : all.filter((m) => c.items.includes(m.companyId));
}

export function listSitePages(): SitePage[] {
  const out: SitePage[] = [];
  const add = (lang: Lang, ref: PageRef, lastmod: string | undefined) => {
    const path = pageUrl(lang, ref);
    if (!path) return;
    out.push({ ref, lang, path, url: absoluteUrl(path), lastmod, indexable: isIndexable(lang, { page: ref }) });
  };
  /**
   * Continuation pages (`.../page/{n}/`, n >= 2) of a paginated post list,
   * exactly the ones the `/page/[n]` routes generate (same `pageCount`). Each
   * is dated by the newest post it lists.
   */
  const addContinuations = (lang: Lang, ref: PageRef, posts: readonly Post[], size: number) => {
    for (let n = 2; n <= pageCount(posts.length, size); n++) {
      add(lang, { ...ref, pageNumber: n } as PageRef, newestDate(pageSlice(posts, n, size).map((p) => p.updatedAt)));
    }
  };

  const models = getModels();
  const companies = getCompanies();
  const comparisons = getComparisons();
  const allPricing = newestDate(pricingDates(models));

  for (const lang of LANGS) {
    const posts = getAllPosts(lang);

    add(lang, { type: "home" }, newestDate([...posts.map((p) => p.updatedAt), allPricing]));
    addContinuations(lang, { type: "home" }, posts, FEED_PAGE_SIZE);
    add(lang, { type: "blog" }, newestDate(pageSlice(posts, 1, ARCHIVE_PAGE_SIZE).map((p) => p.updatedAt)));
    addContinuations(lang, { type: "blog" }, posts, ARCHIVE_PAGE_SIZE);

    for (const slug of real(getPostStaticParams(lang), "slug")) {
      const post = posts.find((p) => p.slug === slug);
      if (!post) continue;
      add(lang, getPostPageRef(post), post.updatedAt);
    }

    for (const slug of real(getCompanyStaticParams(), "company")) {
      const company = companies.find((c) => c.slug === slug);
      if (!company) continue;
      const companyPosts = getPostsByCompany(lang, company.id);
      // Same function as the page's JSON-LD dateModified (posts, pricing, hub overview).
      add(lang, { type: "company", slug }, companyPageDate(lang, company));
      addContinuations(lang, { type: "company", slug }, companyPosts, FEED_PAGE_SIZE);
    }

    add(lang, { type: "models" }, newestDate([allPricing, ...models.map((m) => m.releaseDate)]));

    for (const slug of real(getModelStaticParams(), "slug")) {
      const model = models.find((m) => m.slug === slug);
      if (!model) continue;
      add(
        lang,
        getModelPageRef(slug),
        newestDate([
          model.pricing?.asOf,
          ...model.priceHistory.map((h) => h.date),
          ...getPostsByModel(lang, model.id).map((p) => p.updatedAt),
        ]),
      );
    }

    const compareDates = comparisons.map((c) =>
      newestDate([...comparisonPosts(lang, c).map((p) => p.updatedAt), ...pricingDates(comparisonModels(c))]),
    );
    add(lang, { type: "compareIndex" }, newestDate(compareDates));
    for (const slug of real(getCompareStaticParams(), "pair")) {
      const i = comparisons.findIndex((c) => c.id === slug);
      if (i >= 0) add(lang, { type: "compare", slug }, compareDates[i]);
    }

    add(lang, { type: "pricing" }, allPricing);

    for (const slug of real(getTopicStaticParams(lang), "slug")) {
      const topicPosts = getPostsByTopic(lang, slug);
      add(lang, getTopicPageRef(slug), newestDate(topicPosts.map((p) => p.updatedAt)));
      addContinuations(lang, getTopicPageRef(slug), topicPosts, FEED_PAGE_SIZE);
    }

    for (const page of STATIC_PAGES) add(lang, { type: "static", page }, undefined);
  }
  return out;
}

/** Pages that belong in the sitemap. */
export const indexablePages = (pages: readonly SitePage[]) => pages.filter((p) => p.indexable);

/** Root-relative paths of the indexable pages (for links in feeds and llms.txt). */
export const indexablePaths = (pages: readonly SitePage[]) => new Set(indexablePages(pages).map((p) => p.path));

/** Posts of `lang` whose page is indexable (the RSS feed lists these only). */
export function indexablePosts(lang: Lang, pages: readonly SitePage[]): Post[] {
  const present = indexablePaths(pages);
  return getAllPosts(lang).filter((p) => present.has(postUrl(p)));
}

/**
 * hreflang alternates of a page, exactly the set its HTML carries: the
 * `hreflangs` rule of the metadata builder applied to the same `PageRef`
 * (itself and every indexable equivalent, x-default -> the English version
 * when there is one; nothing for a noindex page). Order: en, tr, x-default.
 */
export function alternatesOf(page: SitePage): { hreflang: string; url: string }[] {
  const set = hreflangs(page.lang, { page: page.ref }) ?? {};
  const order = ["en", "tr", "x-default"];
  return Object.entries(set)
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([hreflang, url]) => ({ hreflang, url }));
}
