/**
 * Internal links of a post: the ones the author wrote and the ones the entity
 * linker adds. Pure (no server-only imports), so the content check, the build
 * and other tooling (the content gate's "minimum internal links" rule) share
 * one implementation.
 *
 *   const snapshot = readContent();
 *   listInternalLinks(post, snapshot)   // [{ path: "/openai/", auto: true, ... }, ...]
 *   checkPostLinks(post, snapshot)      // problems (broken/noindex/malformed), with file lines
 *
 * Authors write internal links root-relative with a trailing slash
 * (`[pricing](/pricing/)`, `/tr/openai/`), to an indexable page that exists
 * in the post's own language.
 */
import { createProcessor } from "@mdx-js/mdx";
import remarkGfm from "remark-gfm";
import { companyUrl, DEFAULT_SITE_URL, modelUrl, postUrl } from "@/lib/routes";
import { rehypeEntityLinks, type EntityLinkOptions, type LinkableEntity } from "./entity-links";
import { parseMdxTree } from "./mdx-parse";
import type { Lang } from "./langs";
import { buildSiteIndex, type IndexedPage, type IndexPost, type SiteData, type SiteIndex } from "./site-index";

/** What the link helpers need from a post (a full `Post` satisfies it). */
export interface LinkPost extends IndexPost {
  body: string;
  /** Lines before the body in the file (frontmatter), to report file line numbers. */
  bodyLineOffset?: number;
  draft?: boolean;
  /** The page the body renders on, when it is not the post's own URL (a company hub overview). */
  selfPath?: string;
}

/** Content plus its page index (a `ContentSnapshot` satisfies it). */
export interface LinkContext extends SiteData {
  /** Page index of the export; built from `posts` (minus drafts) when absent. */
  siteIndex?: SiteIndex;
}

const indexCache = new WeakMap<object, SiteIndex>();

/** The index of a context: its own `siteIndex`, or one built from its non-draft posts. */
export function siteIndexOf(ctx: LinkContext): SiteIndex {
  if (ctx.siteIndex) return ctx.siteIndex;
  let index = indexCache.get(ctx);
  if (!index) {
    index = buildSiteIndex({ ...ctx, posts: ctx.posts.filter((p) => !(p as { draft?: boolean }).draft) });
    indexCache.set(ctx, index);
  }
  return index;
}

/** The page a body renders on: its own `selfPath`, else the post URL. */
export const selfPathOf = (post: Pick<LinkPost, "lang" | "slug" | "selfPath">) => post.selfPath ?? postUrl(post);

/** Entities the linker may link in `post`: companies and models with an indexable page in its language. */
export function entityLinkOptionsFor(post: Pick<LinkPost, "lang" | "slug" | "companies" | "models" | "selfPath">, ctx: LinkContext): EntityLinkOptions {
  const index = siteIndexOf(ctx);
  const lang = post.lang;
  const entities: LinkableEntity[] = [];
  const add = (key: string, name: string, aliases: readonly string[], href: string) => {
    if (index.get(lang, href)?.indexable) entities.push({ key, name, aliases, href });
  };
  for (const c of ctx.companies) add(`company:${c.id}`, c.name, c.aliases ?? [], companyUrl(lang, c.slug));
  for (const m of ctx.models) add(`model:${m.id}`, m.name, m.aliases ?? [], modelUrl(lang, m.slug));
  return {
    entities,
    frontmatter: new Set([...post.companies.map((id) => `company:${id}`), ...post.models.map((id) => `model:${id}`)]),
    selfPath: selfPathOf(post),
  };
}

/* -------------------------------------------------------------------------- */
/* Resolving one href                                                          */
/* -------------------------------------------------------------------------- */

export type HrefResolution =
  | { kind: "external" }
  | { kind: "fragment" }
  | { kind: "internal"; page: IndexedPage }
  | { kind: "error"; message: string };

function siteHosts(): Set<string> {
  const hosts = new Set<string>();
  for (const raw of [DEFAULT_SITE_URL, typeof process !== "undefined" ? process.env.NEXT_PUBLIC_SITE_URL : undefined]) {
    if (!raw?.trim()) continue;
    try {
      const h = new URL(raw.trim()).hostname.toLowerCase().replace(/^www\./, "");
      hosts.add(h);
      hosts.add(`www.${h}`);
    } catch {
      /* ignore a malformed env value here; routes.ts reports it */
    }
  }
  return hosts;
}

const LANG_NAMES: Record<Lang, string> = { en: "English", tr: "Turkish" };

/** Classifies an href written in a post of `lang` against the export's pages. */
export function resolveHref(href: string, lang: Lang, index: SiteIndex): HrefResolution {
  const raw = href.trim();
  if (raw === "" || raw.startsWith("#")) return { kind: "fragment" };
  if (/^mailto:/i.test(raw)) return { kind: "external" };
  if (raw.startsWith("//")) return { kind: "error", message: `protocol-relative URL \`${raw}\`; write https:// for external links or a root-relative path for internal ones` };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { kind: "error", message: `malformed URL \`${raw}\`` };
    }
    if (siteHosts().has(url.hostname.toLowerCase())) {
      return { kind: "error", message: `internal link written as an absolute URL \`${raw}\`; write it root-relative: \`${url.pathname}${url.hash}\`` };
    }
    return { kind: "external" };
  }
  if (!raw.startsWith("/")) {
    return { kind: "error", message: `relative internal link \`${raw}\`; internal links must be root-relative (start with \`/\`) and end with \`/\`` };
  }
  const pathOnly = raw.split("#")[0].split("?")[0];
  if (raw.includes("?")) return { kind: "error", message: `internal link \`${raw}\` has a query string; the static site ignores it` };
  if (!pathOnly.endsWith("/")) return { kind: "error", message: `internal link \`${raw}\` must end with a slash: \`${pathOnly}/\`` };
  let path: string;
  try {
    path = encodeURI(decodeURI(pathOnly));
  } catch {
    return { kind: "error", message: `malformed internal link \`${raw}\`` };
  }
  const page = index.get(lang, path);
  if (!page) {
    const other = (["en", "tr"] as const).find((l) => l !== lang && index.get(l, path));
    if (other) {
      return { kind: "error", message: `internal link \`${raw}\` points to the ${LANG_NAMES[other]} site; link the ${LANG_NAMES[lang]} page instead` };
    }
    return { kind: "error", message: `broken internal link \`${raw}\`: no such page in the ${LANG_NAMES[lang]} site` };
  }
  if (!page.indexable) {
    return { kind: "error", message: `internal link \`${raw}\` points to a noindex page (thin model page); link the company page or another indexable page` };
  }
  return { kind: "internal", page };
}

/* -------------------------------------------------------------------------- */
/* Links of a post                                                             */
/* -------------------------------------------------------------------------- */

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start: { line: number } };
}

export interface BodyLink {
  href: string;
  /** 1-based line in the file (body line + frontmatter offset); absent for automatic links. */
  line?: number;
  /** Added by the entity linker. */
  auto: boolean;
}

/**
 * bodyLinks results per post object, valid for one page index and one entity list (the repository's
 * link check and the quality gate's link count read the same post with the same snapshot: one
 * MDX transform per post instead of two).
 */
const bodyLinksCache = new WeakMap<object, { index: SiteIndex; companies: unknown; models: unknown; key: string; links: BodyLink[] }>();
const postKey = (p: LinkPost) => JSON.stringify([p.body, p.lang, p.slug, p.selfPath ?? null, p.bodyLineOffset ?? 0, p.companies, p.models]);

/** Every `<a href>` the rendered body contains, manual and automatic, in document order. */
export function bodyLinks(post: LinkPost, ctx: LinkContext): BodyLink[] {
  const index = siteIndexOf(ctx);
  const key = postKey(post);
  const hit = bodyLinksCache.get(post);
  if (hit && hit.index === index && hit.companies === ctx.companies && hit.models === ctx.models && hit.key === key) return hit.links.map((l) => ({ ...l }));
  const links = computeBodyLinks(post, ctx);
  bodyLinksCache.set(post, { index, companies: ctx.companies, models: ctx.models, key, links });
  return links.map((l) => ({ ...l }));
}

/** Thrown by the collecting plugin once the hast is read: the estree stages after it are not needed. */
const STOP = Symbol("body links collected");

/**
 * One link processor per process (MDX + GFM, the entity linker, then a collector). The per-call
 * state (the entity-link options and the list being filled) lives in `current`, read when the
 * transformers run; calls are synchronous, so they never overlap.
 */
const current: { options: EntityLinkOptions; found: BodyLink[]; offset: number } = { options: { entities: [], frontmatter: new Set(), selfPath: "" }, found: [], offset: 0 };
let linkProcessor: ReturnType<typeof createProcessor> | undefined;
function getLinkProcessor() {
  const entityOptions = new Proxy({} as EntityLinkOptions, { get: (_t, key) => current.options[key as keyof EntityLinkOptions] });
  const collect = () => (tree: HastNode) => {
    const walk = (node: HastNode) => {
      if (node.type === "element" && node.tagName === "a" && typeof node.properties?.href === "string") {
        const auto = node.properties.dataEntityLink !== undefined;
        const line = node.position?.start.line;
        current.found.push({ href: node.properties.href, auto, ...(auto || line === undefined ? {} : { line: line + current.offset }) });
      }
      node.children?.forEach(walk);
    };
    walk(tree);
    throw STOP;
  };
  return (linkProcessor ??= createProcessor({
    format: "mdx",
    remarkPlugins: [remarkGfm],
    rehypePlugins: [[rehypeEntityLinks, entityOptions], collect],
  }));
}

function computeBodyLinks(post: LinkPost, ctx: LinkContext): BodyLink[] {
  const processor = getLinkProcessor();
  current.options = entityLinkOptionsFor(post, ctx);
  current.found = [];
  current.offset = post.bodyLineOffset ?? 0;
  // The shared parse (mdx-parse.ts; the safety check parsed this body already), cloned: the transformers change the tree.
  const tree = structuredClone(parseMdxTree(post.body));
  try {
    // Parse + transform only; the hast stage is all we read (the types expect the compiled estree).
    processor.runSync(tree as never);
  } catch (error) {
    if (error !== STOP) throw error;
  }
  return current.found;
}

export interface InternalLink {
  /** Resolved target path (root-relative, trailing slash). */
  path: string;
  page: IndexedPage;
  auto: boolean;
  line?: number;
}

/**
 * Distinct internal pages a post links to from its body (manual links and
 * automatic entity links), first occurrence each, excluding the post itself
 * and anything that does not resolve to an indexable page of its language.
 * Use `.length` for a minimum-links rule.
 */
export function listInternalLinks(post: LinkPost, ctx: LinkContext): InternalLink[] {
  const index = siteIndexOf(ctx);
  const self = selfPathOf(post);
  const seen = new Set<string>();
  const out: InternalLink[] = [];
  for (const link of bodyLinks(post, ctx)) {
    const r = resolveHref(link.href, post.lang, index);
    if (r.kind !== "internal" || r.page.path === self || seen.has(r.page.path)) continue;
    seen.add(r.page.path);
    out.push({ path: r.page.path, page: r.page, auto: link.auto, ...(link.line ? { line: link.line } : {}) });
  }
  return out;
}

export interface LinkProblem {
  href: string;
  line?: number;
  message: string;
}

/** Internal links in the body that are malformed, broken, cross-language or point to noindex pages. */
export function checkPostLinks(post: LinkPost, ctx: LinkContext): LinkProblem[] {
  const index = siteIndexOf(ctx);
  const problems: LinkProblem[] = [];
  for (const link of bodyLinks(post, ctx)) {
    const r = resolveHref(link.href, post.lang, index);
    if (r.kind === "error") problems.push({ href: link.href, ...(link.line ? { line: link.line } : {}), message: r.message });
  }
  return problems;
}
