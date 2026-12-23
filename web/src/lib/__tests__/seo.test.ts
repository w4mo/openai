import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetContentStoreCache } from "@/lib/content/store";
import { getAllPosts } from "@/lib/content";
import { buildRssFeed, FEED_LIMIT, rfc822 } from "@/lib/seo/feed";
import { buildLlmsTxt } from "@/lib/seo/llms";
import { AI_SEARCH_CRAWLERS, AI_TRAINING_CRAWLERS, buildRobotsTxt } from "@/lib/seo/robots";
import { buildSitemapXml } from "@/lib/seo/sitemap";
import { xmlEscape } from "@/lib/seo/xml";
import { alternatesOf, listSitePages, newestDate } from "@/lib/site-pages";
import { hreflangs } from "@/views/shared/metadata";
import { pageGraph } from "@/views/shared/structured-data";
import { stringify } from "yaml";
import { createFixture, mdx, model, validFrontmatter, writePair, type Fixture } from "@/lib/content/__tests__/fixtures";

let fx: Fixture;
let prevDir: string | undefined;
beforeEach(() => {
  fx = createFixture();
  prevDir = process.env.CONTENT_DIR;
  process.env.CONTENT_DIR = fx.root;
  resetContentStoreCache();
});
afterEach(() => {
  if (prevDir === undefined) delete process.env.CONTENT_DIR;
  else process.env.CONTENT_DIR = prevDir;
  resetContentStoreCache();
  fx.cleanup();
});

const find = (pages: ReturnType<typeof listSitePages>, path: string) => pages.find((p) => p.path === path);

/** acme-one is thin (no data, no posts); beta-one has 3+ facts so it is not thin. */
function populate() {
  fx.write("entities/models/beta-one.json", model("beta-one", "beta", {
    releaseDate: "2026-06-01",
    contextWindowTokens: 200000,
    pricing: { inputPerMTok: 1, outputPerMTok: 2, currency: "USD", asOf: "2026-11-15", sourceUrl: "https://beta.test/p" },
  }));
  writePair(fx, "hello-world", "merhaba-dunya", { models: [], companies: ["acme"], topics: ["pricing"], updatedAt: "2026-12-10" });
  fx.write("posts/en/english-only.mdx", mdx(validFrontmatter({ translationKey: "english-only", topics: ["safety"], models: [], updatedAt: "2026-12-12" })));
}

describe("listSitePages", () => {
  it("lists the static and index pages in both languages even with no posts", () => {
    const pages = listSitePages();
    for (const path of ["/", "/tr/", "/models/", "/tr/models/", "/compare/", "/pricing/", "/about/", "/tr/methodology/", "/corrections/"]) {
      expect(find(pages, path), path).toBeDefined();
    }
    expect(pages.some((p) => p.path.includes("__none__"))).toBe(false);
    expect(new Set(pages.map((p) => p.path)).size).toBe(pages.length);
    expect(pages.every((p) => p.path.endsWith("/") && p.url.startsWith("https://") && p.url.endsWith(p.path))).toBe(true);
  });

  it("uses real dates and omits them for static pages", () => {
    populate();
    const pages = listSitePages();
    expect(find(pages, "/blog/hello-world/")!.lastmod).toBe("2026-12-10");
    expect(find(pages, "/models/beta-one/")!.lastmod).toBe("2026-11-15");
    expect(find(pages, "/pricing/")!.lastmod).toBe("2026-11-15");
    expect(find(pages, "/acme/")!.lastmod).toBe("2026-12-12");
    expect(find(pages, "/about/")!.lastmod).toBeUndefined();
    expect(find(pages, "/tr/corrections/")!.lastmod).toBeUndefined();
  });

  it("dates a company page by its hub overview too, the same value in the sitemap and in JSON-LD", () => {
    populate();
    const hub = (lang: string, updatedAt: string) =>
      `---\n${stringify({
        lang,
        company: "acme",
        updatedAt,
        description: "Acme in brief: what it offers, its models and prices, and recent changes, from its own pages.",
        summary: ["Acme makes the Acme models.", "Its API is billed per token."],
        sources: [
          { title: "Acme about", url: "https://acme.test/about", retrievedAt: updatedAt },
          { title: "Acme pricing", url: "https://acme.test/pricing", retrievedAt: updatedAt },
        ],
      })}---\n\nAcme is a company.\n\n## One\n\nText.\n`;
    fx.write("hubs/en/acme.mdx", hub("en", "2026-12-20"));
    resetContentStoreCache();
    const pages = listSitePages();
    // English: the hub is newer than the posts (2026-12-12); Turkish has no hub, so it keeps its post date.
    expect(find(pages, "/acme/")!.lastmod).toBe("2026-12-20");
    expect(find(pages, "/tr/acme/")!.lastmod).toBe("2026-12-10");
    const webPage = (lang: "en" | "tr") =>
      pageGraph(lang, { type: "company", slug: "acme" })!["@graph"].find((n) => n["@type"] === "ItemPage")!;
    expect(webPage("en").dateModified).toBe("2026-12-20T00:00:00+03:00");
    expect(webPage("tr").dateModified).toBe("2026-12-10T00:00:00+03:00");
    // The covered company stays name/url/sameAs only.
    const company = pageGraph("en", { type: "company", slug: "acme" })!["@graph"].find((n) => n["@id"].endsWith("/acme/#company"))!;
    expect(Object.keys(company).sort()).toEqual(["@id", "@type", "name", "sameAs", "url"]);
  });

  it("marks thin model pages not indexable", () => {
    populate();
    const pages = listSitePages();
    expect(find(pages, "/models/acme-one/")!.indexable).toBe(false);
    expect(find(pages, "/models/beta-one/")!.indexable).toBe(true);
    expect(find(pages, "/models/")!.indexable).toBe(true);
  });

  it("only lists topics and translations that exist", () => {
    populate();
    const pages = listSitePages();
    expect(find(pages, "/topics/pricing/")).toBeDefined();
    expect(find(pages, "/tr/topics/pricing/")).toBeDefined();
    expect(find(pages, "/topics/safety/")).toBeDefined();
    expect(find(pages, "/tr/topics/safety/")).toBeUndefined();
    expect(find(pages, "/tr/blog/merhaba-dunya/")).toBeDefined();
    expect(find(pages, "/tr/blog/english-only/")).toBeUndefined();
  });

  it("includes registered comparisons in both languages", () => {
    fx.write("entities/comparisons/acme-vs-beta.json", { id: "acme-vs-beta", kind: "companies", items: ["acme", "beta"], intro: { en: "i", tr: "g" } });
    const pages = listSitePages();
    expect(find(pages, "/compare/acme-vs-beta/")).toBeDefined();
    expect(find(pages, "/tr/compare/acme-vs-beta/")).toBeDefined();
  });
});

describe("alternates", () => {
  it("are reciprocal, include x-default -> en, and equal the HTML hreflang set (a page without an equivalent lists itself)", () => {
    populate();
    const pages = listSitePages();
    const en = find(pages, "/blog/hello-world/")!;
    const tr = find(pages, "/tr/blog/merhaba-dunya/")!;
    expect(alternatesOf(en)).toEqual([
      { hreflang: "en", url: en.url },
      { hreflang: "tr", url: tr.url },
      { hreflang: "x-default", url: en.url },
    ]);
    expect(alternatesOf(tr)).toEqual(alternatesOf(en));
    const only = find(pages, "/blog/english-only/")!;
    expect(alternatesOf(only)).toEqual([
      { hreflang: "en", url: only.url },
      { hreflang: "x-default", url: only.url },
    ]);
    for (const page of pages) {
      const html = hreflangs(page.lang, { page: page.ref }) ?? {};
      expect(Object.fromEntries(alternatesOf(page).map((a) => [a.hreflang, a.url]))).toEqual(html);
    }
  });

  it("do not point to a non-indexable page", () => {
    populate();
    const pages = listSitePages();
    expect(alternatesOf(find(pages, "/models/acme-one/")!)).toEqual([]);
    expect(find(pages, "/models/acme-one/")!.ref).toMatchObject({ thinLangs: ["en", "tr"] });
  });
});

describe("buildSitemapXml", () => {
  it("lists indexable pages only, once each, with lastmod and hreflang", () => {
    populate();
    const xml = buildSitemapXml(listSitePages());
    const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs).toContain("https://openai.com.tr/blog/hello-world/");
    expect(locs).not.toContain("https://openai.com.tr/models/acme-one/");
    expect(locs.some((l) => l.includes("404"))).toBe(false);
    expect(xml).toContain("<lastmod>2026-12-10T00:00:00+03:00</lastmod>");
    expect(xml).toContain('hreflang="x-default" href="https://openai.com.tr/blog/hello-world/"');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const about = xml.split("<url>").find((u) => u.includes("/about/</loc>"))!;
    expect(about).not.toContain("<lastmod>");
  });

  it("honours NEXT_PUBLIC_SITE_URL", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.test/";
    try {
      expect(buildSitemapXml(listSitePages())).toContain("<loc>https://example.test/</loc>");
    } finally {
      delete process.env.NEXT_PUBLIC_SITE_URL;
    }
  });
});

describe("buildRssFeed", () => {
  it("emits the newest posts first with absolute links, dates and language", () => {
    populate();
    writePair(fx, "older-one", null, { publishedAt: "2026-11-01", updatedAt: "2026-11-02", models: [] });
    const xml = buildRssFeed("en", getAllPosts("en"));
    expect(xml).toContain("<language>en</language>");
    expect(xml).toContain('<atom:link href="https://openai.com.tr/feed.xml" rel="self" type="application/rss+xml" />');
    const links = [...xml.matchAll(/<item>[\s\S]*?<link>(.*?)<\/link>/g)].map((m) => m[1]);
    expect(links[links.length - 1]).toBe("https://openai.com.tr/blog/older-one/");
    expect(xml).toContain(`<pubDate>${rfc822("2026-12-01")}</pubDate>`);
    expect(rfc822("2026-12-01")).toBe("Mon, 30 Nov 2026 21:00:00 GMT");
    expect(xml).toContain("<guid isPermaLink=\"true\">https://openai.com.tr/blog/hello-world/</guid>");
    expect(xml).toContain("- First point.");
    expect(buildRssFeed("tr", getAllPosts("tr"))).toContain("https://openai.com.tr/tr/feed.xml");
  });

  it("caps the item count and survives an empty list", () => {
    const posts = Array.from({ length: FEED_LIMIT + 5 }, (_, i) => ({
      slug: `p-${i}`, lang: "en", title: `T${i}`, description: "d", summary: [], publishedAt: "2026-12-01", updatedAt: "2026-12-01",
    }));
    const xml = buildRssFeed("en", posts as never);
    expect(xml.match(/<item>/g)).toHaveLength(FEED_LIMIT);
    const empty = buildRssFeed("tr", []);
    expect(empty).toContain("<channel>");
    expect(empty).not.toContain("<item>");
    expect(empty).not.toContain("lastBuildDate");
  });

  it("escapes markup in titles", () => {
    const post = { slug: "a", lang: "en", title: "A & B <c>", description: "x", summary: [], publishedAt: "2026-12-01", updatedAt: "2026-12-01" };
    expect(buildRssFeed("en", [post as never])).toContain("<title>A &amp; B &lt;c&gt;</title>");
    expect(xmlEscape("a\u0001b")).toBe("ab");
  });
});

describe("dates on both sides of midnight UTC (content dates are Europe/Istanbul days)", () => {
  // 00:30 on 23 December in Istanbul, still 22 December in UTC; and 23:30 on the 22nd in Istanbul.
  const AFTER_IST_MIDNIGHT = Date.parse("2026-12-22T21:30:00Z");
  const BEFORE_IST_MIDNIGHT = Date.parse("2026-12-22T20:30:00Z");
  const post = { slug: "a", lang: "en", title: "A", description: "x", summary: [], publishedAt: "2026-12-23", updatedAt: "2026-12-23" };

  it("an article dated today in Istanbul is not in the future for a UTC reader: sitemap, RSS", () => {
    populate();
    writePair(fx, "today-in-istanbul", null, { publishedAt: "2026-12-23", updatedAt: "2026-12-23", models: [] });
    const xml = buildSitemapXml(listSitePages(), { now: AFTER_IST_MIDNIGHT });
    const lastmods = [...xml.matchAll(/<lastmod>(.*?)<\/lastmod>/g)].map((m) => m[1]!);
    expect(lastmods).toContain("2026-12-23T00:00:00+03:00");
    for (const l of lastmods) expect(Date.parse(l), l).toBeLessThanOrEqual(AFTER_IST_MIDNIGHT);
    const rss = buildRssFeed("en", [post as never], FEED_LIMIT, { now: AFTER_IST_MIDNIGHT });
    expect(rss).toContain("<pubDate>Tue, 22 Dec 2026 21:00:00 GMT</pubDate>");
    expect(rss).toContain("<lastBuildDate>Tue, 22 Dec 2026 21:00:00 GMT</lastBuildDate>");
  });

  it("a date after today in Istanbul is never emitted in the future (clamped to the build instant)", () => {
    populate();
    writePair(fx, "tomorrow", null, { publishedAt: "2026-12-10", updatedAt: "2026-12-23", models: [] });
    const xml = buildSitemapXml(listSitePages(), { now: BEFORE_IST_MIDNIGHT });
    for (const [, l] of xml.matchAll(/<lastmod>(.*?)<\/lastmod>/g)) expect(Date.parse(l!), l).toBeLessThanOrEqual(BEFORE_IST_MIDNIGHT);
    const rss = buildRssFeed("en", [post as never], FEED_LIMIT, { now: BEFORE_IST_MIDNIGHT });
    expect(rss).toContain("<pubDate>Tue, 22 Dec 2026 20:30:00 GMT</pubDate>");
  });
});

describe("buildLlmsTxt", () => {
  it("follows the llms.txt shape with links from content, and does not crash when empty", () => {
    const empty = buildLlmsTxt("en", listSitePages());
    expect(empty.startsWith("# Model Ledger\n")).toBe(true);
    expect(empty).toContain("> ");
    expect(empty).not.toContain("## Latest articles");

    populate();
    resetContentStoreCache();
    const txt = buildLlmsTxt("en", listSitePages());
    expect(txt).toContain("## Companies");
    expect(txt).toContain("(https://openai.com.tr/acme/)");
    expect(txt).toContain("## Latest articles");
    expect(txt).toContain("(https://openai.com.tr/blog/hello-world/)");
    expect(txt).not.toContain("merhaba-dunya");
    expect(buildLlmsTxt("tr", listSitePages())).toContain("(https://openai.com.tr/tr/blog/merhaba-dunya/)");
  });
});

describe("buildRobotsTxt", () => {
  it("allows everything, names the AI crawlers and links the sitemap", () => {
    const txt = buildRobotsTxt("https://openai.com.tr");
    expect(txt).toMatch(/^User-agent: \*\nAllow: \/$/m);
    expect(txt).not.toMatch(/^Disallow:/m);
    expect(txt).toContain("Sitemap: https://openai.com.tr/sitemap.xml");
    for (const bot of [...AI_SEARCH_CRAWLERS, ...AI_TRAINING_CRAWLERS]) expect(txt).toContain(`User-agent: ${bot}\n`);
    expect(txt).not.toMatch(/^Disallow: \/\s*$/m);
  });
});

describe("newestDate", () => {
  it("picks the newest and ignores gaps", () => {
    expect(newestDate(["2026-01-02", undefined, "2026-03-01", null])).toBe("2026-03-01");
    expect(newestDate([])).toBeUndefined();
  });
});
