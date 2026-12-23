import { scoreLanguage } from "./language";
import { countWords } from "../text";
import type { PostCtx } from "../types";

/**
 * language/untranslated-quotation (warning, Turkish posts only). A quotation stays verbatim in its source
 * language, but a Turkish reader needs a Turkish rendering next to it: in the same paragraph, right after the
 * quotation, in parentheses or after a dash, marked as this site's translation ("(site çevirisi: ...)").
 *
 * Matches: a span in straight, curly or low-9 double quotes with at least `MIN_WORDS` words that reads as English
 * (at least two English function words making up a fifth of its words, more than Turkish ones, and no Turkish
 * letter) and is not followed within the paragraph by a gloss: a parenthesis, bracket, dash or a "Türkçesi:" /
 * "çeviri" lead-in whose text is Turkish.
 *
 * Does not match: product, model and feature names ("GPT-Live-1.2 Quip", fewer than four words), identifiers
 * and code-like spans, spans with Turkish letters, quotations inside tables and headings, and block quotes
 * without quotation marks. Quotation marks around a Turkish gloss are not a quotation of their own here.
 */
const MIN_WORDS = 4;
const QUOTE_RE = /"([^"\n]+)"|“([^”\n]+)”|„([^“”\n]+)[“”]/gu;
const TR_LETTERS = /[çğıöşüÇĞİÖŞÜ]/u;
/** What may stand between the closing quotation mark and the gloss. */
const GLOSS_START = /^[\s.,;:!?)]*(?:[(\[]|[—–]|-\s|(?:türkçesi|türkçe karşılığı|çevirisi|çeviri|site çevirisi|bizim çevirimiz|serbest çeviri)\b)/iu;
/** How much text after the quotation is searched for the Turkish gloss. */
const GLOSS_WINDOW = 320;

/** Whether a span reads as an English sentence (not a name, identifier or Turkish text). */
export function looksEnglish(span: string): boolean {
  if (countWords(span) < MIN_WORDS || TR_LETTERS.test(span)) return false;
  const s = scoreLanguage(span);
  if (s.tokens < MIN_WORDS) return false;
  return s.en >= 1 && s.en / s.tokens >= 0.1 && s.en > s.tr;
}

/** Whether text reads as Turkish (a Turkish letter or a Turkish function word, and not English-looking). */
function looksTurkish(text: string): boolean {
  const s = scoreLanguage(text);
  return (TR_LETTERS.test(text) || s.tr >= 1) && s.tr >= s.en;
}

/** The gloss itself: up to the closing bracket of a parenthetical, else to the end of the sentence. */
function glossText(after: string, bracketed: boolean): string {
  const window = after.slice(0, GLOSS_WINDOW);
  const end = bracketed ? window.search(/[)\]]/u) : window.search(/[.!?](?:\s|$)/u);
  return end >= 0 ? window.slice(0, end) : window;
}

export interface QuotationFinding {
  quote: string;
  index: number;
}

/** English quotations in a paragraph that have no Turkish gloss after them. */
export function untranslatedQuotations(text: string): QuotationFinding[] {
  const out: QuotationFinding[] = [];
  for (const m of text.matchAll(QUOTE_RE)) {
    const quote = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!looksEnglish(quote)) continue;
    const rest = text.slice(m.index! + m[0].length);
    const lead = GLOSS_START.exec(rest);
    if (lead && looksTurkish(glossText(rest.slice(lead[0].length), /[(\[]$/.test(lead[0])))) continue;
    out.push({ quote, index: m.index! });
  }
  return out;
}

export function quotationRules({ post, a, report }: PostCtx): void {
  if (post.lang !== "tr") return;
  for (const b of a.blocks) {
    if (b.kind === "heading" || b.kind === "tableRow") continue;
    for (const f of untranslatedQuotations(b.text)) {
      report({
        ruleId: "language/untranslated-quotation",
        severity: "warning",
        field: "body",
        line: b.line,
        message: `English quotation without a Turkish rendering: "${f.quote.slice(0, 100)}"`,
        hint:
          "Keep the quotation verbatim in English, and add its Turkish rendering in the same paragraph right after it, marked as this site's translation, " +
          "e.g. \"Backend model and tool usage is billed separately.\" (site çevirisi: arka uç modeli ve araç kullanımı ayrıca faturalandırılır). " +
          "Or paraphrase in Turkish without quotation marks.",
      });
    }
  }
}
