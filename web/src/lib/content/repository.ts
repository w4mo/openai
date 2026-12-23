import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { getContentRoot, LANGS, RESERVED_POST_SLUGS, shouldIncludeDrafts, WORDS_PER_MINUTE, type Lang } from "./config";
import { splitFrontmatter } from "./frontmatter";
import { comparisonSlug } from "./compare-slug";
import { readHubs, type Hub } from "./hubs";
import { checkPostLinks } from "./internal-links";
import { analyzeMdx } from "./mdx-safety";
import { checkFigureUses, todayIso, type EntityContext } from "./figures/data";
import { runQualityGate, type QualityOptions } from "./quality";
import { hostOf, isOfficialUrl, officialDomainsOf } from "./quality/domains";
import { buildSiteIndex, type SiteIndex } from "./site-index";
import {
  comparisonSchema,
  companySchema,
  createPostFrontmatterSchema,
  KEBAB_CASE,
  modelSchema,
  DESCRIPTION_RECOMMENDED_MAX,
  SEO_TITLE_MAX,
  TITLE_RECOMMENDED_MAX,
  topicSchema,
  type Company,
  type Comparison,
  type Model,
  type PostFrontmatter,
  type Topic,
} from "./schemas";

export type IssueSeverity = "error" | "warning";

export interface ContentIssue {
  severity: IssueSeverity;
  /** File path relative to the current working directory. */
  file: string;
  /** Dotted field path, e.g. `sources.1.url`, or `body` for MDX issues. */
  field?: string;
  /** 1-based line in the file, when known. */
  line?: number;
  message: string;
}

export interface Post extends PostFrontmatter {
  /** From the file name (`content/posts/{lang}/{slug}.mdx`). */
  slug: string;
  lang: Lang;
  /** MDX body without frontmatter. Render with `<PostBody post={post} />`. */
  body: string;
  /** Absolute path of the source file. */
  filePath: string;
  wordCount: number;
  readingTimeMinutes: number;
  /** Allowlisted custom components the body uses; `<PostBody>` must be given each one. */
  componentsUsed: string[];
  /** Lines before the body (frontmatter); body line + this = file line. */
  bodyLineOffset: number;
}

export interface ContentSnapshot {
  root: string;
  /** Posts that passed every check (drafts included). */
  posts: Post[];
  companies: Company[];
  models: Model[];
  topics: Topic[];
  /** Valid comparison registry entries (references resolved and checked). */
  comparisons: Comparison[];
  /** Company hub overviews that passed every check (drafts included), `hubs/{lang}/{companyId}.mdx`. */
  hubs: Hub[];
  /**
   * Every page the export will emit, from the visible posts (drafts only when
   * `includeDrafts`). Internal links are validated against it.
   */
  siteIndex: SiteIndex;
  issues: ContentIssue[];
}

export interface ReadOptions {
  /** Content root; defaults to `getContentRoot()`. */
  root?: string;
  /** Clock for the "not in the future" rule. */
  now?: () => number;
  /** Publish drafts (pages and link targets); defaults to `shouldIncludeDrafts()` like the store. */
  includeDrafts?: boolean;
}

/** Hosts that mark placeholder data; allowed, but reported as warnings. */
const PLACEHOLDER_HOSTS = /(^|\.)example\.(com|org|net)$/i;

function displayPath(abs: string): string {
  const rel = path.relative(process.cwd(), abs);
  // Short relative paths for files under/near cwd; absolute paths otherwise.
  return rel === "" || rel.startsWith(`..${path.sep}..`) ? abs : rel;
}

function listDir(dir: string): fs.Dirent[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => !d.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function zodIssues(file: string, error: z.ZodError, severity: IssueSeverity = "error"): ContentIssue[] {
  return error.issues.map((issue) => ({
    severity,
    file,
    field: issue.path.length ? issue.path.join(".") : undefined,
    message: issue.message,
  }));
}

function isPlaceholderUrl(url: string): boolean {
  try {
    return PLACEHOLDER_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Entities                                                                   */
/* -------------------------------------------------------------------------- */

function readJsonEntities<T>(
  dir: string,
  schema: z.ZodType<T>,
  idField: keyof T & string,
  issues: ContentIssue[],
): T[] {
  const out: T[] = [];
  for (const entry of listDir(dir)) {
    const abs = path.join(dir, entry.name);
    const file = displayPath(abs);
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      issues.push({ severity: "error", file, message: "unexpected entry: only `{id}.json` files are allowed here" });
      continue;
    }
    const base = entry.name.slice(0, -".json".length);
    let raw: unknown;
    try {
      raw = JSON.parse(readText(abs));
    } catch (error) {
      issues.push({ severity: "error", file, message: `invalid JSON: ${(error as Error).message}` });
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      issues.push(...zodIssues(file, parsed.error));
      continue;
    }
    if (String(parsed.data[idField]) !== base) {
      issues.push({
        severity: "error",
        file,
        field: idField,
        message: `must equal the file name (\`${base}\`), got \`${String(parsed.data[idField])}\``,
      });
      continue;
    }
    out.push(parsed.data);
  }
  return out;
}

function checkUnique<T>(
  items: T[],
  key: (item: T) => string,
  fileOf: (item: T) => string,
  field: string,
  issues: ContentIssue[],
) {
  const seen = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    const prev = seen.get(k);
    if (prev) {
      issues.push({
        severity: "error",
        file: fileOf(item),
        field,
        message: `duplicate ${field} \`${k}\` (also used by ${fileOf(prev)})`,
      });
    } else {
      seen.set(k, item);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Posts                                                                      */
/* -------------------------------------------------------------------------- */

interface PostCandidate {
  post: Post;
  file: string;
  ok: boolean;
}

function readPost(
  abs: string,
  folderLang: Lang,
  postSchema: ReturnType<typeof createPostFrontmatterSchema>,
  issues: ContentIssue[],
  figureCtx: EntityContext,
): PostCandidate | null {
  const file = displayPath(abs);
  const name = path.basename(abs);
  const slug = name.slice(0, -".mdx".length);
  let ok = true;
  const err = (issue: Omit<ContentIssue, "severity" | "file">) => {
    ok = false;
    issues.push({ severity: "error", file, ...issue });
  };

  if (!KEBAB_CASE.test(slug) || slug.length > 100) {
    err({ field: "slug", message: `file name must be \`kebab-case.mdx\` (lowercase ASCII); got \`${name}\`` });
  } else if ((RESERVED_POST_SLUGS as readonly string[]).includes(slug)) {
    err({ field: "slug", message: `\`${slug}\` is reserved (\`/blog/${slug}/\` is a fixed route); rename the file` });
  }

  let split;
  try {
    split = splitFrontmatter(readText(abs));
  } catch (error) {
    err({ field: "frontmatter", message: (error as Error).message });
    return null;
  }

  const parsed = postSchema.safeParse(split.data);
  if (!parsed.success) {
    ok = false;
    issues.push(...zodIssues(file, parsed.error));
    // Still report a lang/folder mismatch if the lang itself is readable.
    const rawLang = (split.data as { lang?: unknown } | null)?.lang;
    if (typeof rawLang === "string" && (LANGS as readonly string[]).includes(rawLang) && rawLang !== folderLang) {
      err({ field: "lang", message: `is \`${rawLang}\` but the file is in posts/${folderLang}/` });
    }
  } else if (parsed.data.lang !== folderLang) {
    err({ field: "lang", message: `is \`${parsed.data.lang}\` but the file is in posts/${folderLang}/` });
  }

  const mdx = analyzeMdx(split.body);
  for (const issue of mdx.issues) {
    err({
      field: "body",
      line: issue.line != null ? issue.line + split.bodyLineOffset : undefined,
      message: issue.message,
    });
  }

  if (!parsed.success) return null;
  const fm = parsed.data;

  // Figures: entity ids must resolve to data that makes a chart; data figures cite a listed source.
  const figureCheck = { ...figureCtx, lang: folderLang, sourceUrls: fm.sources.map((s) => s.url) };
  for (const problem of checkFigureUses(mdx.figures, figureCheck)) {
    err({ field: "body", line: problem.line != null ? problem.line + split.bodyLineOffset : undefined, message: problem.message });
  }

  if (fm.title.length > TITLE_RECOMMENDED_MAX) {
    issues.push({
      severity: "warning",
      file,
      field: "title",
      message: `is ${fm.title.length} characters; keep it under ${TITLE_RECOMMENDED_MAX} for search results`,
    });
  }
  if (!fm.seoTitle && fm.title.length > SEO_TITLE_MAX) {
    issues.push({
      severity: "warning",
      file,
      field: "seoTitle",
      message: `is missing and the title is ${fm.title.length} characters; add a seoTitle of at most ${SEO_TITLE_MAX} for the <title> tag`,
    });
  }
  if (fm.description.length > DESCRIPTION_RECOMMENDED_MAX) {
    issues.push({
      severity: "warning",
      file,
      field: "description",
      message: `is ${fm.description.length} characters; search results show about ${DESCRIPTION_RECOMMENDED_MAX}, so keep it at most that`,
    });
  }
  fm.sources.forEach((source, i) => {
    if (isPlaceholderUrl(source.url)) {
      issues.push({ severity: "warning", file, field: `sources.${i}.url`, message: "is a placeholder URL" });
    }
  });

  return {
    file,
    ok,
    post: {
      ...fm,
      slug,
      lang: folderLang,
      body: split.body,
      filePath: abs,
      wordCount: mdx.wordCount,
      readingTimeMinutes: Math.max(1, Math.round(mdx.wordCount / WORDS_PER_MINUTE)),
      componentsUsed: mdx.componentsUsed,
      bodyLineOffset: split.bodyLineOffset,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Whole-tree read + validation                                               */
/* -------------------------------------------------------------------------- */

/**
 * Reads and validates the whole content tree. Never throws on bad content;
 * every problem is returned in `issues`. Only fully valid posts/entities are
 * included in the returned lists.
 */
export function readContent(options: ReadOptions = {}): ContentSnapshot {
  const root = path.resolve(options.root ?? getContentRoot());
  const issues: ContentIssue[] = [];

  if (!fs.existsSync(root)) {
    issues.push({ severity: "error", file: displayPath(root), message: "content root does not exist (set CONTENT_DIR?)" });
    const siteIndex = buildSiteIndex({ posts: [], companies: [], models: [], topics: [], comparisons: [] });
    return { root, posts: [], companies: [], models: [], topics: [], comparisons: [], hubs: [], siteIndex, issues };
  }

  const entitiesDir = path.join(root, "entities");
  for (const entry of listDir(entitiesDir)) {
    if (!["companies", "models", "topics", "comparisons"].includes(entry.name) || !entry.isDirectory()) {
      issues.push({
        severity: "error",
        file: displayPath(path.join(entitiesDir, entry.name)),
        message: "unexpected entry: entities/ may only contain companies/, models/, topics/ and comparisons/",
      });
    }
  }

  const topics = readJsonEntities(path.join(entitiesDir, "topics"), topicSchema, "slug", issues);
  const companiesAll = readJsonEntities(path.join(entitiesDir, "companies"), companySchema, "id", issues);
  const modelsAll = readJsonEntities(path.join(entitiesDir, "models"), modelSchema, "id", issues);

  const companyFile = (c: Company) => displayPath(path.join(entitiesDir, "companies", `${c.id}.json`));
  const modelFile = (m: Model) => displayPath(path.join(entitiesDir, "models", `${m.id}.json`));
  checkUnique(companiesAll, (c) => c.slug, companyFile, "slug", issues);
  checkUnique(modelsAll, (m) => m.slug, modelFile, "slug", issues);

  checkAliases(companiesAll, modelsAll, companyFile, modelFile, issues);

  const companyIds = new Set(companiesAll.map((c) => c.id));
  const models: Model[] = [];
  for (const model of modelsAll) {
    let ok = true;
    if (!companyIds.has(model.companyId)) {
      ok = false;
      issues.push({ severity: "error", file: modelFile(model), field: "companyId", message: `unknown company \`${model.companyId}\`` });
    }
    const urls = [model.pricing?.sourceUrl, ...model.priceHistory.map((p) => p.sourceUrl)];
    if (urls.some((u) => u && isPlaceholderUrl(u))) {
      issues.push({ severity: "warning", file: modelFile(model), field: "pricing", message: "uses a placeholder source URL" });
    }
    if (ok) models.push(model);
  }
  const companies = companiesAll;
  const modelById = new Map(modelsAll.map((m) => [m.id, m]));

  // replacedBy: the target must be a model, not the model itself, and the chain must not loop; the source
  // must be on the model's company's official domain (same rule as pricing sources).
  for (const model of modelsAll) {
    const rb = model.replacedBy;
    if (!rb) continue;
    const file = modelFile(model);
    if (model.status !== "deprecated" && model.status !== "retired") {
      issues.push({ severity: "error", file, field: "replacedBy", message: "only deprecated or retired models can have a replacedBy" });
    }
    if (rb.modelId === model.id) {
      issues.push({ severity: "error", file, field: "replacedBy.modelId", message: "a model cannot be replaced by itself" });
    } else if (!modelById.has(rb.modelId)) {
      issues.push({ severity: "error", file, field: "replacedBy.modelId", message: `unknown model \`${rb.modelId}\`` });
    } else {
      const seen = new Set([model.id]);
      let cursor: string | undefined = rb.modelId;
      while (cursor) {
        if (seen.has(cursor)) {
          issues.push({
            severity: "error",
            file,
            field: "replacedBy.modelId",
            message: `replacedBy forms a cycle (${[...seen, cursor].join(" -> ")})`,
          });
          break;
        }
        seen.add(cursor);
        cursor = modelById.get(cursor)?.replacedBy?.modelId;
      }
    }
    const owner = companiesAll.find((c) => c.id === model.companyId);
    if (owner && !isOfficialUrl(owner, rb.sourceUrl)) {
      issues.push({
        severity: "error",
        file,
        field: "replacedBy.sourceUrl",
        message: `replacedBy.sourceUrl host \`${hostOf(rb.sourceUrl)}\` is not on ${owner.name}'s official domain(s): ${officialDomainsOf(owner).join(", ")}`,
      });
    }
  }
  const topicSlugs = new Set(topics.map((t) => t.slug));

  // Comparison registry: both references must exist (in valid entities of the
  // right kind) and the id must be the canonical slug of the pair.
  const comparisonsAll = readJsonEntities(path.join(entitiesDir, "comparisons"), comparisonSchema, "id", issues);
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const validModelById = new Map(models.map((m) => [m.id, m]));
  const comparisons: Comparison[] = [];
  for (const cmp of comparisonsAll) {
    const file = displayPath(path.join(entitiesDir, "comparisons", `${cmp.id}.json`));
    const lookup = (id: string) =>
      cmp.kind === "companies" ? companyById.get(id)?.slug : validModelById.get(id)?.slug;
    const slugs = cmp.items.map(lookup);
    let ok = true;
    cmp.items.forEach((id, i) => {
      if (slugs[i] === undefined) {
        ok = false;
        const what = cmp.kind === "companies" ? "company" : "model";
        issues.push({ severity: "error", file, field: `items.${i}`, message: `unknown ${what} \`${id}\`` });
      }
    });
    if (ok) {
      const expected = comparisonSlug(slugs[0]!, slugs[1]!);
      if (cmp.id !== expected) {
        ok = false;
        issues.push({
          severity: "error",
          file,
          field: "id",
          message: `must be the canonical pair slug \`${expected}\` (entity slugs sorted, joined by -vs-); rename the file too`,
        });
      }
    }
    if (ok) comparisons.push(cmp);
  }

  // Posts
  const postsDir = path.join(root, "posts");
  for (const entry of listDir(postsDir)) {
    if (!entry.isDirectory() || !(LANGS as readonly string[]).includes(entry.name)) {
      issues.push({
        severity: "error",
        file: displayPath(path.join(postsDir, entry.name)),
        message: `unexpected entry: posts/ may only contain ${LANGS.join("/, ")}/ folders`,
      });
    }
  }

  const postSchema = createPostFrontmatterSchema({ now: options.now });
  const figureCtx: EntityContext = { modelById: validModelById, companyById, models, today: todayIso(options.now?.()) };
  const candidates: PostCandidate[] = [];
  for (const lang of LANGS) {
    const dir = path.join(postsDir, lang);
    for (const entry of listDir(dir)) {
      const abs = path.join(dir, entry.name);
      if (!entry.isFile() || !entry.name.endsWith(".mdx")) {
        issues.push({ severity: "error", file: displayPath(abs), message: "unexpected entry: only `{slug}.mdx` files are allowed here" });
        continue;
      }
      const candidate = readPost(abs, lang, postSchema, issues, figureCtx);
      if (candidate) candidates.push(candidate);
    }
  }

  // References
  for (const c of candidates) {
    const { post, file } = c;
    const fail = (field: string, message: string) => {
      c.ok = false;
      issues.push({ severity: "error", file, field, message });
    };
    post.companies.forEach((id, i) => {
      if (!companyIds.has(id)) fail(`companies.${i}`, `unknown company \`${id}\``);
    });
    post.models.forEach((id, i) => {
      const model = modelById.get(id);
      if (!model) {
        fail(`models.${i}`, `unknown model \`${id}\``);
      } else if (!post.companies.includes(model.companyId)) {
        issues.push({
          severity: "warning",
          file,
          field: `models.${i}`,
          message: `model \`${id}\` belongs to \`${model.companyId}\`, which is not listed in companies`,
        });
      }
    });
    post.topics.forEach((slug, i) => {
      if (!topicSlugs.has(slug)) fail(`topics.${i}`, `unknown topic \`${slug}\` (register it in entities/topics/)`);
    });
  }

  // Uniqueness per language
  for (const lang of LANGS) {
    const inLang = candidates.filter((c) => c.post.lang === lang);
    for (const [field, key] of [
      ["slug", (c: PostCandidate) => c.post.slug],
      ["translationKey", (c: PostCandidate) => c.post.translationKey],
    ] as const) {
      const seen = new Map<string, PostCandidate>();
      for (const c of inLang) {
        const prev = seen.get(key(c));
        if (prev) {
          c.ok = false;
          issues.push({
            severity: "error",
            file: c.file,
            field,
            message: `duplicate ${field} \`${key(c)}\` in ${lang} (also used by ${prev.file})`,
          });
        } else {
          seen.set(key(c), c);
        }
      }
    }
  }

  // Translation pairing (warning only: translations may lag)
  const keysByLang = new Map<Lang, Set<string>>(
    LANGS.map((lang) => [lang, new Set(candidates.filter((c) => c.post.lang === lang).map((c) => c.post.translationKey))]),
  );
  for (const c of candidates) {
    const missing = LANGS.filter((l) => l !== c.post.lang && !keysByLang.get(l)!.has(c.post.translationKey));
    if (missing.length > 0) {
      issues.push({
        severity: "warning",
        file: c.file,
        field: "translationKey",
        message: `\`${c.post.translationKey}\` has no ${missing.join("/")} version yet`,
      });
    }
  }

  // Internal links (manual and automatic) against the pages the export will
  // emit: a broken, cross-language, malformed or noindex target is an error.
  const posts = candidates.filter((c) => c.ok).map((c) => c.post);
  const includeDrafts = options.includeDrafts ?? shouldIncludeDrafts();
  const siteIndex = buildSiteIndex({
    posts: posts.filter((p) => includeDrafts || !p.draft),
    companies,
    models,
    topics,
    comparisons,
  });
  const ctx = { posts, companies, models, topics, comparisons, siteIndex };
  for (const c of candidates.filter((x) => x.ok)) {
    for (const problem of checkPostLinks(c.post, ctx)) {
      issues.push({ severity: "error", file: c.file, field: "body", line: problem.line, message: problem.message });
    }
  }

  // Company hub overviews: same frontmatter discipline, MDX safety and link checks as posts.
  const hubs = readHubs({ root, companies, models, linkContext: ctx, now: options.now, displayPath, readText, figureCtx }, issues);

  return { root, posts, companies, models, topics, comparisons, hubs, siteIndex, issues };
}

/**
 * Names and aliases drive the automatic entity linker, so an alias must not
 * repeat its own name nor clash with another entity's name or alias (the
 * linker would not know which page to link). Two entities sharing a name is a
 * warning: that name is simply never auto-linked.
 */
function checkAliases(
  companies: readonly Company[],
  models: readonly Model[],
  companyFile: (c: Company) => string,
  modelFile: (m: Model) => string,
  issues: ContentIssue[],
) {
  type Owner = { key: string; file: string; what: "name" | "alias" };
  const owners = new Map<string, Owner[]>();
  const add = (surface: string, owner: Owner) => owners.set(surface, [...(owners.get(surface) ?? []), owner]);
  const entities = [
    ...companies.map((c) => ({ key: `company \`${c.id}\``, file: companyFile(c), name: c.name, aliases: c.aliases })),
    ...models.map((m) => ({ key: `model \`${m.id}\``, file: modelFile(m), name: m.name, aliases: m.aliases })),
  ];
  for (const e of entities) {
    add(e.name, { key: e.key, file: e.file, what: "name" });
    e.aliases.forEach((alias, i) => {
      if (alias === e.name) {
        issues.push({ severity: "error", file: e.file, field: `aliases.${i}`, message: `repeats the name \`${e.name}\`` });
      } else {
        add(alias, { key: e.key, file: e.file, what: "alias" });
      }
    });
  }
  for (const [surface, list] of owners) {
    const keys = new Set(list.map((o) => o.key));
    if (keys.size < 2) continue;
    const clash = list.some((x) => x.what === "alias");
    for (const o of list) {
      const others = [...keys].filter((k) => k !== o.key).join(", ");
      if (clash && o.what === "alias") {
        issues.push({ severity: "error", file: o.file, field: "aliases", message: `alias \`${surface}\` is also used by ${others}; entity names and aliases must be unique` });
      } else if (!clash) {
        issues.push({ severity: "warning", file: o.file, field: "name", message: `name \`${surface}\` is shared with ${others}; it will not be linked automatically` });
      }
    }
  }
}

/**
 * Cross-file validation of the whole content tree. Returns every error and
 * warning (with file path and field); never throws on bad content.
 */
export function validateContent(options: ValidateOptions = {}): ContentIssue[] {
  const snapshot = readContent(options);
  if (options.quality === false) return snapshot.issues;
  // Content quality gate (web/src/lib/content/quality): rules over the already-validated posts and entities.
  return [...snapshot.issues, ...runQualityGate(snapshot, { now: options.now, ...options.quality }).issues];
}

export interface ValidateOptions extends ReadOptions {
  /** `false` skips the quality gate (schema/reference checks only); an object tunes it. */
  quality?: false | QualityOptions;
}

/** File text as NFC: decomposed (NFD) input must not change lengths, matching or rendering. */
function readText(abs: string): string {
  return fs.readFileSync(abs, "utf8").normalize("NFC");
}

export function formatIssue(issue: ContentIssue): string {
  const where = `${issue.file}${issue.line ? `:${issue.line}` : ""}`;
  const field = issue.field ? ` [${issue.field}]` : "";
  return `${issue.severity.toUpperCase()} ${where}${field}: ${issue.message}`;
}

export class ContentValidationError extends Error {
  declare readonly issues: ContentIssue[];
  constructor(issues: ContentIssue[]) {
    const errors = issues.filter((i) => i.severity === "error");
    super(
      `Content validation failed with ${errors.length} error(s):\n` +
        errors.map((i) => `  ${formatIssue(i)}`).join("\n") +
        "\nRun `npm run content:check` in web/ for the full report.",
    );
    this.name = "ContentValidationError";
    // Non-enumerable so build logs show the readable message, not a dump.
    Object.defineProperty(this, "issues", { value: issues, enumerable: false });
  }
}
