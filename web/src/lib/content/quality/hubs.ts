/**
 * Quality gate for company hub overviews (`hubs/{lang}/{companyId}.mdx`).
 *
 * A hub is checked as an "explainer" post about its company and that
 * company's models, with these adaptations:
 *
 * Applied as for posts:
 *   structure/*   (minimum length from `hubs.minWords`, sections, heading levels, lead, empty sections)
 *   sourcing/*    (distinct URLs, official source, retrieval dates, prices vs entity data, hedged figures)
 *   claims/*      (superlatives, verdicts, first-person experience)
 *   tells/*       (AI-writing tells)
 *   language/*    (body, description and summary in the declared language)
 *   meta/description-*, meta/summary-*   (the description is the page's meta description)
 *   links/internal-min                    (manual + automatic links; the company page itself does not count)
 *   duplication/near-duplicate, duplication/similar-body (against posts and hubs of the same language)
 *   duplication/identical-description     (against posts and other hubs)
 *   content/hidden-characters, content/affiliation-claim   (body and frontmatter text)
 *
 * Not applied, and why:
 *   originality/*  the page generates its own original data next to the overview
 *                  (models table, release timeline, price-change history), so the
 *                  body need not carry a table.
 *   meta/title-*, meta/seo-title-*, meta/slug-*   a hub has no title or slug (the page keeps the company name as h1).
 *   translation/*  hubs are not translations of each other: the Turkish overview may cite
 *                  Turkey-specific official pages and organise sections differently.
 *   duplication/similar-title, duplication/cannibalisation   no title.
 */
import path from "node:path";
import type { Hub } from "../hubs";
import { hubLinkPost } from "../hubs";
import type { ContentSnapshot, Post } from "../repository";
import type { QualityConfig } from "./config";
import { mergeConfig } from "./config";
import { claimRules } from "./rules/claims";
import { consistencyRules } from "./rules/consistency";
import { quotationRules } from "./rules/quotations";
import { languageRules } from "./rules/language";
import { linkRules } from "./rules/links";
import { metadataRules } from "./rules/metadata";
import { sourcingRules } from "./rules/sourcing";
import { structureRules } from "./rules/structure";
import { tellRules } from "./rules/tells";
import { hiddenTextRules } from "./rules/hidden";
import { affiliationRules } from "./rules/affiliation";
import { jaccard, shingles } from "./text";
import type { PostCtx, QualityIssue, World } from "./types";

const HUB_META_RULES = /^meta\/(description-|summary-)/;

/** The hub as the post shape the rules read. `selfPath` makes the link resolver treat its company page as "self". */
export function hubAsPost(hub: Hub, snapshot: Pick<ContentSnapshot, "companies" | "models">): Post | null {
  const company = snapshot.companies.find((c) => c.id === hub.company);
  if (!company) return null;
  const link = hubLinkPost(hub, company, snapshot.models);
  return {
    title: hub.description,
    description: hub.description,
    lang: hub.lang,
    translationKey: link.translationKey,
    type: "explainer",
    publishedAt: hub.updatedAt,
    updatedAt: hub.updatedAt,
    companies: [...link.companies],
    models: [...link.models],
    topics: [],
    summary: hub.summary,
    sources: hub.sources,
    draft: hub.draft,
    slug: link.slug,
    body: hub.body,
    filePath: hub.filePath,
    wordCount: hub.wordCount,
    readingTimeMinutes: 1,
    componentsUsed: hub.componentsUsed,
    bodyLineOffset: hub.bodyLineOffset,
    selfPath: link.selfPath,
  } as Post;
}

/** Per-hub rules plus duplication against posts. `inScope` limits which hubs are checked (`--changed`). */
export function hubRules(
  snapshot: ContentSnapshot,
  world: World,
  emit: (issue: QualityIssue) => void,
  inScope: (hub: Hub) => boolean = () => true,
): number {
  const cfg: QualityConfig = mergeConfig(world.config, {
    words: { min: { explainer: world.config.hubs.minWords } },
  });
  const pairs = snapshot.hubs.flatMap((h) => {
    const p = hubAsPost(h, snapshot);
    return p ? [{ hub: h, post: p }] : [];
  });
  const shingleCache = new Map<Post, Set<number>>();
  const shinglesOf = (p: Post) => {
    let sh = shingleCache.get(p);
    if (!sh) {
      sh = shingles(world.analysis(p).proseText, p.lang, world.config.duplication.shingleSize);
      shingleCache.set(p, sh);
    }
    return sh;
  };
  let checked = 0;
  for (const { hub, post } of pairs) {
    if (!inScope(hub)) continue;
    checked++;
    const file = world.fileOfPost(post);
    const ctx: PostCtx = {
      post,
      file,
      a: world.analysis(post),
      world,
      cfg,
      report: (issue) => {
        if (issue.ruleId.startsWith("meta/") && !HUB_META_RULES.test(issue.ruleId)) return;
        emit({ ...issue, file, message: issue.message.replace(/an? explainer post/, "a hub overview") });
      },
    };
    for (const rule of [structureRules, sourcingRules, claimRules, tellRules, languageRules, metadataRules, linkRules, hiddenTextRules, affiliationRules, consistencyRules, quotationRules]) rule(ctx);

    // Body overlap with posts and other hubs of the same language: a hub must not restate an article.
    const d = world.config.duplication;
    const own = shinglesOf(post);
    const others = [
      ...world.posts.filter((p) => p.lang === post.lang),
      ...pairs.filter((x) => x.post !== post && x.post.lang === post.lang).map((x) => x.post),
    ];
    for (const other of others) {
      const sim = jaccard(own, shinglesOf(other));
      const otherFile = world.fileOfPost(other);
      if (sim >= d.nearDuplicateJaccard || sim >= d.similarWarnJaccard) {
        const near = sim >= d.nearDuplicateJaccard;
        emit({
          ruleId: near ? "duplication/near-duplicate" : "duplication/similar-body",
          severity: near ? "error" : "warning",
          file,
          field: "body",
          message: `body ${near ? "is a near-duplicate of" : "overlaps"} ${otherFile} (${Math.round(sim * 100)}% shared ${d.shingleSize}-word sequences)`,
          hint: "A hub gives the overview and links to the articles for detail; summarise in new words and link the article instead of repeating it.",
          related: [otherFile],
        });
      }
    }
    const desc = post.description.toLowerCase().replace(/\s+/g, " ").trim();
    for (const other of others) {
      if (other.description.toLowerCase().replace(/\s+/g, " ").trim() === desc) {
        emit({
          ruleId: "duplication/identical-description",
          severity: "error",
          file,
          field: "description",
          message: `description is identical to the description of ${world.fileOfPost(other)}`,
          hint: "The hub's description is the company page's meta description; write one for the page, not a copy.",
          related: [world.fileOfPost(other)],
        });
      }
    }
  }
  return checked;
}

/** Absolute path of a hub file (for `--changed`). */
export const hubFile = (hub: Hub) => path.resolve(hub.filePath);
