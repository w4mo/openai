import path from "node:path";
import { getContentRoot, shouldIncludeDrafts, type Lang } from "./config";
import { ContentValidationError, readContent, type Post, type ReadOptions } from "./repository";
import type { Company, Comparison, Model, Topic } from "./schemas";
import { entityLinkOptionsFor } from "./internal-links";
import { hubLinkPost, type Hub } from "./hubs";
import type { EntityLinkOptions } from "./entity-links";
import { byNewest, type SiteData, type SiteIndex } from "./site-index";

export interface TopicWithCount {
  slug: string;
  /** Localized name for the requested language. */
  name: string;
  description?: string;
  count: number;
}

export interface ContentStore {
  /** Newest first (publishedAt desc, then slug). Drafts excluded unless enabled. */
  getAllPosts(lang: Lang): Post[];
  getPost(lang: Lang, slug: string): Post | null;
  /** The other-language version (same translationKey), or null. */
  getTranslation(post: Post): Post | null;
  getPostsByCompany(lang: Lang, companyId: string): Post[];
  getPostsByModel(lang: Lang, modelId: string): Post[];
  getPostsByTopic(lang: Lang, topicSlug: string): Post[];
  /** Topics with at least one visible post in `lang`, by count desc then slug. */
  getTopics(lang: Lang): TopicWithCount[];
  /** Whole topic registry, sorted by slug. */
  getAllTopics(): Topic[];
  getTopic(slug: string): Topic | null;
  /** Sorted by name. */
  getCompanies(): Company[];
  getCompany(slug: string): Company | null;
  getCompanyById(id: string): Company | null;
  /** Sorted by name. */
  getModels(): Model[];
  getModel(slug: string): Model | null;
  getModelById(id: string): Model | null;
  getModelsByCompany(companyId: string): Model[];
  /** Same-language posts sharing companies/models/topics, best match first. Deterministic. */
  getRelatedPosts(post: Post, n?: number): Post[];
  /** Comparison registry, sorted by id (the canonical `a-vs-b` slug). May be empty. */
  getComparisons(): Comparison[];
  /** Looks up a comparison by its canonical slug (`a-vs-b`). */
  getComparison(slug: string): Comparison | null;
  /** Every page the export emits (paths, page refs, indexability). */
  getSiteIndex(): SiteIndex;
  /** Visible content (what `getSiteIndex` was built from). */
  getSiteData(): SiteData<Post>;
  /** Options of the automatic entity linker for a post's body. */
  getEntityLinkOptions(post: Post): EntityLinkOptions;
  /** Same-language neighbours in publication order: `older` was published before, `newer` after. */
  getAdjacentPosts(post: Post): { older: Post | null; newer: Post | null };
  /** The company's hub overview in `lang`, or null (none written, or a draft while drafts are hidden). */
  getHub(lang: Lang, companyId: string): Hub | null;
  /** Options of the automatic entity linker for a hub's body (its company page is `selfPath`). */
  getHubEntityLinkOptions(hub: Hub): EntityLinkOptions;
}

export interface StoreOptions extends ReadOptions {
  includeDrafts?: boolean;
}

function overlap(a: readonly string[], b: readonly string[]): number {
  const set = new Set(b);
  return a.filter((x) => set.has(x)).length;
}

/**
 * Reads, validates and indexes the content tree.
 * Throws `ContentValidationError` if any error-level issue exists, which makes
 * `next build` fail instead of rendering half-broken content.
 */
export function createContentStore(options: StoreOptions = {}): ContentStore {
  const includeDrafts = options.includeDrafts ?? shouldIncludeDrafts();
  const snapshot = readContent({ ...options, includeDrafts });
  if (snapshot.issues.some((i) => i.severity === "error")) {
    throw new ContentValidationError(snapshot.issues);
  }
  const visible = snapshot.posts.filter((p) => includeDrafts || !p.draft);

  const postsByLang = new Map<Lang, Post[]>();
  for (const post of visible) {
    const list = postsByLang.get(post.lang) ?? [];
    list.push(post);
    postsByLang.set(post.lang, list);
  }
  for (const list of postsByLang.values()) list.sort(byNewest);

  const companies = [...snapshot.companies].sort((a, b) => a.name.localeCompare(b.name));
  const models = [...snapshot.models].sort((a, b) => a.name.localeCompare(b.name));
  const topics = [...snapshot.topics].sort((a, b) => a.slug.localeCompare(b.slug));
  const comparisons = [...snapshot.comparisons].sort((a, b) => a.id.localeCompare(b.id));

  const all = (lang: Lang) => postsByLang.get(lang) ?? [];
  const hubs = snapshot.hubs.filter((h) => includeDrafts || !h.draft);
  const siteData: SiteData<Post> = { posts: visible, companies, models, topics, comparisons };
  const linkContext = { ...siteData, siteIndex: snapshot.siteIndex };

  return {
    getAllPosts: (lang) => [...all(lang)],
    getPost: (lang, slug) => all(lang).find((p) => p.slug === slug) ?? null,
    getTranslation: (post) => {
      for (const [lang, list] of postsByLang) {
        if (lang === post.lang) continue;
        const match = list.find((p) => p.translationKey === post.translationKey);
        if (match) return match;
      }
      return null;
    },
    getPostsByCompany: (lang, companyId) => all(lang).filter((p) => p.companies.includes(companyId)),
    getPostsByModel: (lang, modelId) => all(lang).filter((p) => p.models.includes(modelId)),
    getPostsByTopic: (lang, topicSlug) => all(lang).filter((p) => p.topics.includes(topicSlug)),
    getTopics: (lang) => {
      const counts = new Map<string, number>();
      for (const post of all(lang)) {
        for (const slug of post.topics) counts.set(slug, (counts.get(slug) ?? 0) + 1);
      }
      return topics
        .filter((t) => counts.has(t.slug))
        .map((t) => ({
          slug: t.slug,
          name: t.name[lang],
          description: t.description?.[lang],
          count: counts.get(t.slug)!,
        }))
        .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));
    },
    getAllTopics: () => [...topics],
    getTopic: (slug) => topics.find((t) => t.slug === slug) ?? null,
    getCompanies: () => [...companies],
    getCompany: (slug) => companies.find((c) => c.slug === slug) ?? null,
    getCompanyById: (id) => companies.find((c) => c.id === id) ?? null,
    getModels: () => [...models],
    getModel: (slug) => models.find((m) => m.slug === slug) ?? null,
    getModelById: (id) => models.find((m) => m.id === id) ?? null,
    getModelsByCompany: (companyId) => models.filter((m) => m.companyId === companyId),
    getRelatedPosts: (post, n = 3) =>
      all(post.lang)
        .filter((p) => p.translationKey !== post.translationKey)
        .map((p) => ({
          p,
          score:
            3 * overlap(post.companies, p.companies) +
            2 * overlap(post.models, p.models) +
            2 * overlap(post.topics, p.topics),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || byNewest(a.p, b.p))
        .slice(0, Math.max(0, n))
        .map((x) => x.p),
    getComparisons: () => [...comparisons],
    getComparison: (slug) => comparisons.find((c) => c.id === slug) ?? null,
    getSiteIndex: () => snapshot.siteIndex,
    getSiteData: () => siteData,
    getEntityLinkOptions: (post) => entityLinkOptionsFor(post, linkContext),
    getAdjacentPosts: (post) => {
      const list = all(post.lang);
      const i = list.findIndex((p) => p.slug === post.slug);
      if (i < 0) return { older: null, newer: null };
      return { older: list[i + 1] ?? null, newer: list[i - 1] ?? null };
    },
    getHub: (lang, companyId) => hubs.find((h) => h.lang === lang && h.company === companyId) ?? null,
    getHubEntityLinkOptions: (hub) => {
      const company = companies.find((c) => c.id === hub.company);
      if (!company) throw new Error(`getHubEntityLinkOptions: unknown company \`${hub.company}\``);
      return entityLinkOptionsFor(hubLinkPost(hub, company, models), linkContext);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Default store: one per process for the build, short-lived in `next dev`.   */
/* -------------------------------------------------------------------------- */

const DEV_TTL_MS = 2000;
let cached: { key: string; store: ContentStore; at: number } | undefined;

export function getContentStore(): ContentStore {
  const key = `${path.resolve(getContentRoot())}|${shouldIncludeDrafts()}`;
  const isDev = process.env.NODE_ENV === "development";
  if (cached && cached.key === key && (!isDev || Date.now() - cached.at < DEV_TTL_MS)) {
    return cached.store;
  }
  const store = createContentStore();
  cached = { key, store, at: Date.now() };
  return store;
}

/** Test helper: forget the cached default store. */
export function resetContentStoreCache(): void {
  cached = undefined;
}
