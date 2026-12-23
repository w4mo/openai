/**
 * Schema.org JSON-LD builders. Pure: plain inputs in, one `@graph` out; no
 * content store, no React (the server-only adapter is ./page-graph.ts).
 *
 * Identity (`@id` = absolute URL + fragment), stable across builds and the
 * same wherever a node appears, so pages link into one entity graph:
 *
 *   {origin}/#organization          the publisher, Model Ledger (every page)
 *   {origin}/#website               the site (English root tree)
 *   {origin}/tr/#website            the Turkish tree, `isPartOf` the site
 *   {page}#webpage                  the page itself
 *   {page}#breadcrumb               its BreadcrumbList
 *   {page}#article                  an article (posts only)
 *   {page}#list                     the ItemList a list page shows
 *   {company page}#company          a company the site covers (never the publisher)
 *   {model page}#model              a model the site covers
 *
 * Entity ids use the entity's page in the page's own language, so each
 * language tree is self-contained; the same company is recognisable across
 * languages by its identical `sameAs` (official website).
 *
 * Rules (checked over the whole export by scripts/check-structured-data.mjs):
 * only what the page visibly shows is marked up; no FAQ, ratings, reviews,
 * offers or Product markup; noindex pages get no structured data at all.
 */
import { emitDateTime } from "@/lib/site-dates";
import type { Lang } from "@/lib/content/langs";
import { absoluteUrl, homeUrl, staticPageUrl } from "@/lib/routes";

export const SCHEMA_CONTEXT = "https://schema.org";
export const PUBLISHER_NAME = "Model Ledger";
/** Publisher logo (scripts/generate-logo.ts writes it to public/). */
export const LOGO_PATH = "/logo.png";
export const LOGO_SIZE = 600;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

export type JsonLdRef = { "@id": string };
export type JsonLdNode = { "@type": string; "@id": string } & { [key: string]: unknown };
export type JsonLdGraph = { "@context": typeof SCHEMA_CONTEXT; "@graph": JsonLdNode[] };

/** A visible breadcrumb (same shape as `components/Breadcrumbs`'s `Crumb`); `href` is root-relative. */
export type CrumbInput = { label: string; href?: string };
/** A visible link in a list page's main list; `href` is root-relative. */
export type ListEntryInput = { name: string; href: string };

export type CompanyInput = {
  /** Root-relative URL of the company's page on this site (in the page's language). */
  href: string;
  name: string;
  /** Official website (https). */
  website: string;
};

export type ModelInput = {
  /** Root-relative URL of the model's page on this site (in the page's language). */
  href: string;
  name: string;
  company?: CompanyInput;
  /** Only on the model's own page, where these are shown. */
  releaseDate?: string;
  description?: string;
};

export type EntityInput = ({ kind: "company" } & CompanyInput) | ({ kind: "model" } & ModelInput);

export type ImageInput = { url: string; width: number; height: number };

export type SourceInput = { title: string; url: string; publisher?: string };

export type ArticleInput = {
  headline: string;
  description: string;
  /** Absolute URL of the share image (out/og/...). */
  image: ImageInput;
  datePublished: string;
  dateModified: string;
  wordCount: number;
  /** Visible topic names; the first is the section shown in the breadcrumb. */
  topics: string[];
  /** Companies and models the article covers (frontmatter). */
  about: EntityInput[];
  sources: SourceInput[];
  /** The other-language version, when published. */
  translation?: { href: string; relation: "workTranslation" | "translationOfWork" };
};

export const WEB_PAGE_TYPES = ["WebPage", "CollectionPage", "ItemPage", "AboutPage"] as const;
export type WebPageType = (typeof WEB_PAGE_TYPES)[number];

export type PageGraphInput = {
  lang: Lang;
  /** Root-relative URL of the page (its canonical). */
  path: string;
  type: WebPageType;
  /** The page's visible h1 (or, for the home page, its sr-only h1). */
  name: string;
  /** A visible standfirst/intro, when the page has one. */
  description?: string;
  crumbs?: CrumbInput[];
  /** The page's main list of links (home, topic and index pages). */
  list?: ListEntryInput[];
  /** What the page is about; the first is also `mainEntity` when `mainEntity` is set. */
  about?: EntityInput[];
  mainEntity?: "about" | "publisher";
  article?: ArticleInput;
  /**
   * Last change of the page itself (company pages: newest article, price or
   * hub overview date; the same value as its sitemap `lastmod`).
   */
  dateModified?: string;
};

/* -------------------------------------------------------------------------- */
/* Ids                                                                         */
/* -------------------------------------------------------------------------- */

const ref = (id: string): JsonLdRef => ({ "@id": id });

export const ids = {
  publisher: () => absoluteUrl("/") + "#organization",
  logo: () => absoluteUrl("/") + "#logo",
  website: (lang: Lang) => absoluteUrl(homeUrl(lang)) + "#website",
  webPage: (path: string) => absoluteUrl(path) + "#webpage",
  breadcrumb: (path: string) => absoluteUrl(path) + "#breadcrumb",
  article: (path: string) => absoluteUrl(path) + "#article",
  list: (path: string) => absoluteUrl(path) + "#list",
  company: (href: string) => absoluteUrl(href) + "#company",
  model: (href: string) => absoluteUrl(href) + "#model",
};

/* -------------------------------------------------------------------------- */
/* Nodes                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The publisher. Identical on every page and in both languages. No `sameAs`:
 * the publication has no profiles elsewhere.
 */
export function publisherNode(): JsonLdNode {
  return {
    "@type": "Organization",
    "@id": ids.publisher(),
    name: PUBLISHER_NAME,
    url: absoluteUrl("/"),
    logo: {
      "@type": "ImageObject",
      "@id": ids.logo(),
      url: absoluteUrl(LOGO_PATH),
      contentUrl: absoluteUrl(LOGO_PATH),
      width: LOGO_SIZE,
      height: LOGO_SIZE,
      caption: PUBLISHER_NAME,
    },
  };
}

/**
 * The site. English is the root tree; the Turkish tree under /tr/ is its own
 * `WebSite` (inLanguage "tr") that is part of the root one, with the same
 * publisher. Google reads site names only from the root home page.
 */
export function websiteNodes(lang: Lang): JsonLdNode[] {
  const root: JsonLdNode = {
    "@type": "WebSite",
    "@id": ids.website("en"),
    name: PUBLISHER_NAME,
    url: absoluteUrl(homeUrl("en")),
    inLanguage: "en",
    publisher: ref(ids.publisher()),
  };
  if (lang === "en") return [root];
  return [
    {
      "@type": "WebSite",
      "@id": ids.website(lang),
      name: PUBLISHER_NAME,
      url: absoluteUrl(homeUrl(lang)),
      inLanguage: lang,
      publisher: ref(ids.publisher()),
      isPartOf: ref(root["@id"]),
    },
    root,
  ];
}

/** Breadcrumb trail: exactly the visible crumbs; `item` only where the crumb is a link. */
export function breadcrumbNode(path: string, crumbs: readonly CrumbInput[]): JsonLdNode {
  return {
    "@type": "BreadcrumbList",
    "@id": ids.breadcrumb(path),
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.label,
      ...(c.href ? { item: absoluteUrl(c.href) } : {}),
    })),
  };
}

/**
 * A company the site covers. Never the publisher: own id, its own official
 * site. Only name, url and sameAs: with `foundingDate`/`description` added,
 * Google's Rich Results Test reports the covered company as the page's own
 * "Organization" item (tested 2026-12-22), which on this domain would imply
 * the site is that company's.
 */
export function companyNode(c: CompanyInput): JsonLdNode {
  return {
    "@type": "Organization",
    "@id": ids.company(c.href),
    name: c.name,
    url: c.website,
    sameAs: [c.website],
  };
}

/**
 * A model the site covers. Typed `CreativeWork` (schema.org: "including ...
 * software programs"), not `SoftwareApplication` or `Product`: Google's
 * Software App and Product features require offers plus ratings/reviews,
 * which this site neither has nor should invent for token-priced API models.
 */
export function modelNode(m: ModelInput): JsonLdNode {
  return {
    "@type": "CreativeWork",
    "@id": ids.model(m.href),
    name: m.name,
    url: absoluteUrl(m.href),
    ...(m.company ? { creator: ref(ids.company(m.company.href)) } : {}),
    ...(m.releaseDate ? { datePublished: m.releaseDate } : {}),
    ...(m.description ? { description: m.description } : {}),
  };
}

function entityNodes(e: EntityInput): JsonLdNode[] {
  if (e.kind === "company") return [companyNode(e)];
  return [modelNode(e), ...(e.company ? [companyNode(e.company)] : [])];
}

const entityId = (e: EntityInput) => (e.kind === "company" ? ids.company(e.href) : ids.model(e.href));

export function itemListNode(path: string, entries: readonly ListEntryInput[]): JsonLdNode {
  return {
    "@type": "ItemList",
    "@id": ids.list(path),
    numberOfItems: entries.length,
    itemListElement: entries.map((e, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: absoluteUrl(e.href),
      name: e.name,
    })),
  };
}

/**
 * The article. `author` is the publishing organisation: the text is written
 * by AI (disclosed on every page and on /about/), so no human byline is
 * invented and the AI is not presented as a person. Google's Article docs
 * accept an Organization author and suggest linking its home page.
 */
export function articleNode(lang: Lang, path: string, a: ArticleInput): JsonLdNode {
  return {
    "@type": "Article",
    "@id": ids.article(path),
    url: absoluteUrl(path),
    headline: a.headline,
    description: a.description,
    image: [{ "@type": "ImageObject", url: a.image.url, contentUrl: a.image.url, width: a.image.width, height: a.image.height }],
    datePublished: toDateTime(a.datePublished),
    dateModified: toDateTime(a.dateModified),
    inLanguage: lang,
    mainEntityOfPage: ref(ids.webPage(path)),
    isPartOf: ref(ids.website(lang)),
    author: [ref(ids.publisher())],
    publisher: ref(ids.publisher()),
    // The methodology page says how the text is produced (by AI) and sourced.
    publishingPrinciples: absoluteUrl(staticPageUrl(lang, "methodology")),
    ...(a.topics[0] ? { articleSection: a.topics[0] } : {}),
    ...(a.topics.length ? { keywords: a.topics } : {}),
    ...(a.about.length ? { about: a.about.map((e) => ref(entityId(e))) } : {}),
    ...(a.sources.length
      ? {
          citation: a.sources.map((s) => ({
            "@type": "CreativeWork",
            name: s.title,
            url: s.url,
            ...(s.publisher ? { publisher: { "@type": "Organization", name: s.publisher } } : {}),
          })),
        }
      : {}),
    wordCount: a.wordCount,
    ...(a.translation ? { [a.translation.relation]: ref(ids.article(a.translation.href)) } : {}),
  };
}

/**
 * Google's Article docs want datetimes with a timezone; the Rich Results Test
 * flags a bare `YYYY-MM-DD`. Frontmatter allows bare dates, so those become
 * midnight UTC (the same calendar date the page shows); full datetimes pass
 * through unchanged.
 */
/**
 * A content date as a JSON-LD date-time: a bare date is the start of that day in
 * Europe/Istanbul with its offset (lib/site-dates.ts), never after `now`.
 */
export function toDateTime(value: string, now: number = Date.now()): string {
  return emitDateTime(value, now);
}

/* -------------------------------------------------------------------------- */
/* Graph                                                                    */
/* -------------------------------------------------------------------------- */

/** Adds `node`, merging properties into an earlier node with the same `@id` (first value wins). */
function add(nodes: Map<string, JsonLdNode>, node: JsonLdNode) {
  const prev = nodes.get(node["@id"]);
  nodes.set(node["@id"], prev ? { ...node, ...prev } : node);
}

/** The single `@graph` of a page. */
export function buildPageGraph(input: PageGraphInput): JsonLdGraph {
  const { lang, path } = input;
  const nodes = new Map<string, JsonLdNode>();
  const crumbs = input.crumbs?.length ? input.crumbs : null;
  const list = input.list?.length ? input.list : null;
  const about = input.about ?? [];

  const mainEntity =
    input.mainEntity === "publisher"
      ? ref(ids.publisher())
      : input.mainEntity === "about" && about[0]
        ? ref(entityId(about[0]))
        : list
          ? ref(ids.list(path))
          : null;

  add(nodes, {
    "@type": input.type,
    "@id": ids.webPage(path),
    url: absoluteUrl(path),
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    ...(input.dateModified ? { dateModified: toDateTime(input.dateModified) } : {}),
    inLanguage: lang,
    isPartOf: ref(ids.website(lang)),
    publisher: ref(ids.publisher()),
    ...(crumbs ? { breadcrumb: ref(ids.breadcrumb(path)) } : {}),
    ...(input.mainEntity === "publisher" ? { about: ref(ids.publisher()) } : {}),
    ...(about.length && !input.article ? { about: about.map((e) => ref(entityId(e))) } : {}),
    ...(mainEntity ? { mainEntity } : {}),
  });
  if (input.article) add(nodes, articleNode(lang, path, input.article));
  for (const e of [...about, ...(input.article?.about ?? [])]) for (const n of entityNodes(e)) add(nodes, n);
  if (list) add(nodes, itemListNode(path, list));
  if (crumbs) add(nodes, breadcrumbNode(path, crumbs));
  for (const n of websiteNodes(lang)) add(nodes, n);
  add(nodes, publisherNode());

  return { "@context": SCHEMA_CONTEXT, "@graph": [...nodes.values()] };
}

/**
 * Which language version of a translated pair is the original: the one
 * published first; on the same date, English. Both versions compute the same
 * answer, so `workTranslation`/`translationOfWork` are reciprocal.
 */
export function translationRelation(
  self: { lang: Lang; publishedAt: string },
  other: { lang: Lang; publishedAt: string },
): "workTranslation" | "translationOfWork" {
  const a = Date.parse(self.publishedAt);
  const b = Date.parse(other.publishedAt);
  const selfFirst = a < b || (a === b && self.lang === "en");
  return selfFirst ? "workTranslation" : "translationOfWork";
}
