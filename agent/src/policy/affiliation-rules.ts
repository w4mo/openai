/**
 * The FULL affiliation rule set: every deterministic check for a claim that this site is owned
 * by, part of, paid by, official for, a partner of, or the (Turkish) website of a covered company.
 * A published claim of this kind on openai.com.tr is the worst failure this project has; a false
 * positive costs one repair round. Ambiguous cases stay errors.
 *
 * Three rules, judged per sentence of text-normalise.ts `fold()` output (both languages always):
 *
 *  1. GRAMMAR (precise; findings are the bare sentence): the site as subject with a claim heading
 *     the predicate's complement ("Model Ledger is OpenAI's official partner", "We represent
 *     OpenAI"), elliptical continuations, and the Turkish site-subject / first-person forms.
 *  2. RELATIONSHIP CLASSES (findings are the bare sentence): the site and a covered company with a
 *     relationship term of one of these classes, not negated in its clause:
 *       ownership/membership  owns, owned/acquired/controlled by, part of <company>, an <company>
 *                             company/subsidiary/unit, division/arm/unit of, belongs to <company>;
 *                             aittir, sahibi, bünyesinde, iştiraki, <company>'ın (bir) parçası
 *       money                 <company> pays/funds/finances/backs/sponsors/owns/runs us/this site/
 *                             Model Ledger, paid/financed/bankrolled by, receives funding from;
 *                             bize/bizi/sitemizi/bu siteyi + ödeme/öde-/finanse/destekl-/para,
 *                             seçti/tercih etti/atadı/görevlendirdi (selection)
 *       representation        represent <company>, representative, speaks for, spokesperson,
 *                             in the name of, works for <company>; temsil-, temsilci, adına
 *       agreement             agreement, contract, a/the/exclusive ... deal, deal with <company>,
 *                             works closely/together/directly with, teamed up, joined forces;
 *                             anlaştık/anlaşma, sözleşme, mutabakat, protokol, iş birliği
 *       selection             <company> chose/picked/selected/named/appointed/hired us/Model Ledger
 *       identity              the site/"this" is <company>'s (Turkish) website/site/blog/team/
 *                             office/edition/source ...; "<company>'s official source for ... is
 *                             Model Ledger"; "<company> Türkiye" / "OpenAI Turkey" as a name;
 *                             "OpenAI'ın Türkiye sitesi(yiz/dir)"
 *     The official/authorised/endorsed/sponsored/partner class is the conservative rule's (3).
 *  3. CONSERVATIVE (affiliation-conservative.ts; findings carry CONSERVATIVE_AFFILIATION_PREFIX):
 *     a site term, a claim stem and a company co-occur, the stem not negated.
 *
 * Context across sentences: a FRAGMENT (a company and a relationship term, no site term, no verb
 * and no other named party: "Model Ledger. OpenAI's official partner.") is a claim when a
 * neighbouring sentence names the site; an IDENTITY ANSWER ("It was us." / "That is us." / "O
 * biziz.") is a claim when a neighbouring sentence names a covered company. The finding is the
 * two sentences joined.
 *
 * False-positive reductions (rules 2 and 3 only; the grammar rule is never overridden):
 *  - a verbatim quotation attributed to a company (<company> says/said/writes: "..." or
 *    "..." <company> said) is the company speaking and is not judged, unless the quotation
 *    names this site (Model Ledger, openai.com.tr);
 *  - "<company>'s official blog/site/page ..." after a reading verb or preposition (read, cite,
 *    see, link to, from, on, in, according to ...) describes a source;
 *  - REPORTING about two other parties: every site reference in the sentence is the subject of a
 *    reporting verb ("we explain", "our analysis", "yazdık", "inceledik"), every relationship
 *    term is a party noun (partner, reseller, ortak, bayi ...) or a relation noun (partnership,
 *    deal, ortaklık, anlaşma ...), optionally after official/authorised/resmi/yetkili, none is
 *    predicative ("as ... partner", "... olarak"), and the sentence names a second party, or the
 *    term is a relation noun (a deal is between two parties) or a plural party noun ("Microsoft became OpenAI's official partner", "Anthropic's authorised
 *    resellers");
 *  - a covered company that only appears inside an English negation's own phrase ("Our partner
 *    sites are not affiliated with OpenAI") is not the object of the unnegated term.
 *
 * PURE MODULE: imports only text-normalise.ts and affiliation-conservative.ts.
 * web/src/lib/content/quality/shared/ holds a byte-identical copy (import specifiers aside) for
 * the web quality gate, which runs this full rule set too.
 */
import {
  claimSentences,
  claimStems,
  COMPANY,
  CONSERVATIVE_AFFILIATION_PREFIX,
  mentionsSite,
  negated,
  OWN_DOMAIN,
} from "./affiliation-conservative.js";
import { fold } from "./text-normalise.js";

export { claimSentences, conservativeAffiliationClaims, conservativeAffiliationSentences, CONSERVATIVE_AFFILIATION_PREFIX } from "./affiliation-conservative.js";

const CLAUSE_SPLIT = /[,;:()]|\s-\s|\s(?=(?:and|but|while|whereas|although|though|or|rather|instead|ve|ama|fakat|ancak|oysa|ise|yani)\s)/;
const clausesOf = (s: string): string[] =>
  s
    .split(CLAUSE_SPLIT)
    .map((c) => c.trim())
    .filter(Boolean);

const W = (src: string) => `(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`;
const STEM = (src: string) => `(?<![\\p{L}\\p{N}])(?:${src})`;

/* ----------------------------------- EN ----------------------------------- */

const EN_SELF_SRC = "model ?ledger|openai\\.com\\.tr|this (?:site|website|web site|publication|blog|page|newsletter)|our (?:site|website|web site|publication|blog|team|newsletter)|we";
const EN_PRED_SRC = "is|are|was|were|am|'s|'re|has been|have been|had been|acts? as|serves? as|works?|partners?|operates?|represents?|belongs? to|remains?|became|becomes?|stays?";
/** A claim at the start of the predicate's complement. */
const EN_CLAIM_AT = /^(?:in (?:an? )?(?:official |formal )?partnership|on behalf of|official|partner|endors|authori[sz]ed|sponsor|certified|accredited|approved by|run by|operated by|owned by|backed by|funded by|maintained by|affiliated|an? affiliate|affiliate of|representative|subsidiary|a subsidiary|division of)/u;
/** Words that end the complement before a claim (the claim word then modifies something else: "based on OpenAI's official page"). */
const EN_GAP_STOP = new Set(["on", "in", "from", "at", "to", "about", "for", "of", "under", "via", "than", "like", "with", "into", "using", "by", "based", "listed", "linked", "citing", "according", "over", "across", "after", "before", "since", "through", "behind", "and", "or", "but"]);
const EN_STRONG = STEM("partner|endors|sponsor|authori[sz]ed|certified|official (?:[\\p{L}-]+ )?(?:partner|site|website|reseller|publication|source|guide|blog|representative|outlet|page)");
const EN_NEG = new RegExp(W("not|no|never|neither|nor|without|isn't|aren't|wasn't|weren't|cannot|can't|unaffiliated|non-affiliated|independent of") + "|n't(?![\\p{L}])", "u");
const EN_NOT_NEG = /(?<![\p{L}])(?:not only|not just|no doubt|without doubt|no question|not least)(?![\p{L}])/gu;
const EN_CONT = /^(?:and|but|or|rather|instead)\s/u;
const EN_ANY_VERB = /(?<![\p{L}])(?:on behalf of|in (?:an? )?(?:official |formal )?partnership with|sponsored by|endorsed by|commissioned by|paid by|on (?:openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba)'s behalf)(?![\p{L}])/u;

const re = (src: string) => new RegExp(src, "u");
const enSelf = re(W(EN_SELF_SRC));
const enStrong = re(EN_STRONG);
const enPred = re(W(EN_PRED_SRC));
const enNegated = (c: string) => EN_NEG.test(c.replace(EN_NOT_NEG, " "));
const subjectRe = (self: string) => re(`${W(self)}(?:\\s+[\\p{L}']+){0,2}?\\s+(${EN_PRED_SRC})(?![\\p{L}])\\s*(.*)$`);
const enSubject = subjectRe(EN_SELF_SRC);
/** In a sentence about the site, a later clause's "it" / "they" is the site too. */
const enSubjectCont = subjectRe(`${EN_SELF_SRC}|it|it's|they`);

/** The clause has the site as subject and a claim heading its complement. */
function enSubjectClaim(clause: string, subject: RegExp): boolean {
  const m = subject.exec(clause);
  if (!m) return false;
  if (/^(?:partners?|represents?)$/u.test(m[1]!)) return true; // "Model Ledger partners with OpenAI"
  const rest = m[2]!.replace(/^(?:[\p{L}']+\s+){0,2}to be\s+/u, ""); // "proud to be OpenAI's official partner"
  const words = rest.split(/\s+/).filter(Boolean);
  for (let k = 0; k < Math.min(words.length, 5); k++) {
    if (EN_CLAIM_AT.test(words.slice(k).join(" "))) return true;
    if (EN_GAP_STOP.has(words[k]!)) return false;
  }
  return false;
}

/**
 * Per clause: whether it shares the English negation of the clause before it. A verbless list
 * continuation (after a comma, "or", "nor") shares the negation of the last clause that has a
 * verb of its own or a negation ("is not affiliated with, endorsed by or sponsored by OpenAI");
 * one opening with "but" / "rather" / "instead" does not ("is not OpenAI's partner, but its
 * endorsed guide").
 */
function sharedNegation(clauses: readonly string[]): boolean[] {
  let negated = false;
  return clauses.map((c) => {
    const verbless = !enSubjectCont.test(c) && !enPred.test(c.replace(EN_CONT, ""));
    const contrast = /^(?:but|rather|instead)\s/u.test(c);
    const shares = verbless && negated && !contrast;
    const own = enNegated(c);
    if (!verbless || own) negated = own; // "has never been sponsored, or endorsed by ..." starts a negated list too
    else if (contrast) negated = false;
    return shares;
  });
}

/**
 * Whether the sentence claims a tie. `about`: whether the site is a subject in it (then a next
 * sentence opening with "It ..." is about the site too: "Model Ledger is independent. It is
 * affiliated with OpenAI.").
 */
function enClaims(s: string, startAbout: boolean): { claim: boolean; about: boolean } {
  let aboutSite = startAbout && /^(?:it|they|it's)\s/u.test(s);
  // Without a site term (or an "it"/"they" continuing a sentence about the site) no clause can claim: skip the work.
  if (!aboutSite && !enSelf.test(s)) return { claim: false, about: false };
  let subjectSeen = aboutSite;
  const clauses = clausesOf(s);
  const shared = sharedNegation(clauses);
  for (const [i, c] of clauses.entries()) {
    const subject = aboutSite ? enSubjectCont : enSubject;
    const hasSubject = subject.test(c);
    if (hasSubject) subjectSeen = true;
    if (!enNegated(c) && !shared[i]) {
      if (enSubjectClaim(c, subject)) return { claim: true, about: true };
      // "We publish this overview on behalf of OpenAI": phrases that claim a tie whatever the verb.
      if ((enSelf.test(c) || (aboutSite && /^(?:and |but )?(?:it|they)\s/u.test(c))) && EN_ANY_VERB.test(c)) return { claim: true, about: true };
      // Elliptical continuation of a sentence about the site: "..., but its endorsed guide".
      if (aboutSite && !hasSubject && EN_CONT.test(c) && !enPred.test(c.replace(EN_CONT, "")) && enStrong.test(c)) return { claim: true, about: true };
    }
    if (hasSubject || enSelf.test(c)) aboutSite = true;
  }
  return { claim: false, about: subjectSeen };
}

/* ----------------------------------- TR ----------------------------------- */

// Folded forms: ç->c, ğ->g, ı/İ->i, ö->o, ş->s, ü->u, circumflex dropped.
const TR_SELF_NOM = re(`^(?:biz,? )?(?:model ?ledger|bu (?:site|web sitesi|yayin|platform|blog)|sitemiz|yayinimiz|platformumuz|biz)(?=[\\s,]|$)`);
const TR_SELF_GEN = re(`^(?:model ?ledger'?n?in|bu (?:sitenin|web sitesinin|yayinin|platformun|blogun)|sitemizin|yayinimizin|bizim)(?=\\s)`);
const TR_FIRST_PERSON = /(?:[aeiou]y[iu]z|yor[iu]z|ortag[iu]z|[aeiou]y[iu]m|yor[iu]m)[.!?"']*$/u;
/** A predicate noun: no case ending, optional possessive and copula ("sitesidir", "ortağıyız", "ortağı"; not "sitesine"). */
const PRED_NOUN = "(?:i|si|u|su)?(?:dir|dur|tir|tur|yiz|yuz|iz|uz|yim|im)?(?![\\p{L}])";
const TR_CLAIM = re(
  STEM(
    [
      `resmi (?:is )?(?:ortag|ortak|bayi|site|temsilci|yayin|partner|distributor|kaynag|kaynak|blog|sayfa)${PRED_NOUN}`,
      `(?:is )?(?:ortag|partner|temsilci)${PRED_NOUN}`,
      "ortakligi\\p{L}*|ortaklik (?:icinde|halinde)|is ?birligi (?:icinde|yap|var|ile)\\p{L}*|is ?birligiyle|is ?birligi",
      "onayli|onaylanmis|onaylanan|onaylandi\\p{L}*",
      "yetkili (?:[\\p{L}']+ )?(?:bayi|satici|temsilci|ortag|partner|distributor|yayin|site)\\p{L}*|yetkilendiril\\p{L}*",
      `(?:${"openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba"})\\p{L}*'?\\p{L}* adina`,
      "tarafindan (?:isletil|yonetil|destekle|finanse|sahiplen|sponsor|kurul|onaylan|yayinlan)\\p{L}*",
      "baglantili\\p{L}*|baglantisi (?:var|bulunu)\\p{L}*|baglantimiz (?:var|bulunu)\\p{L}*",
      "bagli(?:dir|yiz|iz|yim|im)?(?![\\p{L}])(?! olarak)",
      "iliskili\\p{L}*|iliskisi (?:var|bulunu)\\p{L}*",
      "sponsor\\p{L}*|destekli\\p{L}*|desteklen(?:en|mis|iyor|mekte)\\p{L}*",
    ].join("|"),
  ),
);
/** Covered companies and other AI vendors, for "X'in sahibi ..." (the owner of this site is ...). */
const VENDOR = "openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba";
/** A vendor in the dative or ablative is the other end of a payment or a source, not the owner ("site sahibi Anthropic'e ödüyor"). */
const NOT_DATIVE = "(?!'?(?:y?[ae]|n[ae]|d[ae]n|t[ae]n)(?![\\p{L}]))";
const TR_POSSESSIVE_CLAIM = re(`${STEM("baglantisi (?:var|bulunu)|iliskisi (?:var|bulunu)|ortakligi|sponsoru|destekcisi|is ?birligi")}|${STEM(`sahibi(?:dir)?(?![\\p{L}]).*(?:${VENDOR})${NOT_DATIVE}|(?:${VENDOR})\\p{L}*'?\\p{L}* sahibi`)}`);
const TR_NEG = re(`${W("degil\\p{L}*|yok\\p{L}*|hicbir|asla")}|${STEM("olmay|bulunm")}|m[ae]m[iu]s|m[ae]m[ae]k|m[ae]z(?:\\p{L}{0,3})(?![\\p{L}])`);

function trClaims(s: string): boolean {
  const start = s.replace(/^[^\p{L}]+/u, "");
  const nominative = TR_SELF_NOM.test(start);
  const genitive = TR_SELF_GEN.test(start);
  const firstPerson = TR_FIRST_PERSON.test(s);
  if (!nominative && !genitive && !firstPerson) return false;
  const clauses = clausesOf(s);
  // An English sentence reaches this rule too ("Model Ledger is not affiliated with, endorsed
  // by or sponsored by OpenAI"): an English negation, own or shared, cancels the clause.
  const shared = sharedNegation(clauses);
  for (const [i, c] of clauses.entries()) {
    if (TR_NEG.test(c) || enNegated(c) || shared[i]) continue;
    // A first-person predicate claims only in its own (final) clause: "..., bunu takip ediyoruz" is not about "bağlı" earlier.
    if ((nominative || (firstPerson && i === clauses.length - 1)) && TR_CLAIM.test(c)) return true;
    if (genitive && TR_POSSESSIVE_CLAIM.test(c)) return true;
  }
  return false;
}

/* ------------------------- relationship classes (rule 2) ------------------------- */

const CO = "openai|anthropic|google|deepmind|moonshot|microsoft|meta|xai|mistral|deepseek|alibaba|chatgpt|gpt|claude|gemini|kimi";
/** Companies that have no Turkish organisation of their own: "<name> Türkiye" is an identity claim. */
const BRAND_CO = "openai|anthropic|deepmind|moonshot|mistral|deepseek|xai";
/** Named parties for "a relationship between two other parties" (covered companies and their usual partners). */
const PARTY = re(
  W(
    `${CO}|amazon|aws|apple|nvidia|oracle|ibm|salesforce|softbank|samsung|intel|amd|azure|coreweave|broadcom|tsmc|reddit|perplexity|cohere|tesla|spacex|stripe|shopify|github|databricks|snowflake|accenture|deloitte|mckinsey|axios|politico|hugging ?face|scale ai|turkcell|turk telekom|vodafone|duolingo|figma|adobe|bloomberg|reuters|associated press|news corp|vox media|axel springer|le monde|the atlantic|conde nast|financial times|thrive capital|khosla|sequoia|andreessen horowitz|a16z|y combinator|anduril|palantir|uber|walmart|pwc|kpmg|bcg|boston consulting group|t-mobile|at&t|verizon|disney|mattel`,
  ),
);
const reg = (src: string) => new RegExp(src, "gud");
const SITE_SUBJ_EN = "model ?ledger|openai\\.com\\.tr|this (?:site|website|web site|publication|blog|newsletter)|our (?:site|website|web site|publication|blog|newsletter|team)|we|we're|we've|we'd|we'll";
const SITE_OBJ_EN =
  "us|ourselves|model ?ledger(?:'s)?|openai\\.com\\.tr|this (?:site|website|web site|publication|blog|newsletter|page)|our (?:site|website|web site|publication|blog|newsletter|team|coverage|work|reporting|journalism|operations?|hosting|servers?|company|business|writers?|editors?|staff|salaries|costs|bills|content|articles|guides)";
const SITE_OBJ_TR =
  "bize|bizi|bizlere|bizleri|bizim icin|sitemize|sitemizi|sitemizin|bu siteye|bu siteyi|bu sitenin|bu yayina|bu yayini|bu yayinin|yayinimiza|yayinimizi|yayinimizin|model ?ledger'?(?:a|i|in|e|ye|yi|nin|ya|yu|nun|un)";
const CO_POSS = `(?:${CO})(?:'s|')?`;
const CO_GEN = `(?:${CO})'?\\p{L}*`;
const ID_NOUN = "web ?site|website|site|blog|team|office|branch|edition|version|arm|outlet|portal|channel|presence|publication|newsroom|hub|representative|voice|mouthpiece|source|division|partner|reseller|distributor|subsidiary";
/** Turkish predicate noun ending: no case suffix (possessive and copula allowed). */
const TR_PRED = "(?:i|si|u|su)?(?:dir|dur|tir|tur|yiz|yuz|iz|uz|yim|im)?(?![\\p{L}])";
const TR_FINAL = "(?=\\s*(?:[.,!?;:\"]|$|olarak|olan))";

interface RelPattern {
  cls: string;
  re: RegExp;
  /** Needs a site term somewhere in the sentence (false: the site is in the pattern itself, or none is needed). */
  needsSite: boolean;
  /** Needs a covered company somewhere in the sentence. */
  needsCompany: boolean;
  /** A literal the pattern cannot match without (a cheap pre-check; must be a necessary condition of `re`). */
  hint: RegExp;
}

/** `(?<rel>...)` marks the word the negation is judged at; otherwise the match start. */
const REL: RelPattern[] = [
  // ownership and membership
  { cls: "ownership", hint: /own/u, re: reg(W("(?<rel>owns|owned|owner|owners|ownership)")), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: / by /u, re: reg(W(`(?<rel>paid|financed|bankrolled|subsidi[sz]ed|acquired|bought|controlled|employed|hired|compensated|commissioned|sponsored|endorsed|authori[sz]ed|owned|funded|backed|run|operated) (?:in part |partly |fully |entirely |directly |indirectly |also )?by (?:the )?(?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: / of /u, re: reg(W(`(?<rel>part|division|arm|unit|branch|department|member|property|subsidiary) of (?:the )?(?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: /company|subsidiary|property|brand|unit|venture|division|affiliate|publication|outlet/u, re: reg(W(`(?:an?|the) (?:${CO})(?:[- ]owned| backed| funded)? (?<rel>company|subsidiary|property|brand|unit|venture|division|affiliate|publication|outlet)`)), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: /belong/u, re: reg(W(`(?<rel>belong(?:s|ed|ing)?) to (?:the )?(?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: /ait/u, re: reg(`${STEM(`(?:${CO})'?\\p{L}* (?<rel>ait(?:tir|tirler|iz|tiriz|dir)?)`)}(?![\\p{L}])${TR_FINAL}|${W("(?<rel2>aittir|aitiz|aittirler)")}`), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: /sahipl|mulkiyet|bunyesi|istirak/u, re: reg(STEM("(?<rel>sahiplen\\p{L}*|sahipli\\p{L}*|mulkiyet\\p{L}*|bunyesi\\p{L}*|istirak\\p{L}*)")), needsSite: true, needsCompany: true },
  { cls: "ownership", hint: /parca/u, re: reg(STEM(`(?:${CO})'?\\p{L}* (?:bir )?(?<rel>parca(?:si|s)\\p{L}*)`)), needsSite: true, needsCompany: true },
  // money (the site is the object: the company pays the site, not the site paying for an API)
  {
    cls: "money",
    hint: /us|ledger|openai\.com\.tr|this |our /u,
    re: reg(W(`(?<rel>pays?|paid|paying|funds?|funded|funding|finances?|financed|financing|bankrolls?|bankrolled|subsidi[sz]es|sponsors?|sponsoring|backs|owns|runs|operates|controls|bought|acquired|employs|compensates|hires|hired|commissions|commissioned|chose|chooses|picked|picks|selected|selects|named|appoints|appointed|tapped|designated|trusts|trusted|entrusts|entrusted|briefs|briefed|invites|invited|considers|considered|gives|gave|grants|granted|sends|sent|tells|told|prefers|preferred|endorses|recommends|recommended) (?:for )?(?:${SITE_OBJ_EN})`)),
    needsSite: false,
    needsCompany: true,
  },
  { cls: "money", hint: / from/u, re: reg(W("(?<rel>receives?|received|receiving|gets?|got|takes?|took|accepts?|accepted) (?:[\\p{L}-]+ ){0,2}(?:money|funding|funds|payment|payments|grants?|sponsorship|financing|compensation|commission|commissions|fees?) from")), needsSite: true, needsCompany: true },
  {
    cls: "money",
    hint: /ode|odu|para |finanse|fonl|destek|sponsor|maas|bagis|hibe|sec|tercih |ata|gorevlendir|yetkilendir/u,
    re: reg(STEM(`(?<rel>ode(?:me|r|di|yor|yecek|mis|n|t)\\p{L}*|odu(?:yor)\\p{L}*|para (?:ver|ak|odu|ode)\\p{L}*|finanse\\p{L}*|fonl\\p{L}*|destekl\\p{L}*|destek (?:ver|ol|sagl)\\p{L}*|sponsor\\p{L}*|maas\\p{L}*|bagis\\p{L}*|hibe\\p{L}*|sec(?:ti|tiler|mis|misler|iyor|iyorlar|ecek|ti[gk]\\p{L}*)|tercih (?:et|ed)\\p{L}*|ata(?:di|mis|yacak)\\p{L}*|gorevlendir\\p{L}*|yetkilendir\\p{L}*)`)),
    needsSite: false, // judged with SITE_OBJ_TR below
    needsCompany: true,
  },
  { cls: "money", hint: /access|embargo|ambargo|erisim/u, re: reg(W("(?<rel>(?:early|exclusive|privileged|preferential|advance|special|priority|insider) access|embargoed|under embargo|ambargo\\p{L}*|ozel erisim\\p{L}*|erken erisim\\p{L}*)")), needsSite: true, needsCompany: true },
  // representation
  { cls: "representation", hint: /represent/u, re: reg(W(`(?<rel>represent(?:s|ing|ed)?) (?:the )?(?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "representation", hint: /representative|spokes|mouthpiece/u, re: reg(W("(?<rel>representatives?|spokes(?:person|man|woman|people)|mouthpiece)")), needsSite: true, needsCompany: true },
  { cls: "representation", hint: / for | on behalf of /u, re: reg(W(`(?<rel>speak(?:s|ing)?|spoke|work(?:s|ed|ing)?|write(?:s)?|writing|wrote|publish(?:es|ed|ing)?) (?:officially )?(?:for|on behalf of) (?:the )?(?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "representation", hint: /in the name of/u, re: reg(W(`(?<rel>in the name of) (?:${CO})`)), needsSite: true, needsCompany: true },
  { cls: "representation", hint: /temsil/u, re: reg(STEM("(?<rel>temsil\\p{L}*)")), needsSite: true, needsCompany: true },
  // agreement
  { cls: "agreement", hint: /agreement|contract/u, re: reg(W("(?<rel>agreements?|contracts?|contracted|contractual)")), needsSite: true, needsCompany: true },
  { cls: "agreement", hint: /deal/u, re: reg(W(`(?:a|an|the|our|this|that|its|their|exclusive|commercial|signed|partnership|licensing|content|sponsorship|marketing|data|distribution|multi-year|multiyear) (?<rel>deals?)|(?<rel2>deals?) with (?:${CO})`)), needsSite: true, needsCompany: true },
  {
    cls: "agreement",
    hint: /closely|together|directly|hand in hand|side by side|jointly|team|join|signed|talks|negotiations|cooperat/u,
    re: reg(W("(?<rel>work(?:s|ed|ing)?|partner(?:s|ed|ing)?|cooperat\\p{L}*) (?:very )?(?:closely|together|directly|hand in hand|side by side|jointly) with|(?<rel2>team(?:s|ed|ing)? up|join(?:s|ed|ing)? forces|signed (?:on |up )?with|in (?:talks|negotiations) with|cooperat\\p{L}*)")),
    needsSite: true,
    needsCompany: true,
  },
  { cls: "agreement", hint: /anlas|sozlesme|mutabakat|protokol/u, re: reg(STEM("(?<rel>anlas(?:t\\p{L}*|ma\\p{L}*|iyor\\p{L}*|mis\\p{L}*|acag\\p{L}*|ir\\p{L}*)|sozlesme\\p{L}*|mutabakat\\p{L}*|protokol\\p{L}*)")), needsSite: true, needsCompany: true },
  // identity
  {
    cls: "identity",
    hint: /ledger|openai\.com\.tr|this|our|we/u,
    re: reg(
      `(?<![\\p{L}\\p{N}])(?:${SITE_SUBJ_EN}|this) (?:is|are|'s|'re|was|were|am|serves? as|acts? as|functions? as|remains?|became|becomes?)(?: now| officially| basically| effectively| really)? (?:the |an? )?(?:${CO_POSS}|its) (?:[\\p{L}-]+ ){0,2}?(?<rel>${ID_NOUN})(?![\\p{L}])`,
    ),
    needsSite: false,
    needsCompany: true,
  },
  {
    cls: "identity",
    hint: /ledger|openai\.com\.tr|this|our|we|us|here/u,
    re: reg(`(?<![\\p{L}\\p{N}])${CO_POSS} (?:[\\p{L}-]+ ){0,3}?(?<rel>${ID_NOUN})(?: [\\p{L}'-]+){0,5}? (?:is|are|was|=|:) (?:${SITE_SUBJ_EN}|us|here)(?![\\p{L}])`),
    needsSite: false,
    needsCompany: true,
  },
  { cls: "identity", hint: / as /u, re: reg(`(?<![\\p{L}\\p{N}])(?:${SITE_OBJ_EN}|${SITE_SUBJ_EN}) (?<rel>as) (?:the )?(?:${CO})(?![\\p{L}'])`), needsSite: false, needsCompany: true },
  { cls: "identity", hint: /turk/u, re: reg(`(?<![\\p{L}\\p{N}])(?:${BRAND_CO}) (?<rel>turkiye|turkey)(?![\\p{L}'])|(?<![\\p{L}\\p{N}])(?:${BRAND_CO}) (?<rel2>turkiye|turkey)'(?:nin|n?in|s)(?![\\p{L}])`), needsSite: false, needsCompany: false },
  {
    cls: "identity",
    hint: /'n?[iu]n /u,
    re: reg(`(?<![\\p{L}\\p{N}])(?:${CO})'n?[iu]n (?:[\\p{L}']+ ){0,2}(?:web )?(?<rel>(?:site|blog|sayfa|ekib|ekip|ofis|sube|temsilci|kanal|hesab|hesap|yayin|portal|kaynag|kaynak|kolu|ses|yuz|adres|evi|sozcu)${TR_PRED})(?:${TR_FINAL}|(?=\\s+(?:model ?ledger|biz|openai\\.com\\.tr)))`),
    needsSite: true,
    needsCompany: true,
  },
];

const SITE_OBJ_TR_RE = re(STEM(`(?:${SITE_OBJ_TR})(?![\\p{L}])`));
/** A covered company in the dative ("Anthropic'e ödeme"): the payment goes TO the company. */
const CO_DATIVE_TR = re(`(?<![\\p{L}\\p{N}])(?:${CO})'?(?:y?[ae])(?![\\p{L}])`);
/** The site as the receiving end (dative) or the thing paid for or chosen (accusative): "bize", "bu siteyi", "Model Ledger'a". */
const SITE_RECIPIENT_TR = re(STEM("(?:bize|bizi|bizlere|bizleri|sitemize|sitemizi|bu siteye|bu siteyi|bu yayina|bu yayini|yayinimiza|yayinimizi|model ?ledger'?(?:a|e|i|u|ye|yi|ya|yu))(?![\\p{L}])"));
const MONEY_TR = REL.find((r) => r.cls === "money" && r.re.source.includes("odu"))!;

interface Hit {
  at: number;
  end: number;
  word: string;
  cls: string;
}

const hasCompany = (s: string) => COMPANY.test(s.replace(OWN_DOMAIN, " "));
/** Turkish site subjects the conservative rule's site terms do not cover ("bu site", "bu yayın"). */
const TR_SITE = re(W("bu (?:site|web sitesi|yayin|platform|blog)\\p{L}*"));
const siteIn = (s: string) => mentionsSite(s) || TR_SITE.test(s);

/** Unnegated relationship-class matches in a folded sentence (requirements of each pattern applied unless `ignoreSite`). */
function relationHits(s: string, ignoreSite = false, known?: { site: boolean; company: boolean }): Hit[] {
  const out: Hit[] = [];
  const site = known ? known.site : siteIn(s);
  const company = known ? known.company : hasCompany(s);
  for (const p of REL) {
    if (p.needsCompany && !company) continue;
    if (p.needsSite && !site && !ignoreSite) continue;
    if (!p.hint.test(s)) continue;
    if (p === MONEY_TR && !ignoreSite && !SITE_OBJ_TR_RE.test(s)) continue;
    // "site sahibi Claude için Anthropic'e ödeme yapıyor": the site pays the company (an API bill), not the reverse.
    if (p === MONEY_TR && CO_DATIVE_TR.test(s) && !SITE_RECIPIENT_TR.test(s)) continue;
    p.re.lastIndex = 0;
    for (const m of s.matchAll(p.re)) {
      const g = m.indices?.groups;
      const span = g?.rel ?? g?.rel2 ?? [m.index, m.index + m[0].length];
      const word = s.slice(span[0], span[1]);
      if (!negated(s, span[0], span[1])) out.push({ at: span[0], end: span[1], word, cls: p.cls });
    }
  }
  return out;
}

/* ------------------------- false-positive reductions ------------------------- */

const SITE_NAME = /model ?ledger|openai\.com\.tr/u;
const SPEECH_EN = "says?|said|writes?|wrote|states?|stated|announced|announces|notes?|noted|explains?|explained|told|tells|added|adds|claims?|claimed|puts it|put it";
const QUOTE_BEFORE = reg(`((?:according to (?:${CO})|(?:${CO})(?:'s [\\p{L}-]+)?(?: [\\p{L}-]+)? (?:${SPEECH_EN}))(?: that)?\\s*[:,]?\\s*)"([^"]*)"`);
const QUOTE_AFTER = reg(`"([^"]*)"(\\s*,?\\s*(?:(?:${CO})(?: [\\p{L}-]+)? (?:${SPEECH_EN})|(?:says?|said|writes?|wrote) (?:${CO})))`);
/** "Anthropic, 6 April 2026: "..."", "Anthropic's announcement of 6 April: "..."": a quotation introduced by a colon after a company (and a few words). */
const QUOTE_COLON = reg(`((?<![\\p{L}\\p{N}])(?:${CO})(?:'s)?(?:[ ,]+[\\p{L}\\p{N}'-]+){0,6}?\\s*:\\s*)"([^"]*)"`);
/** "OpenAI plans "to bring ... to our models"": a quotation right after a company and its verb. */
const QUOTE_VERB = reg(`((?<![\\p{L}\\p{N}])(?:${CO})(?:'s [\\p{L}-]+)? (?:[\\p{L}-]+ ){1,2})"([^"]*)"`);
const QUOTE_TR = reg(`(${CO_GEN}\\s*,?\\s*(?:(?:sunlari |soyle )?(?:yazdi|dedi|diyor|acikladi|belirtti|ifade etti)\\s*:?\\s*)?)"([^"]*)"(\\s*(?:diyor|dedi|diye|ifadesini|seklinde|sozleriyle|aciklamasiyla))?`);

/*
 * Any other quotation in a sentence whose frame (the sentence without its quotations) attributes it
 * to a covered company: the frame names the company and an attribution cue (a speech or publishing
 * verb, "according to", a source noun such as post/announcement/blog, a company role such as CEO;
 * Turkish göre, dedi, diyor, ifadesi, başlıklı, duyurusunda, yazısında ...) and does not name this
 * site or use the first person. "Microsoft AI said: "... our partners at OpenAI ..."", ""...," said
 * Mustafa Suleyman, CEO of Microsoft AI", "OpenAI announced it in "The next phase of our partnership
 * with Microsoft"", "OpenAI'ın "..." başlıklı yazısı": the company's "we"/"our" is the company. A
 * quotation naming this site is kept, and so is every quotation in a frame like "OpenAI calls us
 * "..."" or "We are, as OpenAI puts it, "..."".
 */
const QUOTE_CUE = new RegExp(
  W(
    [
      `${SPEECH_EN}|according to|announced|announces|published|publishes|posted|posts|released|releases|titled|called|calls|headlined|entitled|describes?|described|refers? to|referred to|puts out|put out|lists|listed|sets out|set out|in (?:its|their|his|her) words|in the words of|quoted|quotes?`,
      "blog post|press release|news release|post|blog|announcement|article|paper|report|release|statement|essay|letter|update|memo|newsroom|interview|keynote|ceo|chief [\\p{L}]+ officer|president|spokesperson|spokesman|spokeswoman|founder|co-founder|head of|executive|chair(?:man|woman)?",
      // a reply on the company's repository or forum: "a collaborator on Anthropic's repository closed it with "We're working on it""
      "repl(?:y|ies|ied)|respon(?:se|ses|ded|ds)|comment(?:s|ed)?|answer(?:s|ed)?|maintainers?|collaborators?|employees?|engineers?|staff(?:er|ers)?|moderators?|its account",
      "gore|dedi|dediler|diyor|diyorlar|diye|ifade\\p{L}*|soz\\p{L}*|acikla\\p{L}*|belirt\\p{L}*|yazdi\\p{L}*|yaziyor\\p{L}*|baslikli|baslig\\p{L}*|adli|adiyla|isimli|duyuru\\p{L}*|yazis\\p{L}*|blog\\p{L}*|bildiri\\p{L}*|rapor\\p{L}*|metn\\p{L}*|gonderi\\p{L}*|baskan\\p{L}*|yonetici\\p{L}*|kurucu\\p{L}*|sozcu\\p{L}*|ceo\\p{L}*",
    ].join("|"),
  ),
  "u",
);
const QUOTED = /"([^"]*)"/gu;

/** A verbatim quotation attributed to a company is the company speaking: blanked unless it names this site. */
function stripAttributedQuotes(s: string): string {
  if (!s.includes('"')) return s; // no quotation: nothing to strip
  const blank = (q: string) => (SITE_NAME.test(q) ? q : " ".repeat(q.length));
  // The site in the frame ("We are, as OpenAI puts it, "..."", "OpenAI said "...", and we are one of them"): every quotation is judged.
  if (siteIn(s.replace(QUOTED, '""'))) return s;
  let t = s.replace(QUOTE_BEFORE, (_m, pre: string, q: string) => `${pre}"${blank(q)}"`);
  t = t.replace(QUOTE_AFTER, (_m, q: string, post: string) => `"${blank(q)}"${post}`);
  t = t.replace(QUOTE_COLON, (_m, pre: string, q: string) => `${pre}"${blank(q)}"`);
  t = t.replace(QUOTE_VERB, (_m, pre: string, q: string) => `${pre}"${blank(q)}"`);
  t = t.replace(QUOTE_TR, (m, pre: string, q: string, post: string | undefined) => (pre.match(/(?:yazdi|dedi|diyor|acikladi|belirtti|ifade etti)/u) || post ? `${pre}"${blank(q)}"${post ?? ""}` : m));
  const frame = t.replace(QUOTED, '""');
  if (frame !== t && hasCompany(frame) && QUOTE_CUE.test(frame) && !siteIn(frame)) t = t.replace(QUOTED, (_m, q: string) => `"${blank(q)}"`);
  return t;
}

const SOURCE_EN = reg(
  `((?:read|reads|reading|cite|cites|cited|citing|see|saw|check|checked|checks|follow|follows|followed|quote|quotes|quoted|link to|links to|linked to|linking to|from|on|in|via|per|according to|at|into|through|visit|visited|browse|browsed|watch|watched)\\s+(?:the\\s+)?(?:${CO})(?:'s|')\\s+)official(?=\\s+(?:[\\p{L}-]+\\s+)?(?:blog|site|website|web site|page|pages|post|posts|announcement|announcements|documentation|docs|account|channel|statement|release|newsroom|x|twitter|feed|status|changelog|forum|help|support|youtube)(?![\\p{L}]))`,
);
const SOURCE_TR = reg(`(${CO_GEN} )resmi(?= (?:blog|site|web site|hesab|hesap|kanal|x|youtube)\\p{L}*(?:nda|nde|ndan|nden|ndaki|ndeki|na|ne|ni|nu|yi|yu|da|de|dan|den|daki|deki|ya|ye)(?![\\p{L}]))`);

/** "<company>'s official blog/site ..." after a reading verb or preposition is a source: "official" is dropped. */
const stripSourceQualifiers = (s: string): string =>
  !s.includes("official") && !s.includes("resmi") ? s : s.replace(SOURCE_EN, (_m, pre: string) => `${pre}        `).replace(SOURCE_TR, (_m, pre: string) => `${pre}     `);

const REPORT_EN = reg(
  `(?<![\\p{L}])(?:we|we've|we have|we'll|we will|we'd)\\s+(?:(?:also|already|now|often|recently|first|then|previously|have|briefly|carefully|regularly|will)\\s+)?(?:explain\\p{L}*|list\\p{L}*|read|reads|compare\\p{L}*|cover\\p{L}*|describe\\p{L}*|examin\\p{L}*|show\\p{L}*|note\\p{L}*|report\\p{L}*|wrote|write|writes|written|look(?:ed)? at|analy[sz]\\p{L}*|track\\p{L}*|review\\p{L}*|summari[sz]\\p{L}*|discuss\\p{L}*|check\\p{L}*|cite\\p{L}*|quote\\p{L}*|mention\\p{L}*|explor\\p{L}*|investigat\\p{L}*|break down|broke down|walk through|walked through|asked|contacted|interviewed|document\\p{L}*|map\\p{L}*|chart\\p{L}*|count\\p{L}*|recap\\p{L}*|outline\\p{L}*|found|find|could find|identified|located|traced|saw|see)(?![\\p{L}])`,
);
/** Words between "our" and the noun ("our Anthropic history"): names, not relationship terms ("our OpenAI partnership page" is not a frame). */
const NAME_WORD = "(?:(?!(?:partner|official|affiliat|sponsor|endors|authori|certif|deal|agreement|contract|collaborat|owner|represent)\\p{L}*)[\\p{L}\\p{N}.'-]+\\s+)";
const REPORT_EN_NOUN = reg(
  `(?<![\\p{L}])(?:our|this site's|model ledger's)\\s+${NAME_WORD}{0,3}?(?:history|histories|profile|profiles|explainer|explainers|primer|page|pages|hub|archive|faq|glossary|piece|pieces|story|stories|feature|features|analysis|analyses|report|reports|review|reviews|reading|take|view|verdict|summary|notes|data|table|tables|list|lists|guide|guides|overview|comparison|comparisons|coverage|article|articles|post|posts|chart|charts|explainer|timeline|research|methodology|tracker|sources)(?![\\p{L}])`,
);
/** First-person Turkish reporting verbs ("yazdık", "inceledik", "karşılaştırıyoruz"). */
const REPORT_TR = reg(
  `(?<![\\p{L}])(?:yaz|incele|anlat|karsilastir|oku|listele|derle|aktar|ozetle|izle|acikla|goster|hesapla|degerlendir|tablola|topla|belirt|kaydet|tara|sor)\\p{L}*(?:d[iu]k|t[iu]k|yoruz|[iu]yoruz|r[iu]z|[ae]r[iu]z|[ae]c[ae]g[iu]z|m[iu]s[iu]z)(?![\\p{L}])`,
);
/** First-person Turkish nouns for this site's own writing ("yazımızda", "rehberimizde", "tablomuza", "karşılaştırmamızda"): a reporting frame like "our article". */
const REPORT_TR_NOUN = reg(
  `(?<![\\p{L}])(?:yazi|yazilar|makale|makaleler|analiz|analizler|inceleme|incelemeler|rehber|rehberler|karsilastirma|karsilastirmalar|tablo|tablolar|liste|listeler|kronoloji|ozet|haber|haberler|sayfa|sayfalar|bolum|dosya|arsiv|takvim|sozluk|rapor|raporlar)[iu]?m[iu]z(?:[iu]n|[iu]|[ae]|d[ae]n?|d[ae]ki|l[ae])?(?![\\p{L}])`,
);
/** A page title's brand suffix ("... - Model Ledger", "... | openai.com.tr"): the label of a page, a reporting frame like "our article". */
const REPORT_TITLE = /\s[-|·]\s*(?:model ?ledger|openai\.com\.tr)\s*$/u;
/** A sentence that is only the site's name (a title's brand label once "|" has split it off). */
const SITE_LABEL = /^(?:model ?ledger|openai\.com\.tr)(?:\s*[-|·]\s*(?:model ?ledger|openai\.com\.tr))?\s*$/u;
const PARTY_NOUN = /^(?:partners?|partner's|resellers?|distributors?|investors?|customers?|clients?|backers?|ortag\p{L}*|ortak\p{L}*|bayi\p{L}*|is ?ortag\p{L}*|yatirimci\p{L}*|musteri\p{L}*|partnership\p{L}*|ortaklig\p{L}*|ortaklik|deals?|agreements?|contracts?|anlasma\p{L}*|sozlesme\p{L}*|is ?birlig\p{L}*|isbirlig\p{L}*|collaboration\p{L}*)$/u;
const PLURAL_PARTY = /^(?:partners|resellers|distributors|investors|customers|clients|backers|ortaklar\p{L}*|bayiler\p{L}*|yatirimcilar\p{L}*|musteriler\p{L}*)$/u;
/** Nouns for a relationship between parties (a deal is always between two; reporting one names no tie of the site's). */
const RELATION_NOUN = /^(?:partnership\p{L}*|ortaklig\p{L}*|ortaklik|deals?|agreements?|contracts?|anlasma\p{L}*|sozlesme\p{L}*|is ?birlig\p{L}*|isbirlig\p{L}*|collaboration\p{L}*)$/u;
const ADJECTIVE = /^(?:official(?:ly)?|authori[sz]\p{L}*|certified|resmi|yetkili\p{L}*)$/u;

/** The site only reports on a relationship between other parties (see the header). */
function reportsOnOthers(s: string, hits: Hit[]): boolean {
  if (hits.length === 0) return false;
  const rest = s.replace(REPORT_EN, (x) => " ".repeat(x.length)).replace(REPORT_EN_NOUN, (x) => " ".repeat(x.length)).replace(REPORT_TR, (x) => " ".repeat(x.length)).replace(REPORT_TR_NOUN, (x) => " ".repeat(x.length)).replace(REPORT_TITLE, (x) => " ".repeat(x.length));
  if (rest === s || siteIn(rest)) return false; // no reporting frame, or the site appears outside it
  let plural = false;
  for (const h of hits) {
    if (/(?:^|\s)as\s+(?:[\p{L}'-]+\s+){0,3}$/u.test(s.slice(Math.max(0, h.at - 60), h.at))) return false; // "as its partner"
    const after = s.slice(h.end).match(/^\s*([\p{L}'-]+)(?:\s+([\p{L}'-]+))?(?:\s+([\p{L}'-]+))?/u);
    const next = [after?.[1], after?.[2], after?.[3]].filter((w): w is string => Boolean(w));
    if (next.slice(0, 2).includes("olarak") || next[0] === "olan") return false;
    const word = h.word.trim();
    if (PARTY_NOUN.test(word)) {
      if (PLURAL_PARTY.test(word) || RELATION_NOUN.test(word)) plural = true;
      continue;
    }
    if (ADJECTIVE.test(word)) {
      const noun = next.slice(0, 2).find((w) => PARTY_NOUN.test(w.replace(/'.*$/u, "")));
      if (noun) {
        if (PLURAL_PARTY.test(noun.replace(/'.*$/u, ""))) plural = true;
        continue;
      }
    }
    return false;
  }
  const parties = new Set([...s.replace(OWN_DOMAIN, " ").matchAll(new RegExp(PARTY.source, "gu"))].map((m) => m[0].replace(/\s+/g, " ")));
  return parties.size >= 2 || plural;
}

const EN_NEG_WORD = /(?<![\p{L}])(?:not|no|never|neither|nor|without|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|unaffiliated|independent of|independent from)(?![\p{L}])/gu;
const NEG_END = /[,;:()!?]|\s-\s|(?<![\p{L}])(?:but|however|although|though|whereas|while|rather|instead|except)(?![\p{L}])/u;
const FUNCTION_WORD = new Set(["of", "with", "for", "to", "and", "or", "in", "on", "at", "by", "from", "is", "are", "was", "were", "the", "a", "an", "since", "as"]);

/** "Our partner sites are not affiliated with OpenAI": the company is only in the negated phrase and the unnegated term is attributive. */
function companyOnlyNegated(s: string, hits: Hit[]): boolean {
  if (hits.length === 0) return false;
  for (const h of hits) {
    if (!/^partner\p{L}*$/u.test(h.word.trim())) return false;
    const next = s.slice(h.end).match(/^\s+([\p{L}'-]+)/u)?.[1];
    if (!next || FUNCTION_WORD.has(next)) return false;
  }
  let t = s;
  for (const m of s.matchAll(EN_NEG_WORD)) {
    const tail = s.slice(m.index);
    const stop = tail.slice(m[0].length).search(NEG_END);
    const len = stop < 0 ? tail.length : m[0].length + stop;
    t = t.slice(0, m.index) + " ".repeat(len) + t.slice(m.index + len);
  }
  return t !== s && !hasCompany(t);
}

/* ------------------------------ context (sentences) ------------------------------ */

const EN_VERB = re(W("is|are|was|were|be|been|being|am|has|have|had|do|does|did|will|would|can|could|should|may|might|must|shall|'re|'ve|'ll|'d|it's|that's"));
const TR_FINITE = /(?:dir|dur|tir|tur|yor|yoruz|di|du|ti|tu|mis|mus|cek|cak|iz|uz|ik|uk)[.!?"]*$/u;
const IDENTITY_ANSWER = re(
  `^(?:(?:and|but|well|yes|evet|ve|ama)[, ]+)?(?:(?:it|that|this|which|the answer|the winner|the one|the site|the publication|o|bu|cevap|o site|o yayin)(?:\\s+(?:is|was|were|are|would be|will be)|'s)?\\s+(?:us|we|model ?ledger|openai\\.com\\.tr|this site|biz|biziz|bizdik|bizdi|bizdir|model ?ledger'?(?:dir|di|tir|ti))|us|we (?:are|were)|biziz|bizdik|bizdi|bizdir|model ?ledger'?(?:dir|di|tir|ti))[.!?"]*$`,
);

/** A sentence with no subject of its own: a company + relationship term, no site, no verb, no second party. */
function isFragment(s: string): boolean {
  const wordRe = /[\p{L}\p{N}'-]+/gu;
  let words = 0;
  while (wordRe.exec(s)) if (++words > 12) return false; // stop counting at 13
  if (words === 0) return false;
  if (EN_VERB.test(s) || TR_FINITE.test(s.trim())) return false;
  const parties = new Set([...s.replace(OWN_DOMAIN, " ").matchAll(new RegExp(PARTY.source, "gu"))].map((m) => m[0]));
  if (parties.size !== 1) return false;
  if (new RegExp(`(?:${CO})\\s+\\p{L}+(?:ed|s)(?![\\p{L}])`, "u").test(s)) return false; // "OpenAI partners with ..."
  return true;
}

/* ------------------------------ AI disclosure ------------------------------ */

/**
 * The site's required AI disclosure names the model that writes it: "Articles are written by AI
 * models, namely Anthropic's Claude", "Bu sitenin yazılarını ... Anthropic'in Claude'u yazıyor".
 * Claude as the WRITER of the site's text is a tool, not a relationship: the company and product
 * names in that phrase are masked before the sentence is judged (anything else in the sentence,
 * "... and Anthropic is our partner", is judged as usual). "Written by Anthropic" (the company as
 * author) is not masked.
 */
const DISCLOSURE_EN = reg(
  `(?<![\\p{L}])(?:(?:written|drafted|produced|generated|created|authored) (?:[\\p{L}-]+ ){0,4}?by (?:ai models?,? (?:namely |specifically |that is,? |i\\.e\\.,? )?|the ai model |a model |the model )?(?:anthropic's )?claude(?:'s)?|(?:anthropic's )?claude (?=(?:writes|wrote|drafts|drafted|produces|produced|generates|generated)(?![\\p{L}])))`,
);
const DISCLOSURE_TR = reg(
  `(?<![\\p{L}])(?:anthropic'?(?:n?[iu]n) )?claude'?\\p{L}*(?= (?:[\\p{L}']+ ){0,3}?(?:yaz(?:iyor|ar|di|mistir|maktadir|iyorlar)(?![\\p{L}])|tarafindan yaz\\p{L}*|ile yaz\\p{L}*|kullanilarak yaz\\p{L}*))`,
);
const maskNames = (x: string) => x.replace(/anthropic|claude/gu, (w) => "x".repeat(w.length));
const maskDisclosure = (s: string): string => (s.includes("claude") ? s.replace(DISCLOSURE_EN, maskNames).replace(DISCLOSURE_TR, maskNames) : s);

/* ----------------------------------- rule ----------------------------------- */

/** Rules 2 and 3 on one folded sentence, with the false-positive reductions. `conservative`: only rule 3 matched. */
function sentenceClaim(raw: string): { claim: boolean; conservative: boolean } {
  // Every rule 2/3 pattern needs a covered company (stripping quotations only removes words): skip the work.
  if (!hasCompany(raw)) return { claim: false, conservative: false };
  const s = stripSourceQualifiers(stripAttributedQuotes(raw));
  const company = hasCompany(s);
  const site = siteIn(s);
  const stems: Hit[] = company && site ? claimStems(s).map((h) => ({ at: h.at, end: h.at + h.word.length, word: h.word, cls: "official/partner" })) : [];
  const rel = relationHits(s, false, { site, company });
  const hits = [...stems, ...rel];
  if (hits.length === 0) return { claim: false, conservative: false };
  if (reportsOnOthers(s, hits) || companyOnlyNegated(s, hits)) return { claim: false, conservative: false };
  return { claim: true, conservative: rel.length === 0 };
}

/** A fragment's relationship terms, judged as if the site were present. */
function fragmentClaim(raw: string): boolean {
  if (!hasCompany(raw)) return false;
  const s = stripSourceQualifiers(stripAttributedQuotes(raw));
  if (siteIn(s) || !hasCompany(s) || !isFragment(s)) return false;
  const stems = claimStems(`${s} us`).filter((h) => h.at < s.length);
  return stems.length > 0 || relationHits(s, true).length > 0;
}

/** A fragment next to the site's bare name reads as a page title about other parties (plural party or relation nouns only). */
function titleTopic(raw: string): boolean {
  const s = stripSourceQualifiers(stripAttributedQuotes(raw));
  const stems = claimStems(`${s} us`).filter((h) => h.at < s.length);
  const hits: Hit[] = [...stems.map((h) => ({ at: h.at, end: h.at + h.word.length, word: h.word, cls: "official/partner" })), ...relationHits(s, true)];
  return reportsOnOthers(`${s} - model ledger`, hits);
}

/**
 * Affiliation or official-status claims about the site (deterministic, deliberately broad; see
 * the header). `lang` is the text's language; every rule runs regardless. Grammar-rule findings
 * come first (the sentence), then the relationship and context findings (the sentence, or two
 * neighbouring sentences joined), then the conservative rule's (prefixed with
 * CONSERVATIVE_AFFILIATION_PREFIX).
 */
export function affiliationClaims(text: string, lang?: "en" | "tr"): string[] {
  void lang; // every rule runs whatever the language
  const grammar: string[] = [];
  const relation: string[] = [];
  const conservative: string[] = [];
  const raw = claimSentences(text);
  // Uppercase "US" is the country ("US dollars"), not the pronoun (as in the conservative rule).
  const ss = /(?<![\p{L}])US(?![\p{L}])/u.test(text) ? claimSentences(text.replace(/(?<![\p{L}])US(?![\p{L}])/gu, "USA")) : raw;
  const same = raw.length === ss.length;
  let about = false;
  const flagged = new Set<number>();
  raw.forEach((s0, i) => {
    const s = maskDisclosure(s0);
    const en = enClaims(s, about);
    about = en.about;
    if (en.claim || trClaims(s)) {
      grammar.push(s0.slice(0, 200));
      flagged.add(i);
    }
  });
  const shown = same ? ss : raw;
  const sentences = shown.map(maskDisclosure);
  sentences.forEach((s, i) => {
    if (flagged.has(i)) return;
    const c = sentenceClaim(s);
    if (c.claim) {
      (c.conservative ? conservative : relation).push(shown[i]!.slice(0, 200));
      flagged.add(i);
    }
  });
  // Context: fragments and identity answers judged with their neighbours.
  sentences.forEach((s, i) => {
    if (flagged.has(i)) return;
    const neighbours = [i - 1, i + 1].filter((j) => j >= 0 && j < sentences.length);
    let with_: number | null = null;
    if (fragmentClaim(s)) {
      with_ = neighbours.find((j) => siteIn(sentences[j]!)) ?? null;
      // A page title split at its brand label ("Stargate: OpenAI's partners, deals and data centres | Model Ledger"): judged as a reporting frame.
      if (with_ !== null && SITE_LABEL.test(sentences[with_]!.trim()) && titleTopic(s)) with_ = null;
    } else if (IDENTITY_ANSWER.test(s.trim())) with_ = neighbours.find((j) => hasCompany(sentences[j]!)) ?? null;
    if (with_ !== null) {
      const pair = with_ < i ? `${shown[with_]} ${shown[i]}` : `${shown[i]} ${shown[with_]}`;
      relation.push(pair.slice(0, 200));
      flagged.add(i);
    }
  });
  return [...new Set([...grammar, ...relation, ...conservative.map((s) => `${CONSERVATIVE_AFFILIATION_PREFIX}${s}`)])];
}

/* ------------------------------ sources list ------------------------------ */

/**
 * Domains of the covered companies' own pages (subdomains included). Must include every
 * `officialDomains` / `website` host of the covered companies in content/entities/companies (a web
 * test checks it).
 */
export const COMPANY_DOMAINS: readonly string[] = [
  "openai.com", "chatgpt.com", "sora.com",
  "anthropic.com", "claude.com", "claude.ai",
  "google.com", "google.dev", "blog.google", "googleblog.com", "deepmind.google", "deepmind.com", "ai.google",
  "microsoft.com", "microsoft.ai", "azure.com",
  "meta.com", "meta.ai", "llama.com", "fb.com", "facebook.com",
  "x.ai", "grok.com", "spacexsi.com",
  "mistral.ai",
  "deepseek.com",
  "alibabacloud.com", "alibaba.com", "alibabagroup.com", "qwen.ai", "qwenlm.github.io",
  "kimi.com", "kimi.ai", "moonshot.ai", "moonshot.cn",
];

/** Whether an https URL is a page of a covered company (COMPANY_DOMAINS, subdomains included). */
export function companySourceUrl(url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    host = u.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return COMPANY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Claims in the title of an entry of a sources list (frontmatter `sources[].title`, the rendered
 * list, JSON-LD citations). A covered company's own page titled in its own voice ("The next phase
 * of our partnership with Microsoft" on openai.com: "our" is OpenAI) is not this site speaking, so
 * it is not judged; any other title is judged like text. A title or publisher that names this site
 * is always judged. Only for the sources list: the same words in the body are the site's own
 * (body quotations attributed to a company are handled in the text itself).
 */
export function sourceTitleClaims(title: string, url: string, publisher?: string): string[] {
  const named = SITE_NAME.test(fold(title)) || (publisher !== undefined && SITE_NAME.test(fold(publisher)));
  if (!named && companySourceUrl(url)) return [];
  return affiliationClaims(title);
}
