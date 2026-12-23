import "server-only";
import {
  getAllPosts,
  getCompany,
  getCompanyById,
  getComparison,
  getModel,
  getModelById,
  getPost,
  getTopic,
  getTranslation,
  type Company,
  type Model,
} from "@/lib/content";
import { getDictionary, type Lang } from "@/lib/i18n";
import { ogImageFor } from "@/lib/og";
import { companyPageDate } from "@/lib/page-dates";
import { companyUrl, modelUrl, pageNumberOf, pageUrl, postUrl, type PageRef } from "@/lib/routes";
import { isIndexable } from "./metadata";
import {
  buildPageGraph,
  translationRelation,
  type CompanyInput,
  type CrumbInput,
  type EntityInput,
  type JsonLdGraph,
  type ListEntryInput,
  type ModelInput,
  type PageGraphInput,
} from "@/lib/structured-data/schema";
import { STATIC_CONTENT } from "../static/content";
import { resolveComparison } from "./comparisons";
import { listHeading } from "./pagination";

/** What a view passes through `PageShell`: the data it renders, so markup and page cannot disagree. */
export type StructuredDataExtras = {
  /** The exact items given to `<Breadcrumbs>`. */
  crumbs?: readonly CrumbInput[];
  /**
   * The page's main list, as rendered (home, archive, topic, company, index
   * and pricing pages). On a paginated post list: exactly the posts of this page.
   */
  listItems?: readonly ListEntryInput[];
};

/**
 * A covered company is only ever name + official site. Deliberately no
 * `foundingDate`/`description`, even on its own page: with them, Google's
 * Rich Results Test reports the covered company (e.g. OpenAI) as the page's
 * "Organization" item, i.e. as if this site were that company's own
 * (tested 2026-12-22). Without them it is a plain `about` entity.
 */
const companyInput = (lang: Lang, c: Company): CompanyInput => ({
  href: companyUrl(lang, c.slug),
  name: c.name,
  website: c.website,
});

const modelInput = (lang: Lang, m: Model, full = false): ModelInput => {
  const company = getCompanyById(m.companyId);
  return {
    href: modelUrl(lang, m.slug),
    name: m.name,
    ...(company ? { company: companyInput(lang, company) } : {}),
    ...(full && m.releaseDate ? { releaseDate: m.releaseDate } : {}),
    ...(full ? { description: m.summary[lang] } : {}),
  };
};

const companyEntity = (lang: Lang, c: Company): EntityInput => ({ kind: "company", ...companyInput(lang, c) });
const modelEntity = (lang: Lang, m: Model, full = false): EntityInput => ({ kind: "model", ...modelInput(lang, m, full) });

/**
 * The page's JSON-LD graph, or null when it gets none. Rule: only indexable
 * pages carry structured data; noindex pages (404 documents, thin model
 * pages) carry none.
 */
export function pageGraph(lang: Lang, page: PageRef, extras: StructuredDataExtras = {}): JsonLdGraph | null {
  if (!isIndexable(lang, { page })) return null;
  const path = pageUrl(lang, page);
  if (!path) return null;
  const input = pageInput(lang, page, path);
  if (!input) return null;
  return buildPageGraph({
    ...input,
    ...(extras.crumbs ? { crumbs: [...extras.crumbs] } : {}),
    ...(extras.listItems ? { list: [...extras.listItems] } : {}),
  });
}

type Base = Omit<PageGraphInput, "crumbs" | "list">;

function pageInput(lang: Lang, page: PageRef, path: string): Base | null {
  const t = getDictionary(lang);
  const base = { lang, path };
  // Continuation pages (`.../page/{n}/`) show only their slice of the list:
  // no intro text, and their h1 names the page number (listHeading).
  const first = pageNumberOf(page) === 1;
  switch (page.type) {
    case "home":
      return { ...base, type: "CollectionPage", name: listHeading(lang, page) };
    case "blog": {
      const count = getAllPosts(lang).length;
      return {
        ...base,
        type: "CollectionPage",
        name: listHeading(lang, page),
        ...(first && count > 0 ? { description: t.blog.intro(count) } : {}),
      };
    }
    case "post": {
      const version = [page.post, page.translation].find((p) => p?.lang === lang);
      const post = version ? getPost(lang, version.slug) : null;
      if (!post) return null;
      const other = getTranslation(post);
      const about: EntityInput[] = [
        ...post.companies.flatMap((id) => {
          const c = getCompanyById(id);
          return c ? [companyEntity(lang, c)] : [];
        }),
        ...post.models.flatMap((id) => {
          const m = getModelById(id);
          return m ? [modelEntity(lang, m)] : [];
        }),
      ];
      const img = ogImageFor(lang, page);
      return {
        ...base,
        type: "WebPage",
        name: post.title,
        description: post.description,
        article: {
          headline: post.title,
          description: post.description,
          image: { url: img.url, width: img.width, height: img.height },
          datePublished: post.publishedAt,
          dateModified: post.updatedAt,
          wordCount: post.wordCount,
          topics: post.topics.flatMap((s) => getTopic(s)?.name[lang] ?? []),
          about,
          sources: post.sources.map((s) => ({ title: s.title, url: s.url, ...(s.publisher ? { publisher: s.publisher } : {}) })),
          ...(other ? { translation: { href: postUrl(other), relation: translationRelation(post, other) } } : {}),
        },
      };
    }
    case "company": {
      const c = getCompany(page.slug);
      if (!c) return null;
      // Pages 2+ of a hub only continue its article list: a collection about the company.
      if (!first) return { ...base, type: "CollectionPage", name: listHeading(lang, page), about: [companyEntity(lang, c)] };
      // The covered company stays name/url/sameAs only (companyInput); the page's own
      // dateModified is the sitemap lastmod (lib/page-dates.ts), hub overview included.
      const modified = companyPageDate(lang, c);
      return {
        ...base,
        type: "ItemPage",
        name: c.name,
        description: c.tagline[lang],
        about: [companyEntity(lang, c)],
        mainEntity: "about",
        ...(modified ? { dateModified: modified } : {}),
      };
    }
    case "models":
      return { ...base, type: "CollectionPage", name: t.modelsIndex.title };
    case "model": {
      const m = getModel(page.slug);
      if (!m) return null;
      return { ...base, type: "ItemPage", name: m.name, description: m.summary[lang], about: [modelEntity(lang, m, true)], mainEntity: "about" };
    }
    case "compareIndex":
      return { ...base, type: "CollectionPage", name: t.pages.compareIndex.title, description: t.compare.indexIntro };
    case "compare": {
      const cmp = getComparison(page.slug);
      if (!cmp) return null;
      const c = resolveComparison(lang, cmp);
      const about = cmp.items.flatMap((id): EntityInput[] => {
        if (cmp.kind === "companies") {
          const co = getCompanyById(id);
          return co ? [companyEntity(lang, co)] : [];
        }
        const m = getModelById(id);
        return m ? [modelEntity(lang, m)] : [];
      });
      return { ...base, type: "WebPage", name: c.title, description: c.intro, about };
    }
    case "pricing":
      return { ...base, type: "CollectionPage", name: t.pages.pricing.title, description: t.pricing.intro };
    case "topic": {
      const topic = getTopic(page.slug);
      if (!topic) return null;
      return {
        ...base,
        type: "CollectionPage",
        name: listHeading(lang, page),
        ...(topic.description && first ? { description: topic.description[lang] } : {}),
      };
    }
    case "static": {
      const content = STATIC_CONTENT[lang][page.page];
      return {
        ...base,
        type: page.page === "about" ? "AboutPage" : "WebPage",
        name: content.title,
        description: content.lede,
        ...(page.page === "about" ? { mainEntity: "publisher" as const } : {}),
      };
    }
    case "notFound":
      return null;
  }
}
