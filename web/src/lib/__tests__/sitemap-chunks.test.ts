import { describe, expect, it } from "vitest";
import { buildSitemapChunkXml, buildSitemapXml, needsSitemapIndex, sitemapChunkPath, sitemapChunks } from "@/lib/seo/sitemap";
import type { SitePage } from "@/lib/site-pages";

const page = (i: number): SitePage => {
  const path = `/blog/post-${i}/`;
  return { ref: { type: "post", post: { lang: "en", slug: `post-${i}` }, translation: null }, lang: "en", path, url: `https://openai.com.tr${path}`, lastmod: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`, indexable: true };
};
const pages = (n: number) => Array.from({ length: n }, (_, i) => page(i));

describe("chunked sitemaps", () => {
  it("up to 50,000 URLs: /sitemap.xml is one plain urlset and there are no chunks", () => {
    const list = pages(50_000);
    expect(needsSitemapIndex(list)).toBe(false);
    expect(buildSitemapXml(list)).toMatch(/<urlset\b/);
    expect(buildSitemapChunkXml(list, 1)).toBeUndefined();
  });

  it("past 50,000 URLs: /sitemap.xml is an index listing every chunk; the chunks hold every URL exactly once", () => {
    const list = pages(60_001);
    const chunks = sitemapChunks(list);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 50_000)).toBe(true);
    const index = buildSitemapXml(list);
    expect(index).toMatch(/<sitemapindex\b/);
    expect(index).not.toMatch(/<url>/);
    const locs = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(chunks.map((_, i) => `https://openai.com.tr${sitemapChunkPath(i + 1)}`));
    const seen = new Set<string>();
    chunks.forEach((_, i) => {
      const xml = buildSitemapChunkXml(list, i + 1)!;
      expect(xml).toMatch(/<urlset\b/);
      for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) seen.add(m[1]!);
    });
    expect(seen.size).toBe(60_001);
    expect(buildSitemapChunkXml(list, chunks.length + 1)).toBeUndefined();
  });
});
