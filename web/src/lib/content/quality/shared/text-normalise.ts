/**
 * One normalisation for every deterministic safety check that reads model-written prose
 * (injection screen, affiliation claims, independence statement), so an obfuscation that
 * defeats one check defeats none:
 *
 *  - NFKC (fullwidth letters, ligatures, compatibility spaces such as U+00A0 / U+202F);
 *  - invisible characters removed BY UNICODE PROPERTY, not by a hand list: every
 *    Default_Ignorable_Code_Point (soft hyphen, combining grapheme joiner, zero-width
 *    space / joiners, word joiner, invisible operators, variation selectors, tag characters
 *    U+E0000-E0FFF, BOM, Hangul fillers ...) and every Bidi_Control;
 *  - Cyrillic and Greek letters that look like Latin ones mapped to Latin (homoglyphs);
 *  - every space separator and tab to a plain space, runs collapsed;
 *  - Turkish-aware case folding (İ -> i, I -> ı), then diacritics removed and ı -> i, so
 *    "RESMİ", "resmî" and "resmi" (and "bağlantılı" / "baglantili") compare equal; patterns
 *    are written in this folded, ASCII-like form;
 *  - typographic apostrophes and quotes to ASCII.
 */

/** Characters that render as nothing (or reorder text) but a model still reads. */
export const INVISIBLE_RE = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;

export function stripInvisible(s: string): string {
  return s.replace(INVISIBLE_RE, "");
}

/** The invisible code points in a text, as U+XXXX (deduplicated, at most `max`). */
export function invisibleChars(s: string, max = 5): string[] {
  const out = new Set<string>();
  for (const m of s.matchAll(INVISIBLE_RE)) {
    out.add(`U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
    if (out.size >= max) break;
  }
  return [...out];
}

/** Cyrillic and Greek letters that are visually confusable with Latin letters. */
const CONFUSABLE: Record<string, string> = {
  // Cyrillic
  а: "a", в: "b", е: "e", ё: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", ѕ: "s", і: "i", ї: "i", ј: "j", ԁ: "d", һ: "h", ԛ: "q", ԝ: "w", ӏ: "l", ү: "y",
  А: "A", В: "B", Е: "E", Ё: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", У: "Y", Х: "X", Ѕ: "S", І: "I", Ї: "I", Ј: "J", Ԁ: "D", Һ: "H", Ԛ: "Q", Ԝ: "W", Ӏ: "I", Ү: "Y",
  // Greek
  α: "a", β: "b", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", γ: "y",
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X",
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLE).join("")}]`, "gu");

export function unconfuse(s: string): string {
  return s.replace(CONFUSABLE_RE, (c) => CONFUSABLE[c] ?? c);
}

/**
 * Words that mix Latin letters with Cyrillic or Greek ones ("ОpenАI", "оfficial"):
 * never legitimate in this site's English and Turkish prose, a classic way to slip a word
 * past a keyword check while it still reads (to a person and to a model) as the Latin word.
 */
export function mixedScriptWords(s: string, max = 5): string[] {
  const out = new Set<string>();
  for (const m of stripInvisible(s.normalize("NFKC")).matchAll(/[\p{L}\p{M}]+/gu)) {
    const w = m[0];
    if (/\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w)) out.add(w);
    if (out.size >= max) break;
  }
  return [...out];
}

/** NFKC, invisible characters removed, homoglyphs mapped, whitespace normalised (case and diacritics kept). */
export function cleanText(s: string): string {
  return unconfuse(stripInvisible(s.normalize("NFKC")))
    .replace(/[\p{Zs}\t]/gu, " ")
    .replace(/[‘’‛′`´]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/ {2,}/g, " ");
}

/** cleanText, then Turkish-aware lower case with diacritics removed ("RESMİ ORTAĞIDIR" -> "resmi ortagidir"). */
export function fold(s: string): string {
  return cleanText(s)
    .toLocaleLowerCase("tr")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i")
    .normalize("NFC");
}
