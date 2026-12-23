import localFont from "next/font/local";

/*
 * The two families of the design, loaded once for every root layout (both
 * language trees and the global 404) so all pages share one stylesheet.
 *
 * SELF-HOSTED (next/font/local): the build needs no network. The files in
 * ./fonts/ are the exact woff2 subsets Google Fonts served to next/font/google
 * (Inter 4.001, Source Serif 4 4.004), byte for byte, so rendering is
 * unchanged; both families are under the SIL Open Font License 1.1
 * (./fonts/OFL-Inter.txt, ./fonts/OFL-SourceSerif4.txt). The production image
 * builds with `RUN --network=none` and the auditor's code gate builds with no
 * network at all, so a build-time fetch fails in both the same way.
 *
 * One call per subset, because next/font/local applies `declarations` to every
 * file of a call and Google's split relies on a different `unicode-range` per
 * file: every call declares the same family name ("Inter" / "Source Serif 4")
 * and the subset's unicode-range, in Google's order (later faces win where
 * ranges overlap), so the browser fetches a subset file only when the page
 * contains one of its characters ("Source Serif 4" is single-quoted inside the
 * value: the loader writes it unquoted, which is invalid CSS because a name
 * part may not start with a digit, and double quotes break Turbopack's option
 * parsing). Font loader arguments must be literals, hence the repetition.
 *
 * Both are variable fonts: one file per subset covers every weight used
 * (Inter 400-700, Source Serif 4 400-700). Only `latin` is preloaded (~100 KB
 * for both families). English pages never need `latin-ext`; Turkish pages
 * fetch it on demand for ğ, ş, İ (ç, ö, ü and ı are in `latin`). Preloading
 * `latin-ext` too cost every English page 127 KB it never used. Turkish pages
 * do not even need the full `latin-ext` files (127 KB): the `latin-ext-tr`
 * faces (Ğ ğ İ Ş ş and ₺ only, ~3 KB each, built from them by
 * scripts/subset-fonts.sh) are declared right after them and win for those
 * code points, so the big files load only for other latin-ext characters
 * (Polish, Czech, ... names), never on a Turkish page. Measured with
 * `npm run test:perf`: Turkish LCP and CLS are unchanged without the preload.
 *
 * `display: swap` plus metric-adjusted fallbacks ("Inter Fallback" on Arial,
 * "Source Serif 4 Fallback" on Times New Roman, with the size-adjust and
 * ascent/descent overrides next/font/google generated for these very files)
 * keep the swap from shifting layout (CLS 0 on every measured page). They and
 * the family stacks (--font-sans / --font-serif) are declared in globals.css:
 * next/font/local's own fallback metrics differ slightly and, under Turbopack,
 * its CSS variable names the JS binding ("inter") instead of the declared
 * family, so the calls below only contribute their @font-face rules and
 * preload links; their `variable`s are unused placeholders whose classes keep
 * each call's stylesheet attached to <html>.
 */

/* ----------------------------------- Inter ----------------------------------- */

const interCyrillicExt = localFont({
  src: "./fonts/inter-cyrillic-ext.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-cyrillic-ext",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" },
  ],
});
const interCyrillic = localFont({
  src: "./fonts/inter-cyrillic.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-cyrillic",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" },
  ],
});
const interGreekExt = localFont({
  src: "./fonts/inter-greek-ext.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-greek-ext",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+1F00-1FFF" },
  ],
});
const interGreek = localFont({
  src: "./fonts/inter-greek.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-greek",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF" },
  ],
});
const interVietnamese = localFont({
  src: "./fonts/inter-vietnamese.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-vietnamese",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB" },
  ],
});
const interLatinExt = localFont({
  src: "./fonts/inter-latin-ext.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-latin-ext",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" },
  ],
});
/* Turkish letters and the lira sign only (Ğ ğ İ Ş ş ₺), a ~3 KB subset of the file above; declared after it so it wins for these code points. */
const interLatinExtTr = localFont({
  src: "./fonts/inter-latin-ext-tr.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-inter-latin-ext-tr",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+011E-011F, U+0130, U+015E-015F, U+20BA" },
  ],
});
const interLatin = localFont({
  src: "./fonts/inter-latin.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  preload: true,
  adjustFontFallback: false,
  variable: "--font-inter-latin",
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  ],
});

/* ------------------------------ Source Serif 4 ------------------------------- */

const serifCyrillicExt = localFont({
  src: "./fonts/source-serif-4-cyrillic-ext.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-cyrillic-ext",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" },
  ],
});
const serifCyrillic = localFont({
  src: "./fonts/source-serif-4-cyrillic.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-cyrillic",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" },
  ],
});
const serifGreek = localFont({
  src: "./fonts/source-serif-4-greek.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-greek",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF" },
  ],
});
const serifVietnamese = localFont({
  src: "./fonts/source-serif-4-vietnamese.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-vietnamese",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB" },
  ],
});
const serifLatinExt = localFont({
  src: "./fonts/source-serif-4-latin-ext.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-latin-ext",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" },
  ],
});
/* Turkish letters only, see interLatinExtTr. */
const serifLatinExtTr = localFont({
  src: "./fonts/source-serif-4-latin-ext-tr.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-source-serif-latin-ext-tr",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+011E-011F, U+0130, U+015E-015F, U+20BA" },
  ],
});
const serifLatin = localFont({
  src: "./fonts/source-serif-4-latin.woff2",
  weight: "200 900",
  style: "normal",
  display: "swap",
  preload: true,
  adjustFontFallback: false,
  variable: "--font-source-serif-latin",
  declarations: [
    { prop: "font-family", value: "'Source Serif 4'" },
    { prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  ],
});

/** Every call's class must be on <html>: a font call's stylesheet (its @font-face) ships only with its class. */
export const fontClassName = [
  interCyrillicExt,
  interCyrillic,
  interGreekExt,
  interGreek,
  interVietnamese,
  interLatinExt,
  interLatinExtTr,
  interLatin,
  serifCyrillicExt,
  serifCyrillic,
  serifGreek,
  serifVietnamese,
  serifLatinExt,
  serifLatinExtTr,
  serifLatin,
]
  .map((f) => f.variable)
  .join(" ");
