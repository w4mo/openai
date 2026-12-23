/**
 * Which characters the share-image fonts can draw. Pure data (no font loading) so the plan, the content
 * gate and the renderer agree. The ranges are the code points that have a glyph in BOTH weights of the
 * embedded Inter (latin + latin-ext); `src/lib/__tests__/og-glyphs.test.ts` recomputes them from the
 * font files, so a font update that changes coverage fails a test instead of silently drawing tofu.
 *
 * satori has no fallback font: a character outside this set renders as an empty box or nothing, so
 * the renderer strips it (the page title and h1 are untouched; only the image text changes).
 */
export const OG_GLYPH_RANGES: readonly (readonly [number, number])[] = [
  [0x20, 0x7e], [0xa0, 0xac], [0xae, 0xff], [0x100, 0x130], [0x131, 0x131], [0x132, 0x148], [0x14a, 0x151], [0x152, 0x153], [0x154, 0x1c3], [0x1c5, 0x254], [0x256, 0x27b], [0x27e, 0x284], [0x286, 0x290], [0x292, 0x2a4], [0x2a6, 0x2ba], [0x2bb, 0x2bc], [0x2bd, 0x2c5], [0x2c6, 0x2c6], [0x2c7, 0x2cc], [0x2ce, 0x2d7], [0x2da, 0x2da], [0x2dc, 0x2dc], [0x2dd, 0x2ff], [0x300, 0x301], [0x303, 0x304], [0x308, 0x309], [0x323, 0x323], [0x1d00, 0x1d00], [0x1d0d, 0x1d0d], [0x1d1b, 0x1d1b], [0x1d43, 0x1d43], [0x1d47, 0x1d49], [0x1d4d, 0x1d4d], [0x1d4f, 0x1d50], [0x1d52, 0x1d52], [0x1d56, 0x1d58], [0x1d5b, 0x1d5b], [0x1d62, 0x1d65], [0x1d9c, 0x1d9c], [0x1da0, 0x1da0], [0x1dbb, 0x1dbb], [0x1dbf, 0x1dbf], [0x1e00, 0x1e9b], [0x1e9d, 0x1e9f], [0x1ef2, 0x1eff], [0x2002, 0x2002], [0x2009, 0x2009], [0x200b, 0x200b], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e], [0x2020, 0x2020], [0x2022, 0x2022], [0x2026, 0x2026], [0x2032, 0x2033], [0x2039, 0x203a], [0x2044, 0x2044], [0x20a0, 0x20ab], [0x20ac, 0x20ac], [0x20ad, 0x20af], [0x20b1, 0x20b5], [0x20b8, 0x20ba], [0x20bc, 0x20bf], [0x2113, 0x2113], [0x2122, 0x2122], [0x2191, 0x2191], [0x2193, 0x2193], [0x2212, 0x2212], [0x2c7c, 0x2c7c], [0x2c7f, 0x2c7f], [0xa7ff, 0xa7ff], [0xfeff, 0xfeff]
];

/** Characters that draw nothing on their own (spaces, bidi/joiner format controls): never "unsupported". */
const INVISIBLE = /[\s\p{Cf}]/u;

export function hasOgGlyph(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  let lo = 0;
  let hi = OG_GLYPH_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = OG_GLYPH_RANGES[mid]!;
    if (cp < a) hi = mid - 1;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Distinct characters of `text` that the share-image fonts cannot draw (emoji, Hebrew, Arabic, CJK, ...). */
export function unsupportedOgChars(text: string): string[] {
  return [...new Set([...text.normalize("NFC")].filter((ch) => !INVISIBLE.test(ch) && !hasOgGlyph(ch)))];
}

/**
 * `text` without the characters the fonts lack (and without the joiners/variation selectors that only
 * belong to them), whitespace collapsed. Empty when nothing drawable is left.
 */
export function stripUnsupportedOg(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    if (/\s/u.test(ch)) out += " ";
    else if (hasOgGlyph(ch)) out += ch;
  }
  return out.replace(/ {2,}/g, " ").trim();
}
