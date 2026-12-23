import type { Lang } from "../langs";
import { EN } from "./data/en";
import { TR } from "./data/tr";
import type { LangData } from "./data/types";

export const DATA: Record<Lang, LangData> = { en: EN, tr: TR };

export const lower = (text: string, lang: Lang): string => (lang === "tr" ? text.toLocaleLowerCase("tr") : text.toLowerCase());

/**
 * Lowercases character by character so every index of the result maps to the same index of the input
 * (Turkish locale for `tr`: "İ" -> "i", "I" -> "ı"). A character whose lowercase form has another
 * length (English "İ" -> "i̇") keeps only the first code unit(s).
 */
export function foldAligned(text: string, lang: Lang): string {
  let out = "";
  for (const ch of text) {
    const l = lang === "tr" ? ch.toLocaleLowerCase("tr") : ch.toLowerCase();
    out += l.length === ch.length ? l : l.slice(0, ch.length);
  }
  return out;
}

const WORD_START = "(?<![\\p{L}\\p{N}])";
const WORD_END = "(?![\\p{L}\\p{N}])";

/** Index just past the group or class that opens at `i` (escapes and nested groups/classes skipped). */
function closeOf(src: string, i: number): number {
  const open = src[i]!;
  let depth = 0;
  for (let k = i; k < src.length; k++) {
    const c = src[k]!;
    if (c === "\\") k++;
    else if (open === "[") {
      if (c === "]" && k > i) return k + 1;
    } else if (c === "[") k = closeOf(src, k) - 1;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return k + 1;
  }
  return -1;
}

const META = "\\()[]{}|?*+.^$";

/**
 * Literals of which every match of a data-file pattern contains at least one: its literal start
 * ("en iyi"; "say" for "says?"), after any leading lookaround or optional group ("(?=geç)...geç",
 * "(?:girdi\\s+)?token"); a leading class or group of plain alternatives gives one literal per
 * alternative ("[x×]", "(?:above|over)"). Null when no such literal can be read off the pattern (it
 * is then never pre-filtered).
 */
export function requiredLiterals(src: string): string[] | null {
  // A top-level alternative ("a|b") can start with anything.
  for (let i = 0, depth = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") i++;
    else if (c === "[") i = closeOf(src, i) - 1;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) return null;
  }
  let i = 0;
  for (;;) {
    if (src.startsWith("(?=", i) || src.startsWith("(?!", i) || src.startsWith("(?<=", i) || src.startsWith("(?<!", i)) {
      const end = closeOf(src, i);
      if (end < 0) return null;
      i = end; // a lookaround consumes nothing
      continue;
    }
    if (src[i] === "(") {
      const end = closeOf(src, i);
      if (end < 0) return null;
      if (src[end] === "?" || src[end] === "*" || (src[end] === "{" && src.startsWith("{0", end))) {
        // An optional group may be absent: what follows it is in every match.
        i = end + 1;
        if (src[end] === "{") i = src.indexOf("}", end) + 1;
        if (src[i] === "?") i++; // lazy
        continue;
      }
      const body = src.slice(i, end - 1).replace(/^\(\?:/, "").replace(/^\(/, "");
      const alts = body.split("|");
      if (alts.every((a) => a.length > 0 && ![...a].some((c) => META.includes(c)))) return alts;
      return null;
    }
    break;
  }
  if (src[i] === "[") {
    const end = closeOf(src, i);
    const body = src.slice(i + 1, end - 1);
    if (end < 0 || body.startsWith("^") || /[\\-]/.test(body) || "?*{".includes(src[end] ?? "")) return null;
    return [...body];
  }
  let out = "";
  for (const c of src.slice(i)) {
    if (META.includes(c)) {
      if ("?*{".includes(c)) out = out.slice(0, -1); // the character before an optional quantifier is optional
      break;
    }
    out += c;
  }
  return out.length >= 1 ? [out] : null;
}

/**
 * Cheap necessary condition of a compiled pattern list: one of the literal prefixes of its patterns
 * occurs in the text (case-insensitive, no lookbehind). The full regex, with a Unicode lookbehind at
 * every alternative, is slow to scan over long prose; most texts contain none of the prefixes.
 */
const PREFILTER = new WeakMap<RegExp, RegExp>();

/** Compiles a data-file pattern list into one regex (global, case-insensitive, Unicode). */
export function compilePatterns(patterns: string[]): RegExp {
  const prefixes: string[] = [];
  let all = patterns.length > 0;
  const parts = patterns.map((p) => {
    const stem = p.endsWith("*");
    const src = stem ? p.slice(0, -1) : p;
    const literals = requiredLiterals(src);
    if (literals) prefixes.push(...literals);
    else all = false;
    return `${WORD_START}(?:${src})${stem ? "" : WORD_END}`;
  });
  const re = new RegExp(parts.join("|"), "giu");
  if (all) {
    PREFILTER.set(re, new RegExp([...new Set(prefixes)].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "iu"));
  }
  return re;
}

const cache = new Map<string, RegExp>();
export function patternRe(key: string, patterns: string[]): RegExp {
  let re = cache.get(key);
  if (!re) {
    re = compilePatterns(patterns);
    cache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

export interface Match {
  text: string;
  index: number;
}
export function matchAll(re: RegExp, text: string): Match[] {
  re.lastIndex = 0;
  const out: Match[] = [];
  const pre = PREFILTER.get(re);
  if (pre && !pre.test(text)) return out;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ text: m[0], index: m.index });
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

/** True when the (global) regex matches anywhere in text; safe to call repeatedly. */
export function has(re: RegExp, text: string): boolean {
  const pre = PREFILTER.get(re);
  if (pre && !pre.test(text)) return false;
  re.lastIndex = 0;
  const found = re.test(text);
  re.lastIndex = 0;
  return found;
}

/** Splits prose into sentences (good enough for scoping a claim to its sentence). */
export function splitSentences(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  // A sentence ends at . ! ? (plus closing quotes/brackets) followed by whitespace and the start of a new sentence.
  // Decimal points ("$0.10") and "5.6" are never followed by whitespace, so they do not split.
  const re = /[.!?]+["”')\]]*\s+(?=[\p{Lu}\p{N}"“(\[*_`$])/gu;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    out.push({ text: text.slice(start, end), start });
    start = end;
  }
  if (start < text.length) out.push({ text: text.slice(start), start });
  return out.filter((s) => s.text.trim());
}

export function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const TR_ASCII: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
/** Lowercase ASCII form (Turkish transliterated), for slug/title comparison. */
export function asciiFold(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/[çğıöşüâîû]/g, (c) => TR_ASCII[c] ?? c)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

const STOP = new Set([
  "the", "and", "for", "with", "how", "what", "why", "are", "vs", "a", "an", "of", "to", "in", "on", "is", "ve", "ile", "bir", "bu", "icin", "nasil", "ne", "mi",
]);
/** Meaningful lowercase ASCII tokens of a title or slug. */
export function contentTokens(text: string): string[] {
  return asciiFold(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

export function jaccard<T>(a: Set<T>, b: Set<T>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (big.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Jaccard similarity of two sorted arrays of distinct values (same result as `jaccard` on the sets). */
export function jaccardSorted(a: Uint32Array, b: Uint32Array): number {
  if (a.length === 0 || b.length === 0) return 0;
  let i = 0;
  let j = 0;
  let inter = 0;
  while (i < a.length && j < b.length) {
    if (a[i]! < b[j]!) i++;
    else if (a[i]! > b[j]!) j++;
    else {
      inter++;
      i++;
      j++;
    }
  }
  return inter / (a.length + b.length - inter);
}

/** Normalised word shingles (hashed to 32-bit ints) of a text. */
export function shingles(text: string, lang: Lang, size: number): Set<number> {
  const toks = words(lower(text, lang));
  const out = new Set<number>();
  if (toks.length < size) {
    if (toks.length) out.add(hash(toks.join(" ")));
    return out;
  }
  for (let i = 0; i + size <= toks.length; i++) out.add(hash(toks.slice(i, i + size).join(" ")));
  return out;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** ISO day (YYYY-MM-DD) of a frontmatter date. */
export const dayOf = (iso: string): string => iso.slice(0, 10);
export const dayMs = (iso: string): number => Date.parse(dayOf(iso));
export const DAY = 86_400_000;

/* ----------------------------- numbers & money ----------------------------- */

// A leading 0 is never a thousands group: "0,056" and "0.056" are decimals.
const THOUSANDS_COMMA = /^[1-9]\d{0,2}(?:,\d{3})+$/;
const THOUSANDS_DOT = /^[1-9]\d{0,2}(?:\.\d{3})+$/;

/** Parses one numeric token written in English or Turkish style into numbers (a token like 22.12.2026 yields several). */
export function parseNumberToken(raw: string): number[] {
  if (THOUSANDS_COMMA.test(raw)) return [Number(raw.replace(/,/g, ""))];
  if (THOUSANDS_DOT.test(raw)) return [Number(raw.replace(/\./g, ""))];
  const dots = (raw.match(/\./g) ?? []).length;
  if (dots > 1) return raw.split(".").map(Number);
  const normalised = raw.replace(",", ".");
  const n = Number(normalised);
  return Number.isFinite(n) ? [n] : [];
}

/** All numbers in a text, language-neutral (1,05 and 1.05 both give 1.05; 272,000 and 272.000 both give 272000). */
export function extractNumbers(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\d[\d.,]*\d|\d/gu)) out.push(...parseNumberToken(m[0]));
  return out;
}

/* One scale-aware reading of numbers for tables and prose (extractScaledNumbers, extractMoney): the
 * same scale words and suffixes in both languages, the same exponent table, the same numeric parse. */

/** Scale words after a number, either language (Turkish ones may carry a suffix: "milyarlık"); case-insensitive. */
const SCALE_WORDS = "[Tt]housand|[Mm]illion|[Bb]illion|[Tt]rillion|[Mm]ilyon\\p{L}*|[Mm]ilyar\\p{L}*|[Tt]rilyon\\p{L}*|bin|mn|bn|tn";

/** Exponent of a scale word or suffix (English and Turkish; Turkish words may carry a suffix: "milyarlık"). */
export function scaleExponent(word: string): number {
  const w = word.toLocaleLowerCase("tr").replace(/i̇/g, "i");
  if (/^(?:thousand|bin|k)$/.test(w)) return 3;
  if (/^(?:million|milyon\p{L}*|mn|m)$/u.test(w)) return 6;
  if (/^(?:billion|milyar\p{L}*|bn|b)$/u.test(w)) return 9;
  if (/^(?:trillion|trilyon\p{L}*|tn|t)$/u.test(w)) return 12;
  return 0;
}

/** A number token with its scale word applied ("1,5" + "milyar" = 1500000000); several numbers for a dotted date. */
function scaledValues(raw: string, word: string | undefined): number[] {
  const nums = parseNumberToken(raw);
  const exp = word ? scaleExponent(word) : 0;
  // Exact decimal scaling ("1.5e9", not 1.5 * 1e9).
  if (exp > 0 && nums.length === 1) return [Number(`${nums[0]}e${exp}`)];
  return nums;
}

// Tables: a scale word after an optional space or hyphen ("$500 billion", "700 milyon", "1,5 milyar"),
// a letter touching the number or after a space ("400K", "400 K", "$50B", "2.0bn"), "T" only touching
// ("$1.2T"). Token counts are scaled too ("1 million tokens" = 1000000): a table compares figures, not prices.
const SCALED_NUMBER_RE = new RegExp(
  `(\\d[\\d.,]*\\d|\\d)(?:[\\s-]?(${SCALE_WORDS})(?![\\p{L}])|\\s?([kKmMbB])(?![\\p{L}\\p{N}])|([tT])(?![\\p{L}\\p{N}]))?`,
  "gu",
);

/**
 * Like extractNumbers, but a magnitude word or suffix is applied, so `400K`, `400 bin`, `400.000`,
 * `0.4M`/`0,4 milyon`, `$500 billion`/`500 milyar dolar` all give the same number (for comparing the
 * English and Turkish tables of a pair).
 */
export function extractScaledNumbers(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(SCALED_NUMBER_RE)) out.push(...scaledValues(m[1]!, m[2] ?? m[3] ?? m[4]));
  return out;
}

export interface Money {
  /** The amount in dollars, the scale applied (`$13 billion` and `13 milyar dolar` are 13000000000). */
  value: number;
  /** The scale word or suffix applied (1 for none): `$13 billion` has 1e9. Per-token prices always have 1. */
  scale: number;
  index: number;
  end: number;
  raw: string;
}

// A scale after the number: a word (optionally after a space or hyphen: "$13 billion", "$13-billion",
// "6,6 milyar", "$13 milyarlık") or a letter touching the number ("$250B", "$6.6bn", "$500K"). A lone
// letter after a space is not a scale ("$5 M tokens"), and neither is the start of a word ("$5 mini").
const SCALE = `(?:[\\s-]?(${SCALE_WORDS})(?![\\p{L}])|\\s?(mn|bn|tn)(?![\\p{L}\\p{N}])|([kKmMbBtT])(?![\\p{L}\\p{N}]))`;
// Never before "token(s)": "$2.50 milyon token" / "$2 million tokens" is a per-million-token price.
const NOT_TOKENS = "(?!\\s*(?:tokens?|token\\p{L}*|tok)(?![\\p{L}]))";
const MONEY_RE = new RegExp(
  `\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)(?:${SCALE}${NOT_TOKENS})?|(\\d[\\d.]*(?:,\\d+)?)(?:${SCALE}${NOT_TOKENS})?\\s?(?:\\$|USD\\b|(?:US |U\\.S\\. |ABD )?(?:dollars?\\b|dolar))`,
  "gu",
);

/**
 * Currency amounts in text: `$0.10`, `$1,200`, `0,10 $`, `8 $`, and scaled amounts in both
 * languages: `$13 billion`, `$250B`, `$6.6bn`, `13 billion dollars`, `13 milyar dolar`,
 * `6,6 milyar $`, `$1 milyar`, `1,25 trilyon ABD doları`. A range's end without a currency sign
 * ("$10–20 billion") is not read.
 */
export function extractMoney(text: string): Money[] {
  const out: Money[] = [];
  for (const m of text.matchAll(MONEY_RE)) {
    const dollarFirst = m[1] !== undefined;
    const word = dollarFirst ? (m[2] ?? m[3] ?? m[4]) : (m[6] ?? m[7] ?? m[8]);
    const exp = word ? scaleExponent(word) : 0;
    let value: number;
    if (exp > 0) {
      // A scaled amount is read language-neutrally ("$6,6 milyar" is 6.6 billion, "$1,250 billion" 1250 billion).
      const n = scaledValues(dollarFirst ? m[1]! : m[5]!, word);
      value = n.length === 1 ? n[0]! : NaN;
    } else if (dollarFirst) value = Number(m[1]!.replace(/,/g, ""));
    else value = parseNumberToken(m[5]!)[0] ?? NaN;
    if (!Number.isFinite(value)) continue;
    out.push({ value, scale: 10 ** exp, index: m.index!, end: m.index! + m[0].length, raw: m[0] });
  }
  return out;
}
