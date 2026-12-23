/**
 * Company hub overviews: `content/hubs/{lang}/{companyId}.mdx`.
 *
 * A hub is a long-form, sourced overview of one company that the company page
 * renders between its lead and its models table. It is optional per company
 * and per language: without a file the page renders exactly as before.
 *
 * Validation mirrors posts (see repository.ts): strict frontmatter (NFC text,
 * dates not in the future, >= 2 dated sources), MDX safety (`analyzeMdx`),
 * internal links (manual and automatic) checked against the export's page
 * index, plus hub-only rules: the file name and `company` must name a known
 * company, `lang` must match the folder, and no heading id may collide with
 * an id the company page itself uses.
 *
 * Pure apart from file reads; no server-only imports (the content check CLI
 * and vitest use it).
 */
import fs from "node:fs";
import path from "node:path";
import { createProcessor } from "@mdx-js/mdx";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import { companyUrl } from "@/lib/routes";
import { splitFrontmatter } from "./frontmatter";
import { checkPostLinks, type LinkContext, type LinkPost } from "./internal-links";
import { LANGS, type Lang } from "./langs";
import { analyzeMdx } from "./mdx-safety";
import { checkFigureUses, type EntityContext } from "./figures/data";
import { createHubFrontmatterSchema, KEBAB_CASE, type Company, type HubFrontmatter, type Model } from "./schemas";

export interface HubSection {
  /** Heading id (rehype-slug, the same function the renderer runs). */
  id: string;
  /** Plain heading text. */
  text: string;
}

export interface Hub extends HubFrontmatter {
  lang: Lang;
  /** MDX body without frontmatter. */
  body: string;
  /** Absolute path of the source file. */
  filePath: string;
  wordCount: number;
  componentsUsed: string[];
  /** Lines before the body (frontmatter); body line + this = file line. */
  bodyLineOffset: number;
  /** The body's `##` sections in order (for the in-page table of contents). */
  sections: HubSection[];
}

/**
 * Ids the company page renders itself (views/CompanyView.tsx). A hub heading
 * that slugs to one of these would duplicate an id on the page, so it is an
 * error. Keep in sync with the view (a test renders the page and checks).
 */
export const HUB_RESERVED_IDS = [
  "main",
  "overview",
  "on-this-page",
  "release-timeline",
  "price-history",
  "hub-sources",
  "sources",
  "models",
  "analysis",
  "compare",
  "see-also",
] as const;

/** Issue shape shared with repository.ts (kept structural to avoid an import cycle). */
export interface HubIssue {
  severity: "error" | "warning";
  file: string;
  field?: string;
  line?: number;
  message: string;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start: { line: number } };
}

const textOf = (node: HastNode): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

/** Every heading of a body with the id the renderer gives it (h2..h6), in document order. */
export function headingIds(body: string): { depth: number; id: string; text: string; line?: number }[] {
  const found: { depth: number; id: string; text: string; line?: number }[] = [];
  const collect = () => (tree: HastNode) => {
    const walk = (node: HastNode) => {
      const m = node.type === "element" ? /^h([1-6])$/.exec(node.tagName ?? "") : null;
      if (m && typeof node.properties?.id === "string") {
        found.push({ depth: Number(m[1]), id: node.properties.id, text: textOf(node).trim(), line: node.position?.start.line });
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
  const processor = createProcessor({ format: "mdx", remarkPlugins: [remarkGfm], rehypePlugins: [rehypeSlug, collect] });
  processor.runSync(processor.parse(body) as never);
  return found;
}

/** The `##` sections of a body (id + text), as the page's table of contents lists them. */
export function hubSections(body: string): HubSection[] {
  return headingIds(body)
    .filter((h) => h.depth === 2)
    .map(({ id, text }) => ({ id, text }));
}

/**
 * The hub as a link-checkable "post": it renders on its company page (so that
 * page is its `selfPath`), it covers its company and that company's models (so
 * their aliases are matched by the automatic linker, as in a post listing them).
 */
export function hubLinkPost(hub: Pick<Hub, "lang" | "company" | "updatedAt" | "body" | "bodyLineOffset" | "draft">, company: Company, models: readonly Model[]): LinkPost {
  return {
    lang: hub.lang,
    slug: `hub-${hub.company}`,
    translationKey: `hub-${hub.company}`,
    publishedAt: hub.updatedAt,
    companies: [company.id],
    models: models.filter((m) => m.companyId === company.id).map((m) => m.id),
    topics: [],
    body: hub.body,
    bodyLineOffset: hub.bodyLineOffset,
    draft: hub.draft,
    selfPath: companyUrl(hub.lang, company.slug),
  };
}

function listDir(dir: string): fs.Dirent[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => !d.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface ReadHubsOptions {
  root: string;
  companies: readonly Company[];
  models: readonly Model[];
  /** Page index + content, for internal-link validation. */
  linkContext: LinkContext;
  now?: () => number;
  displayPath: (abs: string) => string;
  readText: (abs: string) => string;
  /** Entity data for figure checks; omitted: figures are only checked for structure. */
  figureCtx?: EntityContext;
}

/** Reads and validates `hubs/`. Never throws on bad content; problems go to `issues`. */
export function readHubs(options: ReadHubsOptions, issues: HubIssue[]): Hub[] {
  const { root, companies, models, displayPath, readText } = options;
  const hubsDir = path.join(root, "hubs");
  const schema = createHubFrontmatterSchema({ now: options.now });
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const out: Hub[] = [];

  for (const entry of listDir(hubsDir)) {
    if (!entry.isDirectory() || !(LANGS as readonly string[]).includes(entry.name)) {
      issues.push({
        severity: "error",
        file: displayPath(path.join(hubsDir, entry.name)),
        message: `unexpected entry: hubs/ may only contain ${LANGS.join("/, ")}/ folders`,
      });
    }
  }

  for (const lang of LANGS) {
    for (const entry of listDir(path.join(hubsDir, lang))) {
      const abs = path.join(hubsDir, lang, entry.name);
      const file = displayPath(abs);
      if (!entry.isFile() || !entry.name.endsWith(".mdx")) {
        issues.push({ severity: "error", file, message: "unexpected entry: only `{companyId}.mdx` files are allowed here" });
        continue;
      }
      let ok = true;
      const err = (issue: Omit<HubIssue, "severity" | "file">) => {
        ok = false;
        issues.push({ severity: "error", file, ...issue });
      };
      const base = entry.name.slice(0, -".mdx".length);
      if (!KEBAB_CASE.test(base)) err({ field: "company", message: `file name must be \`{companyId}.mdx\` (lowercase ASCII); got \`${entry.name}\`` });

      let split;
      try {
        split = splitFrontmatter(readText(abs));
      } catch (error) {
        err({ field: "frontmatter", message: (error as Error).message });
        continue;
      }
      const parsed = schema.safeParse(split.data);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          err({ field: issue.path.length ? issue.path.join(".") : undefined, message: issue.message });
        }
      }
      const mdx = analyzeMdx(split.body);
      for (const issue of mdx.issues) {
        err({ field: "body", line: issue.line != null ? issue.line + split.bodyLineOffset : undefined, message: issue.message });
      }
      if (!parsed.success) continue;
      const fm = parsed.data;
      if (fm.lang !== lang) err({ field: "lang", message: `is \`${fm.lang}\` but the file is in hubs/${lang}/` });
      if (options.figureCtx) {
        const figureCheck = { ...options.figureCtx, lang, sourceUrls: fm.sources.map((s) => s.url) };
        for (const problem of checkFigureUses(mdx.figures, figureCheck)) {
          err({ field: "body", line: problem.line != null ? problem.line + split.bodyLineOffset : undefined, message: problem.message });
        }
      }
      if (fm.company !== base) err({ field: "company", message: `must equal the file name (\`${base}\`), got \`${fm.company}\`` });
      const company = companyById.get(fm.company);
      if (!company) err({ field: "company", message: `unknown company \`${fm.company}\`` });
      if (!ok || !company) continue;

      let headings: ReturnType<typeof headingIds> = [];
      try {
        headings = headingIds(split.body);
      } catch (error) {
        err({ field: "body", message: `could not parse the body: ${(error as Error).message}` });
        continue;
      }
      for (const h of headings) {
        if ((HUB_RESERVED_IDS as readonly string[]).includes(h.id)) {
          err({
            field: "body",
            line: h.line != null ? h.line + split.bodyLineOffset : undefined,
            message: `heading "${h.text}" gets the id \`${h.id}\`, which the company page already uses; reword the heading`,
          });
        }
      }

      const hub: Hub = {
        ...fm,
        lang,
        body: split.body,
        filePath: abs,
        wordCount: mdx.wordCount,
        componentsUsed: mdx.componentsUsed,
        bodyLineOffset: split.bodyLineOffset,
        sections: headings.filter((h) => h.depth === 2).map(({ id, text }) => ({ id, text })),
      };
      for (const problem of checkPostLinks(hubLinkPost(hub, company, models), options.linkContext)) {
        err({ field: "body", line: problem.line, message: problem.message });
      }
      if (ok) out.push(hub);
    }
  }
  return out;
}
