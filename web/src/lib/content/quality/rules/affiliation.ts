import { affiliationClaims, claimSentences, CONSERVATIVE_AFFILIATION_PREFIX, sourceTitleClaims } from "../shared/affiliation-rules";
import type { PostCtx, QualityIssue, World } from "../types";
import { entityFiles, entityStrings } from "./hidden";

/**
 * Rule family 12: claims of affiliation. The site's domain is openai.com.tr, and it is
 * independent of every company it covers: a sentence saying or implying that it is affiliated
 * with, a partner of, endorsed / sponsored / authorised / certified by, or official for a covered
 * company is the most damaging thing it could publish.
 *
 * The rule is the agent's FULL affiliation rule set (5.R1), run here from a byte-identical copy
 * (quality/shared/affiliation-rules.ts = agent/src/policy/affiliation-rules.ts, with
 * affiliation-conservative.ts and text-normalise.ts likewise; the agent and web Docker images
 * share no source directory, and a test in each package fails when the copies differ): the
 * grammar rule, the relationship classes (official/partner, ownership and membership, money,
 * representation, agreement, selection, identity) with sentence context (a fragment such as
 * "Model Ledger. OpenAI's official partner." is judged with its neighbours), and the
 * deliberately over-inclusive conservative co-occurrence rule. The body is judged a paragraph at
 * a time so that context works across lines; a finding is reported on the first line that holds
 * one of its sentences. On posts (frontmatter text and body), hubs, and entity data (models,
 * companies, topics, comparisons).
 */
const RULE = "content/affiliation-claim";
const HINT =
  "Model Ledger (openai.com.tr) is independent of every company it covers. Rewrite the sentence so it does not say or imply that the site is affiliated with, a partner of, endorsed, sponsored, authorised or certified by, owned, funded or paid by, part of, a representative of, in an agreement with, or official for (or the Turkish website of) OpenAI or any other covered company. To state independence, negate the claim in its own clause (\"Model Ledger is not affiliated with OpenAI\" / \"Model Ledger, OpenAI ile bağlantılı değildir\"). The check is deliberately broad: a harmless sentence that puts the site (\"we\", \"our\", \"biz\", a first-person verb), a company and a word such as official/partner/resmi/ortak/bağlı together is flagged too; rephrase it (for example without the first person, or say \"OpenAI's pricing page\" instead of a relationship word). A fragment (\"OpenAI's official partner.\") is read with the sentences around it.";

const strip = (f: string) => (f.startsWith(CONSERVATIVE_AFFILIATION_PREFIX) ? f.slice(CONSERVATIVE_AFFILIATION_PREFIX.length) : f);
const message = (f: string, where: string) => `possible claim of affiliation with, endorsement by or official status for a covered company${where}: "${strip(f)}"`;

/** Frontmatter keys that hold no prose (as the agent's publicText()). */
const NOT_TEXT = new Set(["body", "filePath", "slug", "lang", "wordCount", "readingTimeMinutes", "componentsUsed", "bodyLineOffset", "selfPath", "translationKey", "publishedAt", "updatedAt", "companies", "models", "topics", "type", "draft", "image"]);
const NOT_TEXT_LEAF = /(?:^|\.)(?:url|sourceUrl|retrievedAt|image)$/;

export function affiliationRules({ post, report }: PostCtx): void {
  const seen = new Set<string>();
  // A hub's description is also its title in the post shape: report a sentence once per file.
  const once = (s: string) => {
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  };
  // Body, a paragraph (block between blank lines) at a time, so neighbouring sentences are context.
  const lines = post.body.split("\n");
  for (let i = 0; i < lines.length; ) {
    if (!lines[i]!.trim()) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j]!.trim()) j++;
    const para = lines.slice(i, j);
    for (const f of affiliationClaims(para.join("\n"))) {
      if (!once(strip(f))) continue;
      const sentence = strip(f);
      const k = para.findIndex((l) => claimSentences(l).some((x) => sentence.includes(x.slice(0, 200)) || x.startsWith(sentence)));
      report({ ruleId: RULE, severity: "error", line: i + Math.max(0, k) + 1 + post.bodyLineOffset, field: "body", message: message(f, ""), hint: HINT });
    }
    i = j;
  }
  // Frontmatter prose (title, description, summary, seoTitle, source titles ...).
  const fm = Object.fromEntries(Object.entries(post).filter(([k]) => !NOT_TEXT.has(k)));
  for (const { field, text } of entityStrings(fm)) {
    if (NOT_TEXT_LEAF.test(field)) continue;
    // A source's title is judged with its URL and publisher: a covered company's own page titled in
    // its own voice is not this site speaking (sourceTitleClaims). Only here: the body is judged as text.
    const src = /^sources\.(\d+)\.title$/.exec(field);
    const source = src ? post.sources[Number(src[1])] : undefined;
    const found = source ? sourceTitleClaims(text, source.url, source.publisher) : affiliationClaims(text);
    for (const f of found) {
      if (once(strip(f))) report({ ruleId: RULE, severity: "error", field, message: message(f, ` in \`${field}\``), hint: HINT });
    }
  }
}

/** The same rule on entity data (models, companies, topics, comparisons). */
export function affiliationEntityRules(world: World, emit: (issue: QualityIssue) => void): void {
  for (const { file, item } of entityFiles(world)) {
    for (const { field, text } of entityStrings(item)) {
      if (NOT_TEXT_LEAF.test(field)) continue;
      for (const f of affiliationClaims(text)) emit({ ruleId: RULE, severity: "error", file, field, message: message(f, ` in \`${field}\``), hint: HINT });
    }
  }
}
