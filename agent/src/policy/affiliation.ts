/**
 * Affiliation claims and the independence statement (shared by the hub pre-check, the
 * injection screen and the post check). The site's domain is openai.com.tr: a false claim
 * of affiliation with, endorsement by or official status for a covered company is the most
 * damaging thing a run could publish, so this check runs on every post and hub a run writes,
 * whatever the verifier says.
 *
 * The rules themselves are in affiliation-rules.ts (pure; a byte-identical copy runs in the web
 * quality gate): the grammar rule, the relationship classes with sentence context, and the
 * conservative co-occurrence rule (affiliation-conservative.ts). This module adds the
 * content-file wrapper (addedAffiliationClaims) and the independence statement.
 *
 * The independence statement counts only when a sentence says the site is not affiliated
 * with THE COVERED COMPANY (or with any company it covers), in a section that names the site
 * and says it is independent.
 */
import { publicText, readFrontmatter } from "../util/frontmatter.js";
import { affiliationClaims, claimSentences, sourceTitleClaims } from "./affiliation-rules.js";
import { fold } from "./text-normalise.js";

/**
 * Second rule: the deliberately over-inclusive co-occurrence check (affiliation-conservative.ts).
 * Its findings carry CONSERVATIVE_AFFILIATION_PREFIX; affiliationClaims() returns them after the
 * grammar rule's own findings.
 */
export { claimSentences, conservativeAffiliationClaims, conservativeAffiliationSentences, CONSERVATIVE_AFFILIATION_PREFIX } from "./affiliation-conservative.js";

/** The full rule set (grammar, relationship classes with sentence context, conservative): affiliation-rules.ts. */
export { affiliationClaims, companySourceUrl, sourceTitleClaims } from "./affiliation-rules.js";

const W = (src: string) => `(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`;
const re = (src: string) => new RegExp(src, "u");
const EN_SELF_SRC = "model ?ledger|openai\\.com\\.tr|this (?:site|website|web site|publication|blog|page|newsletter)|our (?:site|website|web site|publication|blog|team|newsletter)|we";

const CONTENT_RE = /^content\/(?:posts|hubs)\/(en|tr)\/[^/]+\.mdx$/;

/**
 * Affiliation claims a run ADDS to a post or hub (any file under content/posts or
 * content/hubs): claims in the new version's public text (frontmatter parsed as the site
 * parses it, plus the body) that were not already in the old version. For the pipeline (via
 * the injection screen) and for the publisher's re-check of the exact staged bytes.
 * An unreadable frontmatter is checked as raw text.
 */
export function addedAffiliationClaims(path: string, oldText: string | null, newText: string | null): string[] {
  const m = CONTENT_RE.exec(path);
  if (!m || newText === null) return [];
  const lang = m[1] as "en" | "tr";
  const old = new Set(oldText === null ? [] : contentFileAffiliationClaims(oldText, lang));
  return contentFileAffiliationClaims(newText, lang).filter((c) => !old.has(c));
}

/**
 * Affiliation claims in a whole post or hub FILE (frontmatter + body), read as the site reads it:
 * the frontmatter parsed with the site's parser and judged by contentAffiliationClaims (a source's
 * title with its URL and publisher), the body as text. An unreadable frontmatter is checked as raw
 * text. Never pass a whole content file to affiliationClaims(): that judges the YAML, source titles
 * included, as the site's own text (a covered company's own page title such as "Microsoft invests in
 * and partners with OpenAI to support us ..." would be read as this site saying "us").
 */
export function contentFileAffiliationClaims(text: string, lang?: "en" | "tr"): string[] {
  const p = readFrontmatter(text);
  return p ? contentAffiliationClaims(p.data, p.body, lang) : affiliationClaims(text, lang);
}

/**
 * Affiliation claims in a post's or hub's public text (frontmatter as the site parses it, plus
 * the body). A source's title is judged with its URL and publisher (sourceTitleClaims: a covered
 * company's own page titled in its own voice is not this site speaking); everything else as text.
 */
export function contentAffiliationClaims(fm: Record<string, unknown>, body: string, lang?: "en" | "tr"): string[] {
  const titles: string[] = [];
  const sources = Array.isArray(fm.sources)
    ? fm.sources.map((s: unknown) => {
        if (!s || typeof s !== "object" || Array.isArray(s)) return s;
        const { title, url, publisher } = s as Record<string, unknown>;
        if (typeof title !== "string" || typeof url !== "string") return s;
        titles.push(...sourceTitleClaims(title, url, typeof publisher === "string" ? publisher : undefined));
        const rest: Record<string, unknown> = { ...(s as Record<string, unknown>) };
        delete rest.title;
        return rest;
      })
    : fm.sources;
  const text = publicText(fm.sources === undefined ? fm : { ...fm, sources }, body);
  return [...new Set([...affiliationClaims(text, lang), ...titles])];
}

/* ------------------------- independence statement ------------------------- */

const INDEPENDENT = { en: /independent/u, tr: /bagimsiz/u } as const;
const NOT_AFFILIATED = {
  en: /not (?:in any way |formally |officially )?(?:affiliated|associated|connected) (?:with|to)|unaffiliated with|has no (?:affiliation|connection|relationship) with|is not part of/u,
  tr: /baglantili degil|baglantisi (?:bulunm|yok)|bagli degil|iliskisi (?:yok|bulunm)|iliskili degil|bagi yok/u,
} as const;
const ANY_COMPANY = {
  en: /any (?:of the )?(?:ai )?(?:compan(?:y|ies)|labs?|vendors?|providers?|developers?)(?: (?:it|we) covers?| covered| on this site)?/u,
  tr: /hicbir (?:yapay zeka )?(?:sirket|firma|saglayici)/u,
} as const;
const SITE = re(`${W(EN_SELF_SRC)}|model ?ledger|${W("bu (?:site|web sitesi|yayin)|sitemiz|yayinimiz")}`);

/** The sentence states the site is not affiliated with the covered company (or with any company). */
function statesIndependenceFrom(sentence: string, lang: "en" | "tr", company?: string): boolean {
  if (!NOT_AFFILIATED[lang].test(sentence)) return false;
  if (!company) return true;
  const name = fold(company).replace(/[-_\s]+/g, "[\\s-]?");
  return new RegExp(`(?<![\\p{L}\\p{N}])${name}`, "u").test(sentence) || ANY_COMPANY[lang].test(sentence);
}

/**
 * Whether a section's text carries the independence statement: it says the site is
 * independent, names the site, and has a sentence saying the site is not affiliated with the
 * covered company (when `company` is given) or with any company.
 */
export function hasIndependenceStatement(text: string, lang: "en" | "tr", company?: string): boolean {
  const ss = claimSentences(text);
  const all = ss.join("\n");
  return INDEPENDENT[lang].test(all) && SITE.test(all) && ss.some((s) => statesIndependenceFrom(s, lang, company));
}

/** Whether a text says the site is independent or not affiliated (descriptions). */
export function mentionsIndependence(text: string, lang: "en" | "tr"): boolean {
  const f = fold(text);
  return INDEPENDENT[lang].test(f) || NOT_AFFILIATED[lang].test(f);
}
