import fs from "node:fs";
import path from "node:path";
import type { Post } from "../repository";
import type { ContentSnapshot } from "../repository";
import { analyzeBody, type BodyAnalysis } from "./analyze";
import { DEFAULT_QUALITY_CONFIG, mergeConfig, type DeepPartial, type QualityConfig } from "./config";
import { hubFile, hubRules } from "./hubs";
import { createDefaultInternalLinkResolver } from "./internal-links";
import { affiliationEntityRules, affiliationRules } from "./rules/affiliation";
import { claimRules } from "./rules/claims";
import { consistencyRules } from "./rules/consistency";
import { quotationRules } from "./rules/quotations";
import { duplicationRules } from "./rules/duplication";
import { entityRules } from "./rules/entities";
import { hiddenEntityRules, hiddenTextRules } from "./rules/hidden";
import { languageRules, translationRules } from "./rules/language";
import { linkRules } from "./rules/links";
import { metadataRules } from "./rules/metadata";
import { originalityRules } from "./rules/originality";
import { sourcingRules } from "./rules/sourcing";
import { structureRules } from "./rules/structure";
import { tellRules } from "./rules/tells";
import type { PostCtx, QualityIssue, ResolveInternalLinks, World } from "./types";

export { DEFAULT_QUALITY_CONFIG, mergeConfig, type QualityConfig, type DeepPartial } from "./config";
export type { QualityIssue, ResolveInternalLinks, World } from "./types";
export { createDefaultInternalLinkResolver } from "./internal-links";
export { analyzeBody } from "./analyze";

export interface QualityOptions {
  config?: DeepPartial<QualityConfig>;
  /** Clock (ms) for staleness checks; defaults to `Date.now()`. */
  now?: () => number;
  /** Overrides the default resolver (`listInternalLinks`: manual + automatic entity links); for tests. */
  resolveInternalLinks?: ResolveInternalLinks;
  /**
   * `--changed` mode: only these files (absolute or relative to cwd) get per-file rules, plus cross-file rules
   * that involve them. Changing an entity file also re-checks the posts that list that entity.
   */
  changed?: string[];
}

export interface QualityRun {
  issues: QualityIssue[];
  /** Milliseconds spent in the gate. */
  durationMs: number;
  postsChecked: number;
  /** Company hub overviews checked. */
  hubsChecked: number;
  /** Milliseconds per rule family (for `content:check --timings`). */
  timings: Record<string, number>;
}

/** Every rule id the gate can emit, for docs, tests and the JSON consumer. */
/** Rules run on posts and, adapted, on company hub overviews (which ones: quality/hubs.ts). */
export const RULE_DOCS: { id: string; scope: "post" | "cross" | "entity"; severity: "error" | "warning" | "error|warning"; summary: string }[] = [
  { id: "structure/word-count-min", scope: "post", severity: "error", summary: "body shorter than the minimum for its post type" },
  { id: "structure/word-count-max", scope: "post", severity: "error", summary: "body longer than the hard maximum" },
  { id: "structure/word-count-long", scope: "post", severity: "warning", summary: "body longer than the soft maximum" },
  { id: "structure/sections-min", scope: "post", severity: "error", summary: "fewer than two ## sections" },
  { id: "structure/heading-skip", scope: "post", severity: "error", summary: "heading level jumps by more than one" },
  { id: "structure/lead-missing", scope: "post", severity: "error", summary: "no paragraph before the first heading" },
  { id: "structure/lead-length", scope: "post", severity: "warning", summary: "lead paragraph too short or too long" },
  { id: "structure/summary-duplicated", scope: "post", severity: "warning", summary: "summary bullet repeated verbatim in the body" },
  { id: "structure/empty-section", scope: "post", severity: "error", summary: "heading without content" },
  { id: "originality/missing", scope: "post", severity: "error", summary: "no table, worked calculation or dated timeline" },
  { id: "originality/comparison-table", scope: "post", severity: "error", summary: "comparison without a table covering two tracked entities" },
  { id: "sourcing/duplicate-url", scope: "post", severity: "error", summary: "the same source URL listed twice" },
  { id: "sourcing/official-source-missing", scope: "post", severity: "warning", summary: "no source on a listed company's official domain" },
  { id: "sourcing/retrieved-after-updated", scope: "post", severity: "error", summary: "retrievedAt after updatedAt" },
  { id: "sourcing/retrieved-stale", scope: "post", severity: "warning", summary: "source retrieved long before updatedAt" },
  { id: "sourcing/price-contradiction", scope: "post", severity: "error", summary: "price in the post contradicts a tracked model's entity data" },
  { id: "sourcing/hedged-figure", scope: "post", severity: "warning", summary: "figure attached to a rumour or hedge word" },
  { id: "claims/unsupported-superlative", scope: "post", severity: "warning", summary: "benchmark or quality superlative without a citation" },
  { id: "claims/winner-verdict", scope: "post", severity: "error", summary: "winner or verdict language in a comparison" },
  { id: "claims/first-person-experience", scope: "post", severity: "error", summary: "claims of testing or using the product" },
  { id: "tells/phrase", scope: "post", severity: "warning", summary: "stock AI opener, closer or filler phrase" },
  { id: "tells/rhetorical-heading", scope: "post", severity: "warning", summary: "rhetorical question heading" },
  { id: "tells/emoji", scope: "post", severity: "warning", summary: "emoji in body text" },
  { id: "tells/exclamation", scope: "post", severity: "warning", summary: "exclamation marks in body text" },
  { id: "tells/excess-bold", scope: "post", severity: "warning", summary: "too many bold spans" },
  { id: "tells/density", scope: "post", severity: "error", summary: "AI-writing tells per 1,000 words above the limit" },
  { id: "language/body-mismatch", scope: "post", severity: "error", summary: "body is in the other language" },
  { id: "language/field-mismatch", scope: "post", severity: "error", summary: "title, description or summary in the other language" },
  { id: "translation/type-mismatch", scope: "cross", severity: "error", summary: "en and tr type differ" },
  { id: "translation/companies-mismatch", scope: "cross", severity: "error", summary: "en and tr companies differ" },
  { id: "translation/models-mismatch", scope: "cross", severity: "error", summary: "en and tr models differ" },
  { id: "translation/topics-mismatch", scope: "cross", severity: "warning", summary: "en and tr topics differ" },
  { id: "translation/sources-mismatch", scope: "cross", severity: "error", summary: "en and tr source URLs differ" },
  { id: "translation/table-numbers-mismatch", scope: "cross", severity: "error", summary: "numbers in tables differ between en and tr" },
  { id: "translation/section-count", scope: "cross", severity: "warning", summary: "section count differs beyond tolerance" },
  { id: "duplication/near-duplicate", scope: "cross", severity: "error", summary: "body nearly identical to another post" },
  { id: "duplication/similar-body", scope: "cross", severity: "warning", summary: "body substantially overlaps another post" },
  { id: "duplication/similar-title", scope: "cross", severity: "warning", summary: "title nearly identical to another post" },
  { id: "duplication/cannibalisation", scope: "cross", severity: "warning", summary: "same company and type, similar title, close in time" },
  { id: "duplication/identical-description", scope: "cross", severity: "error", summary: "description identical to another post" },
  { id: "duplication/identical-seo-title", scope: "cross", severity: "error", summary: "seoTitle identical to another post" },
  { id: "meta/title-short", scope: "post", severity: "warning", summary: "title very short" },
  { id: "meta/title-unsupported-characters", scope: "post", severity: "warning", summary: "title or seoTitle has characters the share image cannot draw" },
  { id: "meta/seo-title-required", scope: "post", severity: "error", summary: "title over 60 characters without seoTitle" },
  { id: "meta/description-length", scope: "post", severity: "error", summary: "description outside 110 to 160 characters" },
  { id: "meta/description-short", scope: "post", severity: "warning", summary: "description 110 to 119 characters" },
  { id: "meta/slug-length", scope: "post", severity: "warning", summary: "slug too long" },
  { id: "meta/slug-title-mismatch", scope: "post", severity: "warning", summary: "slug shares too few words with the title" },
  { id: "meta/summary-item-short", scope: "post", severity: "error", summary: "summary bullet too short" },
  { id: "meta/summary-item-long", scope: "post", severity: "warning", summary: "summary bullet too long" },
  { id: "links/misleading-anchor", scope: "post", severity: "error", summary: "link text names a covered company's own page (\"OpenAI's pricing page\", \"OpenAI'ın fiyat sayfasında\") but the link goes to this site or to a host not listed for that company" },
  { id: "language/untranslated-quotation", scope: "post", severity: "warning", summary: "Turkish post quotes an English sentence verbatim with no Turkish rendering after it" },
  { id: "style/mixed-date-formats", scope: "post", severity: "warning", summary: "more than one prose date format in a post (18 December 2026, 18.12.2026, 2026-12-18 ...)" },
  { id: "style/multiplication-x", scope: "post", severity: "warning", summary: "multiplication written with the letter x between numbers instead of ×" },
  { id: "links/internal-min", scope: "post", severity: "error|warning", summary: "fewer than 2 distinct internal pages linked, manual + automatic entity links (error by default)" },
  { id: "content/hidden-characters", scope: "post", severity: "error", summary: "invisible (default-ignorable or direction-control) characters, or words mixing Latin with Cyrillic/Greek letters, in a post, hub or entity file (models, companies, topics, comparisons)" },
  { id: "content/affiliation-claim", scope: "post", severity: "error", summary: "possible claim that the site is affiliated with, a partner of, endorsed, sponsored or certified by, or official for a covered company (deliberately broad; posts, hubs and entity files)" },
  { id: "entities/pricing-source-not-official", scope: "entity", severity: "error", summary: "model pricing sourceUrl not on the company's official domain" },
  { id: "entities/pricing-as-of-future", scope: "entity", severity: "error", summary: "pricing asOf in the future" },
  { id: "entities/pricing-stale", scope: "entity", severity: "warning", summary: "pricing asOf older than the staleness limit" },
  { id: "entities/history-source-not-official", scope: "entity", severity: "warning", summary: "price history sourceUrl not official" },
  { id: "entities/price-history-inconsistent", scope: "entity", severity: "error", summary: "price history disagrees with current pricing" },
  { id: "entities/company-description-identical", scope: "entity", severity: "warning", summary: "company text identical in both languages" },
  { id: "entities/company-text-language", scope: "entity", severity: "warning", summary: "company text in the wrong language" },
];

/** Same display rule as the repository: short relative paths near cwd, absolute otherwise. */
function displayPath(abs: string): string {
  const rel = path.relative(process.cwd(), abs);
  return rel === "" || rel.startsWith(`..${path.sep}..`) ? abs : rel;
}

function frontmatterLines(post: Post): number {
  try {
    const text = fs.readFileSync(post.filePath, "utf8");
    const prefix = text.slice(0, Math.max(0, text.length - post.body.length));
    return prefix.split("\n").length - 1;
  } catch {
    return 0;
  }
}

export function runQualityGate(snapshot: ContentSnapshot, options: QualityOptions = {}): QualityRun {
  const started = performance.now();
  const config = mergeConfig(DEFAULT_QUALITY_CONFIG, options.config);
  const analyses = new Map<Post, BodyAnalysis>();
  const world: World = {
    config,
    now: (options.now ?? Date.now)(),
    root: snapshot.root,
    posts: snapshot.posts,
    companies: snapshot.companies,
    models: snapshot.models,
    topics: snapshot.topics,
    comparisons: snapshot.comparisons,
    companyById: new Map(snapshot.companies.map((c) => [c.id, c])),
    modelById: new Map(snapshot.models.map((m) => [m.id, m])),
    fileOfPost: (p) => displayPath(p.filePath),
    fileOfModel: (id) => displayPath(path.join(snapshot.root, "entities", "models", `${id}.json`)),
    fileOfCompany: (id) => displayPath(path.join(snapshot.root, "entities", "companies", `${id}.json`)),
    fileOfTopic: (slug) => displayPath(path.join(snapshot.root, "entities", "topics", `${slug}.json`)),
    fileOfComparison: (id) => displayPath(path.join(snapshot.root, "entities", "comparisons", `${id}.json`)),
    analysis: (p) => {
      let a = analyses.get(p);
      if (!a) {
        a = analyzeBody(p.body, frontmatterLines(p));
        analyses.set(p, a);
      }
      return a;
    },
    resolveInternalLinks: () => [],
  };
  world.resolveInternalLinks = options.resolveInternalLinks ?? createDefaultInternalLinkResolver(snapshot);

  // --changed scope: absolute paths of files to check, extended by posts that depend on a changed entity.
  const abs = (f: string) => path.resolve(f);
  let scope: Set<string> | null = null;
  let postScope: Set<Post> | null = null;
  if (options.changed) {
    scope = new Set(options.changed.map(abs));
    postScope = new Set(snapshot.posts.filter((p) => scope!.has(abs(p.filePath))));
    const changedModels = snapshot.models.filter((m) => scope!.has(abs(world.fileOfModel(m.id)))).map((m) => m.id);
    const changedCompanies = snapshot.companies.filter((c) => scope!.has(abs(world.fileOfCompany(c.id)))).map((c) => c.id);
    for (const p of snapshot.posts) {
      if (p.models.some((m) => changedModels.includes(m)) || p.companies.some((c) => changedCompanies.includes(c))) {
        postScope.add(p);
        scope.add(abs(p.filePath));
      }
    }
  }

  const issues: QualityIssue[] = [];
  const emit = (issue: QualityIssue) => issues.push(issue);
  const timings: Record<string, number> = {};
  const timed = <T>(name: string, fn: () => T): T => {
    const t0 = performance.now();
    try {
      return fn();
    } finally {
      timings[name] = (timings[name] ?? 0) + performance.now() - t0;
    }
  };

  for (const post of snapshot.posts) {
    if (postScope && !postScope.has(post)) continue;
    const file = world.fileOfPost(post);
    const ctx: PostCtx = {
      post,
      file,
      a: timed("analysis", () => world.analysis(post)),
      world,
      cfg: config,
      report: (issue) => emit({ ...issue, file }),
    };
    for (const rule of [structureRules, originalityRules, sourcingRules, claimRules, tellRules, languageRules, metadataRules, linkRules, hiddenTextRules, affiliationRules, consistencyRules, quotationRules]) timed(rule.name, () => rule(ctx));
  }

  timed("translationRules", () => translationRules(world, emit));
  timed("duplicationRules", () => duplicationRules(world, emit));
  timed("entityRules", () => entityRules(world, emit));
  timed("hiddenEntityRules", () => hiddenEntityRules(world, emit));
  timed("affiliationEntityRules", () => affiliationEntityRules(world, emit));

  // Company hub overviews (rules adapted; see quality/hubs.ts). In --changed mode: hubs whose file,
  // company or one of that company's models changed.
  const changedEntityIds = scope
    ? new Set([
        ...snapshot.companies.filter((c) => scope!.has(abs(world.fileOfCompany(c.id)))).map((c) => c.id),
        ...snapshot.models.filter((m) => scope!.has(abs(world.fileOfModel(m.id)))).map((m) => m.companyId),
      ])
    : null;
  const hubsChecked = timed("hubRules", () => hubRules(snapshot, world, emit, (h) => {
    if (!scope) return true;
    if (scope.has(hubFile(h)) || changedEntityIds!.has(h.company)) {
      scope.add(hubFile(h));
      return true;
    }
    return false;
  }));

  const kept = scope
    ? issues.filter((i) => scope!.has(abs(i.file)) || (i.related ?? []).some((r) => scope!.has(abs(r))))
    : issues;

  kept.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.ruleId.localeCompare(b.ruleId),
  );
  return { issues: kept, durationMs: performance.now() - started, postsChecked: postScope ? postScope.size : snapshot.posts.length, hubsChecked, timings };
}
