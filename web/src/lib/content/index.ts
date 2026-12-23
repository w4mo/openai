/**
 * Content layer public API (server-only).
 *
 * Content lives in the repo-root `content/` folder (override with CONTENT_DIR):
 *   posts/{en,tr}/{slug}.mdx          YAML frontmatter + MDX body
 *   entities/companies/{id}.json
 *   entities/models/{id}.json
 *   entities/topics/{slug}.json
 *   entities/comparisons/{a}-vs-{b}.json   explicit registry of compare pages
 *   hubs/{en,tr}/{companyId}.mdx      optional company overview (frontmatter + MDX body)
 *
 * Every loader validates the whole tree on first use and throws
 * `ContentValidationError` on any error, so `next build` fails on bad content.
 */
import "server-only";
import type { Lang } from "./config";
import type { Hub } from "./hubs";
import type { Post } from "./repository";
import { getContentStore } from "./store";

export { LANGS, getContentRoot, type Lang } from "./config";
export {
  validateContent,
  formatIssue,
  ContentValidationError,
  type ContentIssue,
  type IssueSeverity,
  type Post,
} from "./repository";
export { comparisonSlug } from "./compare-slug";
export { HUB_RESERVED_IDS, type Hub, type HubSection } from "./hubs";
export { createContentStore, type ContentStore, type TopicWithCount } from "./store";
export { PostBody, type PostBodyProps } from "./post-body";
export { listInternalLinks, checkPostLinks, resolveHref, type InternalLink, type LinkProblem } from "./internal-links";
export { modelAssessment, type SiteIndex, type IndexedPage, type SiteData } from "./site-index";
export { ALLOWED_MDX_COMPONENTS, ALLOWED_MDX_INTRINSIC_ELEMENTS, type AllowedMdxComponent } from "./mdx-safety";
export {
  POST_TYPES,
  MODEL_STATUSES,
  COMPARISON_KINDS,
  MODALITIES,
  type PostFrontmatter,
  type PostType,
  type PostSource,
  type Company,
  type Model,
  type ModelStatus,
  type Modality,
  type ModelPricing,
  type PriceHistoryEntry,
  type Topic,
  type Comparison,
  type ComparisonKind,
  type Localized,
  type HubFrontmatter,
} from "./schemas";

export const getAllPosts = (lang: Lang) => getContentStore().getAllPosts(lang);
export const getPost = (lang: Lang, slug: string) => getContentStore().getPost(lang, slug);
export const getTranslation = (post: Post) => getContentStore().getTranslation(post);
export const getPostsByCompany = (lang: Lang, companyId: string) =>
  getContentStore().getPostsByCompany(lang, companyId);
export const getPostsByModel = (lang: Lang, modelId: string) => getContentStore().getPostsByModel(lang, modelId);
export const getPostsByTopic = (lang: Lang, topicSlug: string) =>
  getContentStore().getPostsByTopic(lang, topicSlug);
export const getTopics = (lang: Lang) => getContentStore().getTopics(lang);
export const getAllTopics = () => getContentStore().getAllTopics();
export const getTopic = (slug: string) => getContentStore().getTopic(slug);
export const getCompanies = () => getContentStore().getCompanies();
export const getCompany = (slug: string) => getContentStore().getCompany(slug);
export const getCompanyById = (id: string) => getContentStore().getCompanyById(id);
export const getModels = () => getContentStore().getModels();
export const getModel = (slug: string) => getContentStore().getModel(slug);
export const getModelById = (id: string) => getContentStore().getModelById(id);
export const getModelsByCompany = (companyId: string) => getContentStore().getModelsByCompany(companyId);
export const getRelatedPosts = (post: Post, n = 3) => getContentStore().getRelatedPosts(post, n);
export const getAdjacentPosts = (post: Post) => getContentStore().getAdjacentPosts(post);
export const getSiteIndex = () => getContentStore().getSiteIndex();
export const getSiteData = () => getContentStore().getSiteData();
export const getEntityLinkOptions = (post: Post) => getContentStore().getEntityLinkOptions(post);
export const getComparisons = () => getContentStore().getComparisons();
export const getComparison = (slug: string) => getContentStore().getComparison(slug);
export const getHub = (lang: Lang, companyId: string) => getContentStore().getHub(lang, companyId);
export const getHubEntityLinkOptions = (hub: Hub) => getContentStore().getHubEntityLinkOptions(hub);
