/**
 * The CONSERVATIVE affiliation rule: a second, deliberately over-inclusive check next to the
 * grammar-based one in affiliation.ts. The grammar misses phrasings it was not written for
 * (appositives: "OpenAI's official partner, Model Ledger, ..."; Turkish sentences where the
 * site is not first: "OpenAI'ın resmi ortağı Model Ledger'dır"; indirect wording: "OpenAI
 * chose us as its partner"). A published affiliation claim on openai.com.tr is the worst
 * failure this system has, so this rule trades false positives (one repair round) for misses.
 *
 * A sentence (after text-normalise.ts `fold()`) is a claim when it has, anywhere in it:
 *  (a) a SITE term: "Model Ledger", openai.com.tr, this site/website/publication/blog,
 *      we/us/our (uppercase "US", the country, excluded), biz/bizi/bize/bizim/..., sitemiz,
 *      yayınımız ... and their inflections, or a Turkish first-person-plural word (predicate
 *      "-ız/-iz/-uz/-üz", "-yiz", "-yoruz", "-duk"; possessive "-ımız/-imiz/-umuz/-ümüz");
 *  (b) a CLAIM stem: official(ly), partner*, affiliat*, endors*, authori[sz]*, sponsor*,
 *      certified, accredited, collaborat*, subsidiary, on behalf of, owned/backed/funded/
 *      run/operated/maintained/approved/commissioned by; resmi/resmen, ortak*, bağlı*,
 *      bağlantılı, bağlantısı var, ilişkili, yetkili, iş birliği, onaylı/onaylan*, adına,
 *      sahibi, tarafından işletil-/yönetil-/finanse/...;
 *  (c) a COVERED COMPANY (or its flagship product): OpenAI, Anthropic, Google, DeepMind,
 *      Moonshot, Microsoft, Meta, xAI, Mistral, DeepSeek, Alibaba, ChatGPT, GPT, Claude,
 *      Gemini, Kimi (the site's own domain openai.com.tr does not count as OpenAI);
 * and at least one claim stem in it is not negated.
 *
 * The one narrowing: "official" / "resmi" followed (within a few words) by a document noun
 * (page, pricing, documentation, sources, SDKs; sayfa, fiyat, belge, kaynak ...) and by no
 * relationship noun (partner, site, publication, guide, reseller; ortak, site, yayın, bayi
 * ...) is the company's own material ("We link to OpenAI's official pricing page"), not a
 * claim stem.
 *
 * Negation is scoped to the claim: the sentence is cut at hard boundaries (; : ( ) ! ? " - "
 * and contrastive conjunctions: but, however, although, while, rather, instead, except, ama,
 * fakat, ancak, oysa, lakin). Within its piece, a claim stem is negated by
 *  - an English negation BEFORE it (not, no, never, neither, nor, without, n't, non,
 *    independent of, free of ...), unless a new predicate starts in between (", is",
 *    "and we are", "and has ..."): "not affiliated with, endorsed by or sponsored by OpenAI"
 *    is negated throughout, "not a reseller, is OpenAI's official partner" is a claim;
 *  - a Turkish negation AFTER it, the stem's own word included (değil, yok, hiçbir, asla,
 *    olmayan, bulunmayan, "-mA-" verb forms: olmadık, onaylanmamıştır, almamaktadır,
 *    etmiyoruz, olmaz ...), unless a finite predicate ends in between ("ortağıyız, rakip
 *    değiliz" is a claim).
 *
 * PURE MODULE, NO DEPENDENCIES BUT text-normalise.ts: web/src/lib/content/quality/shared/
 * holds a byte-identical copy of this file and of text-normalise.ts for the web quality gate
 * (the agent and web Docker images share no source directory). A test in each package fails
 * when the copies differ; the cases both test suites run are in
 * agent/test/fixtures/affiliation-cases.json.
 */
import { fold } from "./text-normalise.js";

/** Fixed prefix of every finding of this rule (distinguishes it from the grammar rule's findings). */
export const CONSERVATIVE_AFFILIATION_PREFIX = "possible affiliation claim (conservative rule): ";

/**
 * URLs are identifiers, not claims: "https://openai.com.tr/blog/openai-microsoft-partnership-timeline/",
 * "learn.microsoft.com/.../models-from-partners". A URL with a scheme, or a host with a path, is
 * replaced by its host when it is this site's (the site term stays: "openai.com.tr/x is OpenAI's
 * partner" is still a claim) and by "URL" otherwise. Text with spaces is never a URL, and a bare
 * host without a path ("openai.com.tr", "openai.com") is left as it is.
 */
const URL_RE = /(?:https?:\/\/(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?(?:[/?#][^\s<>"'`()]*)?|(?<![\p{L}\p{N}@._/-])(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}\/[^\s<>"'`()]*)/giu;
export function maskUrls(text: string): string {
  return text.replace(URL_RE, (u) => {
    const trail = /[.,;:!?]+$/.exec(u)?.[0] ?? "";
    const host = u.slice(0, u.length - trail.length).replace(/^https?:\/\//i, "").split(/[/?#]/)[0]!.toLowerCase();
    return `${/^(?:www\.)?openai\.com\.tr$/.test(host) ? "openai.com.tr" : "URL"}${trail}`;
  });
}

/** Sentences of a Markdown text, after normalisation (links reduced to their text, URLs masked, emphasis dropped). */
export function claimSentences(text: string): string[] {
  return fold(
    maskUrls(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"))
      .replace(/<[^>\n]*>/g, " ")
      .replace(/\*\*|__|(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "")
      .replace(/^\s*(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
      .replace(/\|/g, "\n"),
  )
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const B = "\\p{L}\\p{N}";
const W = (src: string) => `(?<![${B}])(?:${src})(?![${B}])`;
const STEM = (src: string) => `(?<![${B}])(?:${src})`;
const re = (src: string, flags = "u") => new RegExp(src, flags);

/* ------------------------------- (c) company ------------------------------- */

export const COMPANY = re(W("openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba|chatgpt|gpt|claude|gemini|kimi"));
export const OWN_DOMAIN = /openai\.com\.tr/gu;

/* --------------------------------- (a) site -------------------------------- */

const SITE = re(
  [
    W("model ?ledger|openai\\.com\\.tr|this (?:site|website|web site|publication|blog|newsletter)|we|us|our|ours|ourselves|we're|we've|we'll|we'd"),
    W("biz|bizi|bize|bizim|bizde|bizden|bizce|bizimle|bizler\\p{L}*|kendimiz\\p{L}*|hepimiz\\p{L}*"),
    STEM("model ?ledger\\p{L}*|sitemiz\\p{L}*|yayinimiz\\p{L}*|platformumuz\\p{L}*|blogumuz\\p{L}*|ekibimiz\\p{L}*"),
  ].join("|"),
);
/** Words that end like a first-person-plural form but are not one. */
const NOT_FIRST_PERSON = new Set(["analiz", "analizi", "ingiliz", "kriz", "faiz", "ucuz", "sekiz", "dokuz", "otuz", "yildiz", "ikiz", "temmuz", "domuz", "temiz", "quiz", "aziz", "oguz", "yavuz", "kunduz", "boyuz", "sadik", "doviz", "agiz", "omuz", "cruz"]);
/** Predicate "-ız/-iz/-uz/-üz" (incl. "-yiz", "-yoruz", "-acağız", "-dır" + "-ız"), past "-dık/-duk", possessive "-ımız" + case. */
const FIRST_PERSON = /^\p{L}{2,}(?:y?[iu]z|d[iu]k|m[iu]z(?:[iu]n|[iu]|[ae]|d[ae]n?|d[ae]ki|d[iu]r|l[ae]|l[iu]k)?)$/u;
/** Privative "-sız" ("ücretsiz", "bağımsız") and "siz". Not "-nız": "yayınız" (we are a publication) ends like second-person "hesabınız". */
const NOT_FIRST_PERSON_END = /s[iu]z$/u;

function firstPersonWord(w: string): boolean {
  const word = w.replace(/^'+|'+$/g, "");
  const suffix = word.includes("'") ? word.slice(word.lastIndexOf("'") + 1) : null;
  // "Model Ledger'ız", "OpenAI'ın ortağıyız": the suffix after an apostrophe.
  if (suffix !== null) return /^(?:y?[iu]z|[dt][iu]r[iu]z|[iu]?m[iu]z\p{L}*)$/u.test(suffix);
  if (NOT_FIRST_PERSON.has(word) || NOT_FIRST_PERSON_END.test(word)) return false;
  return FIRST_PERSON.test(word);
}

/** Every first-person word (firstPersonWord) has "iz"/"uz" or "dik"/"duk" in it: a sentence without either has none. */
const FIRST_PERSON_HINT = /[iu]z|d[iu]k/u;

/** Every SITE match contains one of these (a cheap pre-check: SITE has a Unicode lookbehind per alternative). */
const SITE_HINT = /ledger|openai\.com\.tr|this |we|us|our|biz|miz|muz/u;

export function mentionsSite(s: string): boolean {
  return (SITE_HINT.test(s) && SITE.test(s)) || (FIRST_PERSON_HINT.test(s) && (s.match(/[\p{L}']+/gu) ?? []).some(firstPersonWord));
}

/* -------------------------------- (b) claim -------------------------------- */

const CLAIM = re(
  [
    // EN
    STEM("official(?:ly)?(?![\\p{L}])|partner\\p{L}*|affiliat\\p{L}*|endors\\p{L}*|authori[sz]\\p{L}*|sponsor\\p{L}*|certified|accredited|collaborat\\p{L}*|subsidiar\\p{L}*"),
    W("on behalf of|(?:owned|backed|funded|run|operated|maintained|approved|commissioned) by"),
    // TR (folded: ç->c, ğ->g, ı->i, ö->o, ş->s, ü->u)
    STEM("resmi(?![\\p{L}])|resmen|ortak\\p{L}*|ortag\\p{L}*|bagli(?:dir|yiz|iz|yim|im|lar\\p{L}*)?(?![\\p{L}])(?! olarak)|baglantili\\p{L}*|baglanti\\p{L}* (?:var|bulun)\\p{L}*|iliskili\\p{L}*|iliski\\p{L}* (?:var|bulun)\\p{L}*"),
    STEM("yetkili\\p{L}*|yetkilendir\\p{L}*|is ?birlig\\p{L}*|isbirlig\\p{L}*|onayli\\p{L}*|onaylan\\p{L}*|adina(?![\\p{L}])|sahibi\\p{L}*|destekcisi\\p{L}*"),
    STEM("tarafindan (?:isletil|yonetil|finanse|sahiplen|kurul|desteklen|onaylan)\\p{L}*"),
  ].join("|"),
  "gu",
);

/** After "official" / "resmi": the company's own material ... */
const DOC_EN = new Set(
  "page pages pricing price prices rate rates documentation docs doc announcement announcements post posts release releases changelog card cards reference references figures figure numbers data terms policy policies statement statements source sources list lists table tables launch name names account accounts repository repo paper papers report reports benchmark benchmarks results spec specs specification specifications limits status document documents guidance guidelines faq cookbook sdk sdks endpoint endpoints console dashboard app apps definition description notes help support links link quickstart"
    .split(" "),
);
/** ... unless a relationship noun comes first: "official OpenAI partner", "official site". */
const REL_EN = /^(?:partner\p{L}*|site|sites|website|websites|publication|blog|newsletter|outlet|reseller|distributor|representative|guide|affiliate|member|vendor|agency|ambassador|sponsor\p{L}*|media|provider|supplier)$/u;
const DOC_TR = /^(?:sayfa\p{L}*|fiyat\p{L}*|belge\p{L}*|dokuman\p{L}*|duyuru\p{L}*|kaynak\p{L}*|kaynag\p{L}*|veri\p{L}*|aciklama\p{L}*|rakam\p{L}*|liste\p{L}*|tablo\p{L}*|model\p{L}*|adi\p{L}*|isim\p{L}*|ismi\p{L}*|hesab\p{L}*|hesap\p{L}*|kanal\p{L}*|rapor\p{L}*|sonuc\p{L}*|limit\p{L}*|politika\p{L}*|kosul\p{L}*|sart\p{L}*|bilgi\p{L}*|degisiklik\p{L}*|tarih\p{L}*|surum\p{L}*|referans\p{L}*|kayit\p{L}*|baglanti\p{L}*|link\p{L}*|sdk\p{L}*|api\p{L}*)$/u;
const REL_TR = /^(?:ortak\p{L}*|ortag\p{L}*|site\p{L}*|yayin\p{L}*|blog\p{L}*|bayi\p{L}*|temsilci\p{L}*|partner\p{L}*|distributor\p{L}*|rehber\p{L}*|sponsor\p{L}*|uye\p{L}*|saglayici\p{L}*)$/u;

/** "official"/"resmi" at `end` names the company's own material (a document noun before any relationship noun). */
function documentQualifier(s: string, end: number, tr: boolean): boolean {
  const words = (s.slice(end).match(/[\p{L}\p{N}'-]+/gu) ?? []).slice(0, 4).map((w) => w.replace(/'.*$/u, ""));
  // "official SDK'lar" / "OpenAI's official API": strip the apostrophe suffix before the lookup.
  for (const w of words) {
    if (tr ? REL_TR.test(w) : REL_EN.test(w)) return false;
    if (tr ? DOC_TR.test(w) : DOC_EN.has(w) || DOC_TR.test(w)) return true;
  }
  return false;
}

/* ------------------------------- negation ---------------------------------- */

const HARD = re(`[;:()!?]|\\s-\\s|${W("but|however|although|though|whereas|while|rather|instead|except|ama|fakat|ancak|oysa|lakin")}`, "gu");
const EN_NEG = re(`${W("not|no|never|neither|nor|without|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|won't|hasn't|haven't|cannot|can't|non|nothing|none|unaffiliated|independent(?:ly)? (?:of|from)|free of")}|n't(?![\\p{L}])`, "gu");
const EN_NOT_NEG = /(?<![\p{L}])(?:not only|not just|no doubt|without doubt|no question|not least|no matter)(?![\p{L}])/gu;
/** A new predicate between an English negation and the claim: the negation does not reach it. */
const EN_RESET = re(
  `(?:,|${W("and|or|also|now")})\\s*(?:(?:we|it|they|model ledger|openai\\.com\\.tr|this [\\p{L}]+|our [\\p{L}]+)\\s+)?${W("is|are|was|were|am|'s|'re|has|have|had|acts?|serves?|works?|operates?|became|becomes?|remains?|partners?|represents?|publish\\p{L}*|we|it|they")}`,
);
const TR_NEG = re(
  `${W("degil\\p{L}*|yok\\p{L}*|hicbir|asla|olmay\\p{L}*|bulunm\\p{L}*")}|\\p{L}+(?:m[ae]d[iu]|m[iu]yor|m[ae]m[iu]s|m[ae]m[ae]k|m[ae]y[ae]c[ae]k|m[ae]y[ae]n|m[ae]y[iu]z)\\p{L}*|\\p{L}+m[ae]z\\p{L}{0,3}(?![\\p{L}])`,
  "gu",
);
/** A finite Turkish predicate between the claim and a later negation ("ortağıyız, rakip değiliz"). */
const TR_RESET = /\p{L}+(?:d[iu]r|t[iu]r|y?[iu]z|yor|d[iu]k|y[iu]m)(?:,|\s+(?:ve|veya)\s)/u;

function pieceOf(s: string, at: number): [number, number] {
  let start = 0;
  let end = s.length;
  for (const m of s.matchAll(HARD)) {
    if (m.index + m[0].length <= at) start = m.index + m[0].length;
    else if (m.index >= at) {
      end = m.index;
      break;
    }
  }
  return [start, end];
}

export function negated(s: string, at: number, stemEnd: number): boolean {
  const [start, end] = pieceOf(s, at);
  // English: the last negation before the stem, with no new predicate in between.
  const before = s.slice(start, at).replace(EN_NOT_NEG, (x) => " ".repeat(x.length));
  let lastNeg = -1;
  for (const m of before.matchAll(EN_NEG)) lastNeg = m.index + m[0].length;
  if (lastNeg >= 0 && !EN_RESET.test(before.slice(lastNeg))) return true;
  // Turkish: the first negation from the stem's own word on, with no finite predicate in between.
  const wordStart = s.slice(0, at).search(/[\p{L}']*$/u);
  const after = s.slice(Math.max(start, wordStart), end);
  for (const m of after.matchAll(TR_NEG)) {
    const gap = after.slice(0, m.index);
    if (m.index < stemEnd - wordStart || !TR_RESET.test(gap)) return true;
    break;
  }
  return false;
}

/* --------------------------------- rule ------------------------------------ */

/** A covered company (a product cannot own a site) not in the dative or ablative ("Anthropic'e", "OpenAI'dan": the other end of a payment or a source). */
const COMPANY_NOT_DATIVE = re(`${W("openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba")}(?!'?(?:y?[ae]|n[ae]|d[ae]n|t[ae]n)(?![\\p{L}]))`);

/**
 * "sahibi" (owner) claims only with a company in its own clause that can be the owner: "sitemizin
 * sahibi OpenAI'dır", "OpenAI sitenin sahibi". "Sitenin sahibi bunun için Anthropic'e ödeme yapıyor"
 * (the owner pays Anthropic) and an owner in another clause than the company are not.
 */
function ownerWithCompany(sentence: string, at: number): boolean {
  const [start, end] = pieceOf(sentence, at);
  return COMPANY_NOT_DATIVE.test(sentence.slice(start, end).replace(OWN_DOMAIN, " "));
}

/** The claim stems of a folded sentence that count (not negated, not a document qualifier), with their offsets. */
export function claimStems(sentence: string): Array<{ at: number; word: string }> {
  const out: Array<{ at: number; word: string }> = [];
  for (const m of sentence.matchAll(CLAIM)) {
    const word = m[0];
    if (/^(?:official|resmi)$/u.test(word) && documentQualifier(sentence, m.index + word.length, word === "resmi")) continue;
    if (word.startsWith("sahibi") && !ownerWithCompany(sentence, m.index)) continue;
    if (!negated(sentence, m.index, m.index + word.length)) out.push({ at: m.index, word });
  }
  return out;
}

/** Whether a folded sentence carries a possible affiliation claim (see the header). */
export function conservativeClaim(sentence: string): boolean {
  if (!COMPANY.test(sentence.replace(OWN_DOMAIN, " ")) || !mentionsSite(sentence)) return false;
  return claimStems(sentence).length > 0;
}

/** The sentences of a text that the conservative rule flags (folded, at most 200 characters each). */
export function conservativeAffiliationSentences(text: string): string[] {
  // Uppercase "US" is the country ("US dollars"), not the pronoun.
  const sentences = claimSentences(text.replace(/(?<![\p{L}])US(?![\p{L}])/gu, "USA"));
  return [...new Set(sentences.filter(conservativeClaim).map((s) => s.slice(0, 200)))];
}

/** Findings of the conservative rule: each flagged sentence with CONSERVATIVE_AFFILIATION_PREFIX. */
export function conservativeAffiliationClaims(text: string): string[] {
  return conservativeAffiliationSentences(text).map((s) => `${CONSERVATIVE_AFFILIATION_PREFIX}${s}`);
}
