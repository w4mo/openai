/**
 * A small, deterministic guard against English text in the Turkish weekly report.
 *
 * looksEnglish() counts common English function words against Turkish signals (Turkish-only
 * letters, common Turkish words). Quoted text («...», "...", “...”, '...' after a space), code
 * spans, URLs, site paths and identifiers are ignored first: a Turkish sentence may quote an
 * English page title or name a file. It is a heuristic for short texts (finding titles, details,
 * one sentence), tuned to rather miss a short English fragment than flag Turkish text.
 */

/** English function words (and a few words that appear in nearly every English finding). */
const EN = new Set(
  (
    "the a and of to is are was were be been being for with without on in at this that these those it its by from as or but " +
    "has have had does do did doesn doesn't don't isn't aren't cannot can't should would could can will than more less which " +
    "there their they them into about also each when where what why how too very page pages missing only all any some no yes " +
    "we you your our not if then so such other must may might link links"
  ).split(" "),
);
// "on" (ten) and "not" (note) are Turkish words too; they stay in the list because one of them
// alone never decides (see the threshold) and Turkish text around them carries Turkish signals.

/** Common Turkish words that carry no Turkish-only letter. */
const TR = new Set(
  (
    "ve veya ile bir bu da de ki mi mu en daha cok yok var ama icin olan olarak gibi kadar sonra once yeni eski sayfa sayfalar " +
    "sayfada sayfanin baslik bulgu bulgular hafta haftalik kelime karakter yazi yazilar kaynak kaynaklar modeller fiyat " +
    "fiyatlari sorgu sorgular arama tablo tablolar neden ne nasil hem ya ise eden edilen olmayan yine artik"
  ).split(" "),
);

const TURKISH_LETTERS = /[çğıöşüÇĞİÖŞÜâîû]/;

/** Removes what is allowed to stay in another language: quotes, code, URLs, paths, identifiers. */
export function stripForeign(text: string): string {
  return text
    .replace(/`[^`]*`/g, " ")
    .replace(/«[^»]*»/g, " ")
    .replace(/“[^”]*”/g, " ")
    .replace(/"[^"]*"/g, " ")
    .replace(/(^|[\s(:])'[^']*'(?=$|[\s),.;:!?])/g, "$1 ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(/\S*[/\\_=]\S*/g, " ");
}

export interface LanguageVerdict {
  english: boolean;
  en: number;
  tr: number;
}

export function languageOf(text: string): LanguageVerdict {
  const words = stripForeign(text).toLowerCase().match(/[\p{L}']+/gu) ?? [];
  let en = 0;
  let tr = 0;
  for (const w0 of words) {
    const w = w0.replace(/^'+|'+$/g, "");
    if (!w) continue;
    if (TURKISH_LETTERS.test(w)) tr++;
    else if (TR.has(w)) tr++;
    else if (EN.has(w)) en++;
  }
  const letters = words.length;
  // Two or more English function words and clearly more than the Turkish signals; or a sentence
  // of four or more words with an English function word and no Turkish signal at all.
  const english = (en >= 2 && en > 2 * tr) || (letters >= 4 && en >= 1 && tr === 0);
  return { english, en, tr };
}

export const looksEnglish = (text: string | null | undefined): boolean => (text ? languageOf(text).english : false);

/** The mark the report puts after model text that looks English. */
export const ENGLISH_MARK = "(model İngilizce yazdı)";
