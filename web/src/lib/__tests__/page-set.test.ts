/**
 * One page set, one indexability rule. Two enumerations of the export exist
 * for practical reasons: `listSitePages` (site-pages.ts, built from the
 * routes' own static params; drives sitemap, feeds and llms.txt) and the
 * content `SiteIndex` (site-index.ts, built from content alone; drives
 * internal-link validation, the entity auto-linker and the quality gate's
 * link count). Both decide indexability through `indexableLangs` (routes.ts)
 * and hreflang through `hreflangs` (metadata.ts). This test pins that they
 * list the same pages with the same indexability, continuation pages and the
 * archive included (tiny page sizes force pagination), and that the HTML
 * metadata, sitemap alternates and JSON-LD presence agree for every page.
 * The same comparison runs over the real export in scripts/check-seo.mjs
 * (sitemap vs HTML robots/canonical/hreflang) and check-structured-data.mjs
 * (JSON-LD exactly on indexable pages).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixture, mdx, validFrontmatter, writePair, type Fixture } from "@/lib/content/__tests__/fixtures";

let fx: Fixture;
const saved = { dir: process.env.CONTENT_DIR, feed: process.env.POSTS_PER_PAGE, archive: process.env.ARCHIVE_POSTS_PER_PAGE };

beforeAll(() => {
  fx = createFixture();
  process.env.CONTENT_DIR = fx.root;
  // Page sizes are read when lib/pagination is first imported (below, dynamically).
  process.env.POSTS_PER_PAGE = "2";
  process.env.ARCHIVE_POSTS_PER_PAGE = "3";
  for (let i = 1; i <= 7; i++) {
    const d = `2026-12-${String(i + 10).padStart(2, "0")}`;
    writePair(fx, `post-${i}`, i % 2 ? `yazi-${i}` : null, { companies: ["acme"], topics: ["pricing"], publishedAt: d, updatedAt: d, models: [] });
  }
  fx.write("posts/en/draft-post.mdx", mdx(validFrontmatter({ translationKey: "draft-post", draft: true, models: [] })));
});

afterAll(() => {
  for (const [k, v] of [["CONTENT_DIR", saved.dir], ["POSTS_PER_PAGE", saved.feed], ["ARCHIVE_POSTS_PER_PAGE", saved.archive]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fx.cleanup();
});

describe("page set", () => {
  it("listSitePages and the content site index agree on every page and its indexability", async () => {
    const { resetContentStoreCache } = await import("@/lib/content/store");
    resetContentStoreCache();
    const { listSitePages, alternatesOf } = await import("@/lib/site-pages");
    const { readContent } = await import("@/lib/content/repository");
    const { hreflangs, isIndexable } = await import("@/views/shared/metadata");
    const { pageGraph } = await import("@/views/shared/structured-data");
    const { LANGS } = await import("@/lib/content/config");

    const pages = listSitePages();
    const snapshot = readContent({ root: fx.root, includeDrafts: false });
    const fromRoutes = pages.map((p) => `${p.lang} ${p.path} ${p.indexable}`).sort();
    const fromContent = LANGS.flatMap((l) => snapshot.siteIndex.pages(l).map((p) => `${p.lang} ${p.path} ${p.indexable}`)).sort();
    expect(fromContent).toEqual(fromRoutes);

    // Pagination is really exercised: 7 en posts, 2 per feed page, 3 per archive page.
    const paths = new Set(pages.map((p) => p.path));
    for (const p of ["/page/2/", "/page/4/", "/blog/", "/blog/page/3/", "/acme/page/4/", "/topics/pricing/page/4/", "/tr/page/2/", "/tr/blog/page/2/"]) {
      expect(paths.has(p), p).toBe(true);
    }
    for (const p of ["/page/5/", "/blog/page/4/", "/tr/page/3/", "/tr/blog/page/3/", "/page/1/", "/blog/draft-post/"]) expect(paths.has(p), p).toBe(false);

    for (const page of pages) {
      const label = `${page.lang} ${page.path}`;
      // HTML robots and the sitemap read the same rule.
      expect(isIndexable(page.lang, { page: page.ref }), label).toBe(page.indexable);
      // Sitemap alternates are the page's hreflang set (none when noindex).
      const alt = Object.fromEntries(alternatesOf(page).map((a) => [a.hreflang, a.url]));
      expect(alt, label).toEqual(hreflangs(page.lang, { page: page.ref }) ?? {});
      // JSON-LD exactly on indexable pages.
      expect(pageGraph(page.lang, page.ref) !== null, label).toBe(page.indexable);
      // Continuation pages are self-referencing only (no cross-language equivalent).
      if (/\/page\/\d+\/$/.test(page.path)) expect(Object.keys(alt), label).toEqual(page.lang === "en" ? [page.lang, "x-default"] : [page.lang]);
    }
  }, 60_000); // reads and renders the real library
});
