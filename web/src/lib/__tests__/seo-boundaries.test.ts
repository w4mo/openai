/**
 * B: the 60-character title boundary, counted the way a reader (and a search
 * result) sees characters: user-perceived characters (graphemes), so Turkish
 * letters, combining marks and emoji count as one each.
 *
 * - seoTitle: 59 and 60 characters are accepted, 61 rejected, also when the
 *   text holds Turkish letters, a decomposed letter (i + U+0307) or an emoji.
 * - documentTitle: the " | Model Ledger" suffix is added exactly when the
 *   whole fits 60 characters (45-character base: suffix; 46: none).
 * - sitemap size: a single sitemap may hold at most 50,000 URLs
 *   (https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap);
 *   the build must split it (sitemap index) before that, not emit an invalid file.
 */
import { describe, expect, it } from "vitest";
import { createPostFrontmatterSchema } from "@/lib/content/schemas";
import { buildSitemapXml } from "@/lib/seo/sitemap";
import type { SitePage } from "@/lib/site-pages";
import { documentTitle } from "@/views/shared/metadata";

const graphemes = (s: string) => [...new Intl.Segmenter("tr", { granularity: "grapheme" }).segment(s)].length;
const make = (base: string, n: number) => {
  // Pads `base` with Turkish letters to exactly n graphemes.
  let s = base;
  const pad = "ışğİçöü";
  for (let i = 0; graphemes(s) < n; i++) s += pad[i % pad.length];
  expect(graphemes(s)).toBe(n);
  return s;
};

const fm = (seoTitle: string) => ({
  title: "A long article title that needs a shorter search title for results",
  seoTitle,
  description: "A description that is long enough to pass the fifty character minimum of the schema.",
  lang: "tr",
  translationKey: "x",
  type: "analysis",
  publishedAt: "2026-12-01",
  updatedAt: "2026-12-01",
  companies: ["openai"],
  topics: ["guides"],
  summary: ["a", "b"],
  sources: [
    { title: "a", url: "https://openai.com/a", retrievedAt: "2026-12-01" },
    { title: "b", url: "https://openai.com/b", retrievedAt: "2026-12-01" },
  ],
});
const schema = createPostFrontmatterSchema({ now: () => Date.parse("2026-12-22") });
const accepts = (seoTitle: string) => schema.safeParse(fm(seoTitle)).success;

describe("seoTitle length at the 60-character boundary", () => {
  it("Turkish letters: 59 and 60 accepted, 61 rejected", () => {
    expect(accepts(make("Işık ve Şirket: ", 59))).toBe(true);
    expect(accepts(make("Işık ve Şirket: ", 60))).toBe(true);
    expect(accepts(make("Işık ve Şirket: ", 61))).toBe(false);
  });

  it("an emoji counts as one character: 60 characters with one emoji are accepted", () => {
    const s = make("Fiyatlar 📈 ", 60);
    expect(accepts(s), `"${s}" is ${graphemes(s)} characters but ${s.length} UTF-16 code units`).toBe(true);
  });

  it("decomposed (NFD) Turkish text, as pasted from macOS file names, counts per character: 60 are accepted", () => {
    const s = make("İstanbul fiyatları: ", 60).normalize("NFD");
    expect(graphemes(s)).toBe(60);
    expect(accepts(s), `"${s}" is ${graphemes(s)} characters but ${s.length} UTF-16 code units`).toBe(true);
  });
});

describe("documentTitle suffix boundary", () => {
  const ref = { type: "static", page: "about" } as const;
  it("45 characters get the suffix (60 total), 46 do not; Turkish letters count once", () => {
    const t45 = make("Şirket fiyatları ", 45);
    const t46 = make("Şirket fiyatları ", 46);
    expect(documentTitle("tr", { title: t45, page: ref })).toBe(`${t45} | Model Ledger`);
    expect(documentTitle("tr", { title: t46, page: ref })).toBe(t46);
  });
});

describe("sitemap growth", () => {
  const page = (i: number): SitePage => {
    const slug = `post-${i}`;
    const path = `/blog/${slug}/`;
    return { ref: { type: "post", post: { lang: "en", slug }, translation: null }, lang: "en", path, url: `https://openai.com.tr${path}`, lastmod: "2026-12-01", indexable: true };
  };

  it("50,000 URLs still fit one sitemap file under 50 MB", () => {
    const xml = buildSitemapXml(Array.from({ length: 50_000 }, (_, i) => page(i)));
    expect(xml.match(/<url>/g)?.length).toBe(50_000);
    expect(Buffer.byteLength(xml)).toBeLessThan(50 * 1024 * 1024);
  });

  it("past 50,000 URLs the sitemap is split (no single file exceeds Google's limit)", () => {
    const xml = buildSitemapXml(Array.from({ length: 50_001 }, (_, i) => page(i)));
    const urls = xml.match(/<url>/g)?.length ?? 0;
    expect(
      urls <= 50_000 || /<sitemapindex\b/.test(xml),
      `buildSitemapXml wrote ${urls} URLs into one <urlset>: there is no sitemap index or split, so the site's sitemap becomes invalid once it passes 50,000 URLs`,
    ).toBe(true);
  });
});
