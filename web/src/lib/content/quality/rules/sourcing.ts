import type { Model } from "../../schemas";
import { findMentions, mentionKey, type Mention } from "../entity-index";
import { hostOf, isOfficialUrl, normaliseUrl } from "../domains";
import { DAY, DATA, compilePatterns, dayMs, extractMoney, foldAligned, patternRe, splitSentences, matchAll, type Money } from "../text";
import type { PostCtx } from "../types";

const fmt = (n: number) => String(Number(n.toFixed(6)));

/** Rule family 3: sourcing (distinct URLs, official sources, retrieval dates, prices vs entity data, hedged figures). */
export function sourcingRules(ctx: PostCtx): void {
  const { post, world, cfg, report } = ctx;

  const seen = new Map<string, number>();
  post.sources.forEach((s, i) => {
    const key = normaliseUrl(s.url);
    const prev = seen.get(key);
    if (prev !== undefined) {
      report({
        ruleId: "sourcing/duplicate-url",
        severity: "error",
        field: `sources.${i}.url`,
        message: `source ${i + 1} repeats the URL of source ${prev + 1} (${s.url})`,
        hint: "Sources must be distinct pages. Replace it with a different primary page that backs a different claim, or delete it.",
      });
    } else seen.set(key, i);
  });

  for (const id of post.companies) {
    const company = world.companyById.get(id);
    if (!company) continue;
    if (!post.sources.some((s) => isOfficialUrl(company, s.url))) {
      report({
        ruleId: "sourcing/official-source-missing",
        severity: "warning",
        field: "sources",
        message: `no source is on ${company.name}'s official domain(s) (${(company.officialDomains ?? [hostOf(company.website)?.replace(/^www\./, "") ?? company.website]).join(", ")})`,
        hint: `Cite ${company.name}'s own pricing, model or docs page as a primary source. Figures about a company must come from that company's pages.`,
      });
    }
  }

  const updated = dayMs(post.updatedAt);
  post.sources.forEach((s, i) => {
    const retrieved = dayMs(s.retrievedAt);
    if (retrieved > updated) {
      report({
        ruleId: "sourcing/retrieved-after-updated",
        severity: "error",
        field: `sources.${i}.retrievedAt`,
        message: `retrievedAt ${s.retrievedAt} is after the post's updatedAt ${post.updatedAt}`,
        hint: "A source cannot be read after the post was last updated. Fix the date, or set updatedAt to the date you actually re-checked the sources.",
      });
    } else if ((updated - retrieved) / DAY > cfg.sourcing.maxRetrievalAgeDays) {
      report({
        ruleId: "sourcing/retrieved-stale",
        severity: "warning",
        field: `sources.${i}.retrievedAt`,
        message: `source "${s.title}" was retrieved ${Math.round((updated - retrieved) / DAY)} days before updatedAt (limit ${cfg.sourcing.maxRetrievalAgeDays})`,
        hint: "Re-read the page, confirm the figures still hold, and update retrievedAt. Do not change the date without re-reading.",
      });
    }
  });

  checkPrices(ctx);
  checkHedgedFigures(ctx);
}

/* ------------------------------ price vs entity ----------------------------- */

interface PriceUnit {
  text: string;
  line: number;
  /** Table row: the cells and the header, so qualifiers in the column header are honoured. */
  cells?: string[];
  header?: string[];
}

function priceUnits(ctx: PostCtx): PriceUnit[] {
  const { a, post } = ctx;
  const out: PriceUnit[] = [];
  // Frontmatter is public too (description, summary), so it is checked like body text.
  out.push({ text: post.description, line: 0 });
  post.summary.forEach((s) => out.push({ text: s, line: 0 }));
  for (const b of a.blocks) {
    if (b.kind === "tableRow" && b.cells) {
      const table = a.tables.find((t) => t.rows.some((r) => r.join(" | ") === b.text));
      out.push({ text: b.text, line: b.line, cells: b.cells, header: table?.header });
    } else if (b.kind !== "heading") {
      for (const s of splitSentences(b.text)) out.push({ text: s.text, line: b.line });
    }
  }
  return out;
}

/**
 * Amounts that can be a per-token price: not a scaled amount ("$13 billion", "$250B", "13 milyar
 * dolar" are investment or revenue figures, never a price per million tokens).
 */
const perTokenMoney = (text: string): Money[] => extractMoney(text).filter((m) => m.scale === 1);

function pairsOf(money: Money[], text: string): [Money, Money][] {
  const pairs: [Money, Money][] = [];
  for (let i = 0; i + 1 < money.length; i++) {
    if (/^\s*\/\s*$/.test(text.slice(money[i]!.end, money[i + 1]!.index))) {
      pairs.push([money[i]!, money[i + 1]!]);
      i++;
    }
  }
  return pairs;
}

/**
 * The model a price at `index` belongs to: the closest mention before it, or one right after it
 * ("$1 / $5 (Terra)", "2 $ / 8 $ ile Orbit 2"). A mention is never taken across a clause break:
 * "Orbit 2 için 2 $ / 8 $; Orbit 2 Mini için ..." keeps the first pair with Orbit 2, and in
 * "$2 / $8 for Orbit 2; $0.25 / $1 for Orbit 2 Mini" the second pair belongs to the mention after it.
 */
function ownerOf(mentions: Mention[], index: number, end: number, text: string): Mention | undefined {
  let before: Mention | undefined;
  let after: Mention | undefined;
  for (const m of mentions) {
    if (m.end <= index) before = m;
    else if (m.index >= end && !after) after = m;
  }
  const gapBefore = before ? index - before.end : Infinity;
  const gapAfter = after ? after.index - end : Infinity;
  const afterOk = !!after && gapAfter <= 15 && !/[;,:.!?\n]/.test(text.slice(end, after.index));
  const beforeBroken = !!before && /;|[.!?]\s|\n/.test(text.slice(before.end, index));
  if (afterOk && (!before || beforeBroken || gapAfter < gapBefore)) return after;
  return before;
}

/**
 * A price pair with a label of its own right before it: "above 272K tokens: $0.20 / $0.75", "batch:
 * $0.05 / $0.25", "(fast: $0.30 / $1.50)", "from 1 January 2027: ...". The label is at most six words
 * after the previous separator (";", "|", "(", ",", a sentence end) and names no model. Such a pair is a
 * second tier when the same row or sentence also gives the model's standard price (checkPrices).
 */
function labelledAt(text: string, index: number, mentions: Mention[]): boolean {
  const from = Math.max(0, index - 80);
  const m = /(?:^|[;|(\[,]|[.!?]\s)\s*([^;|()[\]:.!?]*\p{L}[^;|()[\]:.!?]*):\s*$/u.exec(text.slice(from, index));
  if (!m) return false;
  const label = m[1]!.trim();
  if (label.split(/\s+/).length > 6) return false;
  const start = from + m.index + m[0].indexOf(m[1]!);
  return !mentions.some((x) => x.index < index && x.end > start);
}

function priceSets(model: Model): { input: number; output: number }[] {
  const sets = model.pricing ? [{ input: model.pricing.inputPerMTok, output: model.pricing.outputPerMTok }] : [];
  for (const h of model.priceHistory) sets.push({ input: h.inputPerMTok, output: h.outputPerMTok });
  return sets;
}

/* ------------------------------ price qualifiers ----------------------------- */

/*
 * When is a price NOT the model's standard price? Only when a qualifier attaches to it:
 *
 * Prose. The price's scope is its own clause: back from the price to the nearest clause break,
 * forward to the next one. Clause breaks: ";", a sentence end, a line break, a contrastive word with
 * or without a comma ("but", "while", "ama", "fakat"), a comma followed by a coordinating
 * conjunction (", and", ", ve"), the end of the previous price pair, and a plain comma that
 * separates two clauses. A plain comma does NOT break the scope when the words after it up to the
 * price name no model (the price continues the earlier clause: "40% lower in the 8-hour window, at
 * $4.80 / $24"), or when the words before it are a fronted adverbial phrase (English: starting with
 * a preposition or a figure, "At 30% below Standard, X costs ..."; Turkish: not ending in a finite
 * verb). Forward, the scope ends at the first comma, ";", sentence end, conjunction or next price.
 *
 * Tables. The scope is the cell; then the column header.
 *
 * Inside the scope, a specific tier term (batch, cached, long context, 2-hour window, 30% below,
 * Standard x 0.70, ...) qualifies the price unless it is negated ("without batch", "indirimsiz").
 * A broad word (from, up to, previously, instead of, 'dan) qualifies only right next to the price:
 * among the three words before it (never across the model's name) or the two words after it; a
 * header's broad words never qualify a column. A standard label ("standard", "standart fiyatla",
 * "regular input") that is at least as close to the price as the nearest qualifier makes the price
 * standard again: it is always checked.
 */

interface Span {
  start: number;
  end: number;
}

type Attachment = "tier" | "standard" | null;

interface QualifierSet {
  tier: RegExp;
  adjacent: RegExp;
  standard: RegExp;
  negBefore: RegExp[];
  negAfter: RegExp[];
  hardBreak: RegExp;
  forwardBreak: RegExp;
  fronted: (pre: string) => boolean;
  inputHeader: RegExp;
  outputHeader: RegExp;
}

const QSETS = new Map<string, QualifierSet>();

function qualifierSet(lang: "en" | "tr"): QualifierSet {
  const hit = QSETS.get(lang);
  if (hit) return hit;
  const d = DATA[lang];
  const W0 = "(?<![\\p{L}\\p{N}])";
  const W1 = "(?![\\p{L}\\p{N}])";
  const contrast = `${W0}(?:${d.clauseContrast.join("|")})${W1}`;
  const commaConj = `,\\s*(?:${d.clauseCommaConjunctions.join("|")})${W1}`;
  const opener = d.frontedOpeners?.length ? new RegExp(`^[\\s*_"“'(]*(?:${d.frontedOpeners.join("|")})(?![\\p{L}])`, "u") : null;
  const verbEnd = d.finiteVerbEndings?.length ? new RegExp(`(?:${d.finiteVerbEndings.join("|")})[^\\p{L}]*$`, "u") : null;
  const set: QualifierSet = {
    tier: compilePatterns(d.tierQualifiers),
    adjacent: compilePatterns(d.adjacentQualifiers),
    standard: compilePatterns(d.standardLabels),
    negBefore: d.tierNegationBefore.map((p) => new RegExp(p, "u")),
    negAfter: d.tierNegationAfter.map((p) => new RegExp(p, "u")),
    hardBreak: new RegExp(`[;\\n]|[.!?]\\s|${commaConj}|${contrast}`, "gu"),
    forwardBreak: new RegExp(`,(?!\\d)|[;\\n]|[.!?](?:\\s|$)|${W0}(?:${[...d.clauseContrast, ...d.clauseCommaConjunctions].join("|")})${W1}`, "u"),
    fronted: (pre) => {
      if (opener) return opener.test(pre);
      if (verbEnd) return !verbEnd.test(pre.trimEnd());
      return false;
    },
    inputHeader: new RegExp(`${W0}(?:${d.inputWords.join("|")})${W1}`, "u"),
    outputHeader: new RegExp(`${W0}(?:${d.outputWords.join("|")})${W1}`, "u"),
  };
  QSETS.set(lang, set);
  return set;
}

/** A text in its lowercase forms (Turkish: Turkish-locale and plain), all index-aligned with the original. */
class Folded {
  readonly forms: string[];
  constructor(
    readonly text: string,
    lang: "en" | "tr",
  ) {
    const own = foldAligned(text, lang);
    this.forms = lang === "tr" ? [own, foldAligned(text, "en")] : [own];
  }
  get main(): string {
    return this.forms[0]!;
  }
  /** Hits per regex: a unit's prices all ask for the same qualifier hits. */
  private readonly memo = new Map<RegExp, Span[]>();
  hits(re: RegExp): Span[] {
    let hit = this.memo.get(re);
    if (!hit) {
      hit = this.compute(re);
      this.memo.set(re, hit);
    }
    return hit;
  }
  private compute(re: RegExp): Span[] {
    const seen = new Set<string>();
    const out: Span[] = [];
    for (const f of this.forms) {
      for (const m of matchAll(re, f)) {
        const key = `${m.index}:${m.text.length}`;
        if (seen.has(key) || m.text.length === 0) continue;
        seen.add(key);
        out.push({ start: m.index, end: m.index + m.text.length });
      }
    }
    return out;
  }
}

function negated(q: QualifierSet, f: Folded, h: Span): boolean {
  return f.forms.some((form) => {
    const before = form.slice(Math.max(0, h.start - 30), h.start);
    const after = form.slice(h.end, h.end + 40);
    return q.negBefore.some((re) => re.test(before)) || q.negAfter.some((re) => re.test(after));
  });
}

/** Start of the window of "adjacent" words before `p`: at most three words back, never before `floor`. */
function adjacentStart(text: string, p: number, floor: number): number {
  const words = [...text.slice(floor, p).matchAll(/[\p{L}\p{N}]+/gu)];
  const w = words.length >= 3 ? words[words.length - 3]! : words[0];
  return w ? floor + w.index! : p;
}

/** End of the window of "adjacent" words after `p`: at most two words on, never after `ceil`. */
function adjacentEnd(text: string, p: number, ceil: number): number {
  const words = [...text.slice(p, ceil).matchAll(/[\p{L}\p{N}]+/gu)].slice(0, 2);
  const w = words[words.length - 1];
  return w ? p + w.index! + w[0].length : p;
}

/* ------------------------------ scheduled prices ------------------------------ */

const EN_MONTHS = ["jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "june?", "july?", "aug(?:ust)?", "sep(?:t(?:ember)?)?", "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?"];
const TR_MONTHS = ["ocak", "şubat", "mart", "nisan", "mayıs", "haziran", "temmuz", "ağustos", "eylül", "ekim", "kasım", "aralık"];
const monthNo = (word: string, lang: "en" | "tr"): number => {
  const list = lang === "en" ? EN_MONTHS : TR_MONTHS;
  const w = word.replace(/['’].*$/u, "");
  return list.findIndex((m) => new RegExp(`^(?:${m})\\p{L}*$`, "u").test(w)) + 1;
};

const SCHEDULE_RE: Record<"en" | "tr", RegExp[]> = (() => {
  const enM = `(?<m>${EN_MONTHS.join("|")})\\.?`;
  const enLead = "(?<![\\p{L}])(?:from|starting(?: on| in| from)?|beginning(?: on| in)?|effective(?: from| on| as of)?|as of|as from|on and after|commencing(?: on)?)\\s+(?:the\\s+)?";
  const trM = `(?<m>${TR_MONTHS.join("|")})`;
  const trTail = "(?:['’]?[dt][ae]n (?:itibaren|başlayarak)|\\s+itibar[ıi]y?(?:la|le)|['’]?[dt][ae] yürürlüğe gir(?:ecek|ecektir|iyor|mesi)\\p{L}*)(?![\\p{L}])";
  return {
    en: [
      new RegExp(`${enLead}${enM} (?<d>\\d{1,2})(?:st|nd|rd|th)?,? (?<y>\\d{4})`, "gu"),
      new RegExp(`${enLead}(?<d>\\d{1,2})(?:st|nd|rd|th)? ${enM},? (?<y>\\d{4})`, "gu"),
      new RegExp(`${enLead}${enM},? (?<y>\\d{4})`, "gu"),
      new RegExp(`${enLead}(?<y>\\d{4})-(?<mm>\\d{2})-(?<d>\\d{2})`, "gu"),
      new RegExp(`${enLead}(?<y>\\d{4})(?![\\d-])`, "gu"),
    ],
    tr: [
      new RegExp(`(?<![\\p{L}\\p{N}])(?:(?<d>\\d{1,2}) )?${trM} (?<y>\\d{4})${trTail}`, "gu"),
      new RegExp(`(?<![\\p{L}\\p{N}.-])(?<y>\\d{4})${trTail}`, "gu"),
    ],
  };
})();

/**
 * Phrases that schedule a price for a date after the post's `updatedAt` ("from 1 January 2027",
 * "effective January 1, 2027", "as of January 2027", "starting in 2027"; "2027'den itibaren",
 * "1 Ocak 2027 itibarıyla", "1 Ocak 2027'de yürürlüğe girecek"). Such a price is not the model's
 * current one, wherever the phrase sits in the price's clause. A date on or before `updatedAt`
 * ("as of December 2026") states the current price and does not qualify it.
 */
function scheduledSpans(f: Folded, lang: "en" | "tr", after: string): Span[] {
  const out: Span[] = [];
  for (const re of SCHEDULE_RE[lang]) {
    re.lastIndex = 0;
    for (const m of f.main.matchAll(re)) {
      const g = m.groups!;
      const month = g.mm ? Number(g.mm) : g.m ? monthNo(g.m, lang) : 1;
      if (month < 1) continue;
      const day = `${g.y}-${String(month).padStart(2, "0")}-${String(g.d ? Number(g.d) : 1).padStart(2, "0")}`;
      if (day > after) out.push({ start: m.index!, end: m.index! + m[0].length });
    }
  }
  return out;
}

/**
 * What attaches to the price `price` inside `scope`: a tier qualifier, a standard label (whichever is
 * closer; a tie goes to the standard label), or nothing. `adj` bounds the adjacent-word window.
 * `scheduled`: spans that schedule a future price (scheduledSpans), qualifiers like a tier term.
 */
function attachment(q: QualifierSet, f: Folded, price: Span, scope: Span, adj: Span | null, scheduled: Span[] = []): Attachment {
  const outside = (h: Span) => h.start >= scope.start && h.end <= scope.end && (h.end <= price.start || h.start >= price.end);
  const dist = (h: Span) => (h.end <= price.start ? price.start - h.end : h.start - price.end);
  let tier = Infinity;
  for (const h of f.hits(q.tier)) if (outside(h) && !negated(q, f, h)) tier = Math.min(tier, dist(h));
  for (const h of scheduled) if (outside(h)) tier = Math.min(tier, dist(h));
  if (adj) {
    for (const h of f.hits(q.adjacent)) {
      if (!outside(h)) continue;
      if ((h.start >= adj.start && h.end <= price.start) || (h.start >= price.end && h.end <= adj.end)) tier = Math.min(tier, dist(h));
    }
  }
  let standard = Infinity;
  for (const h of f.hits(q.standard)) if (outside(h)) standard = Math.min(standard, dist(h));
  if (standard !== Infinity && standard <= tier) return "standard";
  return tier !== Infinity ? "tier" : null;
}

/** Column header: a standard label wins; otherwise a (non-negated) specific tier term. Broad words never count. */
const HEADER_ATTACHMENT = new Map<string, Attachment>();
function headerAttachment(q: QualifierSet, header: string, lang: "en" | "tr"): Attachment {
  if (!header) return null;
  const key = `${lang}\u0000${header}`;
  if (HEADER_ATTACHMENT.has(key)) return HEADER_ATTACHMENT.get(key)!;
  const f = new Folded(header, lang);
  const att: Attachment = f.hits(q.standard).length ? "standard" : f.hits(q.tier).some((h) => !negated(q, f, h)) ? "tier" : null;
  HEADER_ATTACHMENT.set(key, att);
  return att;
}

/** Where the clause holding the price at `p` starts (prose). */
function clauseStart(q: QualifierSet, f: Folded, p: number, floor: number, mentions: Mention[]): number {
  let s = floor;
  q.hardBreak.lastIndex = 0;
  for (const m of f.main.slice(floor, p).matchAll(q.hardBreak)) s = Math.max(s, floor + m.index + m[0].length);
  const commas: number[] = [];
  for (let i = s; i < p; i++) {
    if (f.main[i] === "," && !(/\d/.test(f.main[i - 1] ?? "") && /\d/.test(f.main[i + 1] ?? ""))) commas.push(i);
  }
  for (const c of commas.reverse()) {
    const subjectAfter = mentions.some((m) => m.index > c && m.index < p);
    if (!subjectAfter || q.fronted(f.main.slice(s, c))) continue;
    return c + 1;
  }
  return s;
}

/** Where the clause holding the price ending at `p` ends (prose): the next break or the next price. */
function clauseEnd(q: QualifierSet, f: Folded, p: number, ceil: number): number {
  const rest = f.main.slice(p, ceil);
  const m = q.forwardBreak.exec(rest);
  return m ? p + m.index : ceil;
}

function pricingText(m: Model): string {
  const p = m.pricing;
  return p ? `$${fmt(p.inputPerMTok)} input / $${fmt(p.outputPerMTok)} output per 1M tokens, as of ${p.asOf}` : "no pricing";
}

function checkPrices(ctx: PostCtx): void {
  const { post, world, cfg, report } = ctx;
  const lang = post.lang;
  const data = DATA[lang];
  const q = qualifierSet(lang);
  const tol = cfg.sourcing.priceTolerance;
  const close = (x: number, y: number) => Math.abs(x - y) <= tol;
  // A price scheduled for a later date than the post's last update is not the current price.
  const after = post.updatedAt.slice(0, 10);

  const contradict = (models: Model[], text: string, what: string, line: number) => {
    if (models.length > 1) {
      const list = models.map((m) => `"${m.name}" (${world.fileOfModel(m.id)}: ${pricingText(m)})`).join(", ");
      report({
        ruleId: "sourcing/price-contradiction",
        severity: "error",
        line: line || undefined,
        field: line ? "body" : undefined,
        message: `${what} matches none of the models this post lists under that name: ${list}; text: "${text.trim().slice(0, 120)}"`,
        hint:
          "Use the full model name so the price belongs to one model, and make it match that model's entity file. If the post is right and " +
          "the entity is stale, first update the entity's pricing and asOf from the official page, then keep the post. Never leave the two disagreeing.",
      });
      return;
    }
    const model = models[0]!;
    const p = model.pricing;
    report({
      ruleId: "sourcing/price-contradiction",
      severity: "error",
      line: line || undefined,
      field: line ? "body" : undefined,
      message:
        `${what} for "${model.name}" contradicts ${world.fileOfModel(model.id)}` +
        (p ? ` (pricing: $${fmt(p.inputPerMTok)} input / $${fmt(p.outputPerMTok)} output per 1M tokens, as of ${p.asOf})` : "") +
        `; text: "${text.trim().slice(0, 120)}"`,
      hint:
        `Make the post match the entity file${p ? ` (sourced from ${p.sourceUrl})` : ""}. If the post is right and the entity is stale, ` +
        "first update the entity's pricing and asOf from the official page, then keep the post. Never leave the two disagreeing.",
    });
  };

  const seenKeys = new Set<string>();
  /** The models a mention stands for, when all of them are tracked with a price (else the price is not checked). */
  const pricedModels = (owner: Mention): Model[] | null => {
    // A shared short form ("Astra") that the post's models do not resolve has no candidates and is not checked.
    const models = owner.candidates.map((c) => world.modelById.get(c.id)).filter((m): m is Model => !!m?.pricing);
    return models.length === 0 || models.length !== owner.candidates.length ? null : models;
  };
  // With several listed candidates the price is fine when it matches any of them.
  const matches = (models: Model[], found: { input?: number; output?: number }) =>
    models.some((model) =>
      priceSets(model).some((s) => (found.input === undefined || close(found.input, s.input)) && (found.output === undefined || close(found.output, s.output))),
    );
  /** A labelled pair next to a pair that matches the same model's price: a second tier (labelledAt). */
  const secondTier = (owner: Mention | undefined, labelled: boolean, others: { owner: Mention | undefined; input: number; output: number }[]) => {
    if (!owner || !labelled) return false;
    const models = pricedModels(owner);
    return !!models && others.some((o) => o.owner && mentionKey(o.owner) === mentionKey(owner) && matches(models, o));
  };
  const check = (unit: PriceUnit, owner: Mention | undefined, found: { input?: number; output?: number }, shown: string, att: Attachment) => {
    if (!owner || att === "tier") return;
    const models = pricedModels(owner);
    if (!models) return;
    if (matches(models, found)) return;
    const key = `${models.map((m) => m.id).join("+")}|${shown}|${unit.line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    contradict(models, unit.text, shown, unit.line);
  };

  const perThousand = /(?:1k|1[.,]000|thousand|bin)(?![\d.,])/u;
  const dirs = `(${[...data.inputWords, ...data.outputWords].join("|")})`;
  const isInput = new RegExp(`^(?:${data.inputWords.join("|")})$`, "iu");
  const afterRe = new RegExp(`^\\s*(?:(?:${data.perMillion.join("|")})\\s*(?:tokens?\\s*)?)?(?:(?:for|of|on)\\s+)?${dirs}(?![\\p{L}])`, "iu");
  // "input price is $2", "output is $8", "girdi fiyatı 2 $". Not "800 output tokens costs $0.0124": that is a total.
  const beforeRe = new RegExp(`${dirs}(?:\\s+(?:price|rate|cost|fiyatı|ücreti)(?:\\s*(?:is|are|at|of|:|ise))?|\\s*(?:is|are|at|:)|(?:\\s+(?:tokeni|tokenleri|tokenları|tokenlar|token))?\\s+(?:için|başına|bazında)(?:\\s+milyon\\s+başına)?)\\s*(?:only |just |about |yalnızca |sadece )?$`, "iu");

  for (const unit of priceUnits(ctx)) {
    // Unresolved shared short forms are kept: they still mark where a model is named, so a price next to one
    // is not handed to a different model in the sentence.
    const mentions = findMentions(world, unit.text, { kinds: ["model"], context: post, keepUnresolved: true });
    if (mentions.length === 0) continue;
    const money = perTokenMoney(unit.text);
    if (money.length === 0) continue;
    const distinct = new Set(mentions.map(mentionKey));

    if (unit.cells) {
      // One model per row. Each cell is its own scope; then the column header.
      if (distinct.size !== 1) continue;
      const owner = mentions[0];
      const rowPairs = unit.cells.flatMap((cell) => pairsOf(perTokenMoney(cell), cell).map(([x, y]) => ({ owner, input: x.value, output: y.value })));
      unit.cells.forEach((cell, j) => {
        const cellMoney = perTokenMoney(cell);
        if (cellMoney.length === 0) return;
        const f = new Folded(cell, lang);
        const header = unit.header?.[j] ?? "";
        // The scope is the price's part of the cell: a cell may hold two rates ("$0.10 / $0.50; above 272K: $0.20 /
        // $0.75", "$0.10 / $0.50 (batch: $0.05 / $0.25)"), and one rate's label does not qualify the other.
        const segment = (price: Span): Span => {
          const before = cell.slice(0, price.start).search(/[;()][^;()]*$/u);
          const after = cell.slice(price.end).search(/[;()]/u);
          return { start: before < 0 ? 0 : before + 1, end: after < 0 ? cell.length : price.end + after };
        };
        const attach = (price: Span): Attachment => {
          const seg = segment(price);
          return (
            attachment(q, f, price, seg, { start: adjacentStart(cell, price.start, seg.start), end: adjacentEnd(cell, price.end, seg.end) }, scheduledSpans(f, lang, after)) ??
            headerAttachment(q, header, lang)
          );
        };
        const pairs = pairsOf(cellMoney, cell);
        for (const [x, y] of pairs) {
          const others = rowPairs.filter((o) => o.input !== x.value || o.output !== y.value);
          const att = secondTier(owner, labelledAt(cell, x.index, []), others) ? "tier" : attach({ start: x.index, end: y.end });
          check(unit, owner, { input: x.value, output: y.value }, `price $${fmt(x.value)} / $${fmt(y.value)}`, att);
        }
        // A column of single prices under an Input or an Output header ("Input ($ per 1M tokens)").
        if (pairs.length || cellMoney.length !== 1) return;
        const fh = new Folded(header, lang);
        const inH = fh.forms.some((s) => q.inputHeader.test(s));
        const outH = fh.forms.some((s) => q.outputHeader.test(s));
        if (inH === outH || fh.forms.some((s) => perThousand.test(s))) return;
        const m = cellMoney[0]!;
        const dir = inH ? "input" : "output";
        check(unit, owner, { [dir]: m.value }, `${dir} price $${fmt(m.value)}`, attach({ start: m.index, end: m.end }));
      });
      continue;
    }

    const f = new Folded(unit.text, lang);
    const sched = scheduledSpans(f, lang, after);
    const pairs = pairsOf(money, unit.text);
    const unitPairs = pairs.map(([x, y]) => ({ owner: ownerOf(mentions, x.index, y.end, unit.text), input: x.value, output: y.value }));
    let prevEnd = 0;
    for (const [k, [x, y]] of pairs.entries()) {
      const owner = unitPairs[k]!.owner;
      if (secondTier(owner, labelledAt(unit.text, x.index, mentions), unitPairs.filter((_, i) => i !== k))) {
        prevEnd = y.end;
        continue;
      }
      const start = clauseStart(q, f, x.index, prevEnd, mentions);
      const next = money.find((m) => m.index >= y.end);
      const end = clauseEnd(q, f, y.end, next?.index ?? unit.text.length);
      const ownerEnd = mentions.filter((m) => m.end <= x.index && m.end > start).at(-1)?.end ?? start;
      const adj = { start: adjacentStart(unit.text, x.index, ownerEnd), end: adjacentEnd(unit.text, y.end, end) };
      check(unit, owner, { input: x.value, output: y.value }, `price $${fmt(x.value)} / $${fmt(y.value)}`, attachment(q, f, { start: x.index, end: y.end }, { start, end }, adj, sched));
      prevEnd = y.end;
    }

    // Single prices: "$0.20 input", "$0.20 per million output tokens", "input price is $0.20".
    // Skipped inside calculations ("... x $2 = $0.006 for input").
    const inPair = new Set(pairs.flatMap(([x, y]) => [x.index, y.index]));
    money.forEach((m, k) => {
      if (inPair.has(m.index)) return;
      const hit = afterRe.exec(unit.text.slice(m.end, m.end + 80)) ?? beforeRe.exec(unit.text.slice(Math.max(0, m.index - 40), m.index));
      if (!hit) return;
      // The scope floor: the previous pair, or a previous price with another model named in between.
      let floor = pairs.filter(([, y]) => y.end <= m.index).at(-1)?.[1].end ?? 0;
      for (let i = k - 1; i >= 0; i--) {
        const prev = money[i]!;
        if (prev.end <= floor) break;
        if (mentions.some((mm) => mm.index >= prev.end && mm.end <= m.index)) {
          floor = prev.end;
          break;
        }
      }
      const start = clauseStart(q, f, m.index, floor, mentions);
      if (/[=≈]/.test(unit.text.slice(start, m.index)) || /[x×*+/]\s*$/.test(unit.text.slice(start, m.index))) return;
      const next = money[k + 1];
      const end = clauseEnd(q, f, m.end, next?.index ?? unit.text.length);
      const ownerEnd = mentions.filter((mm) => mm.end <= m.index && mm.end > start).at(-1)?.end ?? start;
      const adj = { start: adjacentStart(unit.text, m.index, ownerEnd), end: adjacentEnd(unit.text, m.end, end) };
      const dir = isInput.test(hit[1]!) ? "input" : "output";
      check(unit, ownerOf(mentions, m.index, m.end, unit.text), { [dir]: m.value }, `${dir} price $${fmt(m.value)}`, attachment(q, f, { start: m.index, end: m.end }, { start, end }, adj, sched));
    });
  }
}

/* ------------------------------- hedged figures ------------------------------ */

const FIGURE = /\$\s?\d|\d[\d.,]*\s?(?:%|k\b|m\b|b\b|bn\b|tokens?\b|milyon|milyar|bin\b|dolar|\$)/iu;

function checkHedgedFigures({ post, a, report }: PostCtx): void {
  const re = patternRe(`h-${post.lang}`, DATA[post.lang].hedges);
  for (const b of a.blocks) {
    if (b.inQuote) continue;
    for (const s of splitSentences(b.text)) {
      if (!FIGURE.test(s.text)) continue;
      const hits = matchAll(re, s.text.toLocaleLowerCase(post.lang === "tr" ? "tr" : "en"));
      if (hits.length === 0) continue;
      report({
        ruleId: "sourcing/hedged-figure",
        severity: "warning",
        line: b.line,
        field: "body",
        message: `figure presented with a rumour/hedge word ("${hits[0]!.text}"): "${s.text.trim().slice(0, 110)}"`,
        hint: "Methodology: figures come from primary sources, and anything unverifiable is left out. Delete the figure, or replace it with the number from an official page and cite that page.",
      });
    }
  }
}

