/**
 * A5 + A6: robots.txt semantics, sitemap, RSS feeds and llms.txt, for the real
 * export and every SEO fixture.
 *
 * - robots.txt is evaluated with robots-parser (Google's grouping and
 *   longest-match rules, https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt)
 *   for Googlebot, Bingbot, GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot and
 *   a generic bot: every sitemap URL, /_next/static/ assets and /og/ images
 *   are fetchable; the Sitemap: line is absolute on the canonical origin.
 * - XML is parsed by the browser's DOMParser (a conforming XML parser), not by
 *   regular expressions.
 * - Sitemap: lastmod is a W3C date, not in the future, and for every article
 *   equals its JSON-LD dateModified / article:modified_time; URL count and
 *   size stay inside Google's limits (https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).
 * - Feeds: RFC 822 dates not in the future, items newest first, GUID =
 *   permalink = the article's canonical URL (stable), titles round-trip
 *   Turkish letters, `&` and `<` exactly.
 * - llms.txt: every page link is an indexable sitemap URL.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { postUrl } from "@/lib/routes";
import { siteToday } from "@/lib/site-dates";
import { loadContent } from "../support/content";
import { fetchRaw, parsePage, ROBOTS_AGENTS, robotsFor } from "../support/seo.mjs";
import { SITE_ORIGIN, SITES } from "./site";

const O = SITE_ORIGIN;
// Content dates are Europe/Istanbul days (lib/site-dates.ts); every emitted date must be an instant
// at or before now (the build ran before the test), read with its offset, not as a UTC calendar day.
const NOW = Date.now();
const W3C_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** Parses XML in the browser; returns a serialisable summary or the parser error. */
async function parseXml(page: Page, xml: string) {
  return page.evaluate((src) => {
    const doc = new DOMParser().parseFromString(src, "application/xml");
    const err = doc.getElementsByTagName("parsererror")[0];
    if (err) return { error: err.textContent ?? "parsererror" };
    const text = (el: Element | null | undefined) => el?.textContent ?? null;
    const root = doc.documentElement;
    if (root.localName === "urlset" || root.localName === "sitemapindex") {
      return {
        root: root.localName,
        ns: root.namespaceURI,
        urls: [...root.getElementsByTagNameNS("http://www.sitemaps.org/schemas/sitemap/0.9", "url")].map((u) => ({
          loc: text(u.getElementsByTagNameNS("http://www.sitemaps.org/schemas/sitemap/0.9", "loc")[0]),
          lastmod: text(u.getElementsByTagNameNS("http://www.sitemaps.org/schemas/sitemap/0.9", "lastmod")[0]),
          alternates: [...u.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "link")].map((l) => ({ hreflang: l.getAttribute("hreflang"), href: l.getAttribute("href") })),
        })),
      };
    }
    const channel = root.getElementsByTagName("channel")[0];
    return {
      root: root.localName,
      version: root.getAttribute("version"),
      language: text(channel?.getElementsByTagName("language")[0]),
      lastBuildDate: text([...(channel?.children ?? [])].find((c) => c.localName === "lastBuildDate")),
      items: [...root.getElementsByTagName("item")].map((i) => ({
        title: text(i.getElementsByTagName("title")[0]),
        link: text(i.getElementsByTagName("link")[0]),
        guid: text(i.getElementsByTagName("guid")[0]),
        guidPermaLink: i.getElementsByTagName("guid")[0]?.getAttribute("isPermaLink") ?? null,
        pubDate: text(i.getElementsByTagName("pubDate")[0]),
        description: text(i.getElementsByTagName("description")[0]),
      })),
    };
  }, xml);
}

const RFC822 = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} (GMT|[+-]\d{4})$/;

for (const site of SITES) {
  test.describe(`${site.name}: robots.txt, sitemap, feeds, llms.txt`, () => {
    const get = (p: string) => fetchRaw(site.base, p);

    test("robots.txt lets every listed crawler fetch every sitemap URL, /_next/static/ assets and /og/ images; Sitemap: is absolute on the canonical origin", async () => {
      const robotsTxt = (await get("/robots.txt")).text;
      const robots = robotsFor(O, robotsTxt);
      expect(robots.getSitemaps(), "Sitemap lines").toEqual([`${O}/sitemap.xml`]);
      const sitemap = (await get("/sitemap.xml")).text;
      const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      const home = (await get("/")).text;
      const asset = home.match(/\/_next\/static\/[^"']+\.js/)?.[0];
      expect(asset, "home references a /_next/static/ script").toBeTruthy();
      const urls = [...locs, O + asset, `${O}/og/en/default.png`, `${O}/og/tr/default.png`, `${O}/feed.xml`, `${O}/llms.txt`];
      const bad: string[] = [];
      for (const agent of ROBOTS_AGENTS) for (const u of urls) if (!robots.isAllowed(u, agent)) bad.push(`${agent} may not fetch ${u}`);
      expect(bad).toEqual([]);
      expect(Buffer.byteLength(robotsTxt), "robots.txt under Google's 500 KiB limit").toBeLessThan(500 * 1024);
    });

    test("sitemap.xml parses as XML (urlset, sitemap namespace), lastmod is a W3C date not in the future, and limits are respected", async ({ page }) => {
      const raw = await get("/sitemap.xml");
      expect(raw.status).toBe(200);
      const xml = raw.text;
      const doc = await parseXml(page, xml);
      expect(doc).not.toHaveProperty("error");
      const sm = doc as { root: string; ns: string; urls: { loc: string; lastmod: string | null; alternates: { hreflang: string; href: string }[] }[] };
      expect(sm.root).toBe("urlset");
      expect(sm.ns).toBe("http://www.sitemaps.org/schemas/sitemap/0.9");
      const bad: string[] = [];
      for (const u of sm.urls) {
        if (!u.loc?.startsWith(O + "/")) bad.push(`<loc> not absolute on ${O}: ${u.loc}`);
        if (u.lastmod !== null && !W3C_DATE.test(u.lastmod)) bad.push(`${u.loc}: lastmod "${u.lastmod}" is not a W3C date`);
        if (u.lastmod && Date.parse(u.lastmod.length === 10 ? `${u.lastmod}T00:00:00+03:00` : u.lastmod) > NOW) bad.push(`${u.loc}: lastmod ${u.lastmod} is in the future`);
      }
      expect(bad).toEqual([]);
      // Google: at most 50,000 URLs and 50 MB uncompressed per sitemap file.
      expect(sm.urls.length, "URLs in one sitemap").toBeLessThanOrEqual(50_000);
      expect(Buffer.byteLength(xml), "bytes in one sitemap").toBeLessThanOrEqual(50 * 1024 * 1024);
    });

    test("sitemap lastmod of every article equals its JSON-LD dateModified and article:modified_time (and the content's updatedAt)", async ({ page }) => {
      const doc = (await parseXml(page, (await get("/sitemap.xml")).text)) as { urls: { loc: string; lastmod: string | null }[] };
      const c = loadContent(site.contentDir);
      const bad: string[] = [];
      for (const post of c.posts) {
        const loc = O + postUrl(post);
        const entry = doc.urls.find((u) => u.loc === loc);
        if (!entry) {
          bad.push(`${loc}: article missing from the sitemap`);
          continue;
        }
        const html = fs.readFileSync(path.join(site.outDir, decodeURIComponent(postUrl(post)), "index.html"), "utf8");
        const m = parsePage(html);
        const graph = m.jsonLd.flatMap((j) => {
          const d = JSON.parse(j);
          return d["@graph"] ?? [d];
        });
        const article = graph.find((n: Record<string, unknown>) => /Article/.test(String(n["@type"])));
        const day = (v: unknown) => String(v ?? "").slice(0, 10);
        const modified = m.ogAll.find(([k]) => k === "article:modified_time")?.[1];
        if (day(entry.lastmod) !== post.updatedAt) bad.push(`${loc}: lastmod ${entry.lastmod} != updatedAt ${post.updatedAt}`);
        if (day(article?.dateModified) !== day(entry.lastmod)) bad.push(`${loc}: JSON-LD dateModified ${article?.dateModified} != lastmod ${entry.lastmod}`);
        if (day(modified) !== day(entry.lastmod)) bad.push(`${loc}: article:modified_time ${modified} != lastmod ${entry.lastmod}`);
      }
      expect(bad).toEqual([]);
    });

    for (const [rel, lang] of [["/feed.xml", "en"], ["/tr/feed.xml", "tr"]] as const) {
      test(`${rel} parses as RSS 2.0; dates RFC 822 and not in the future; newest first; guid = link = canonical; titles round-trip exactly`, async ({ page }) => {
        const raw = await get(rel);
        expect(raw.status).toBe(200);
        expect(raw.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), "UTF-8 declaration").toBe(true);
        const doc = await parseXml(page, raw.text);
        expect(doc).not.toHaveProperty("error");
        const feed = doc as { root: string; version: string; language: string; lastBuildDate: string | null; items: { title: string; link: string; guid: string; guidPermaLink: string | null; pubDate: string; description: string }[] };
        expect([feed.root, feed.version, feed.language]).toEqual(["rss", "2.0", lang]);
        const c = loadContent(site.contentDir);
        const posts = c.postsIn(lang);
        const bad: string[] = [];
        const now = Date.now();
        if (feed.lastBuildDate && (!RFC822.test(feed.lastBuildDate) || Date.parse(feed.lastBuildDate) > now)) bad.push(`lastBuildDate ${feed.lastBuildDate}`);
        let prev = Infinity;
        for (const it of feed.items) {
          const post = posts.find((p) => O + postUrl(p) === it.link);
          if (!post) {
            bad.push(`item link ${it.link} is not an article of this language`);
            continue;
          }
          if (it.guid !== it.link || it.guidPermaLink !== "true") bad.push(`${it.link}: guid ${it.guid} (isPermaLink=${it.guidPermaLink}) is not the permalink`);
          if (it.title !== post.title.trim()) bad.push(`${it.link}: title "${it.title}" != "${post.title.trim()}"`);
          if (!RFC822.test(it.pubDate)) bad.push(`${it.link}: pubDate "${it.pubDate}" is not RFC 822`);
          const t = Date.parse(it.pubDate);
          if (t > now) bad.push(`${it.link}: pubDate in the future`);
          if (siteToday(t) !== post.publishedAt) bad.push(`${it.link}: pubDate ${it.pubDate} != publishedAt ${post.publishedAt}`);
          if (t > prev) bad.push(`${it.link}: not newest first`);
          prev = t;
          const page = parsePage(fs.readFileSync(path.join(site.outDir, decodeURIComponent(postUrl(post)), "index.html"), "utf8"));
          if (page.canonicals[0] !== it.link) bad.push(`${it.link}: the article's canonical is ${page.canonicals[0]}`);
        }
        expect(bad).toEqual([]);
        expect(feed.items.length, "feed lists the newest articles (max 30)").toBe(Math.min(30, posts.length));
      });
    }

    for (const rel of ["/llms.txt", "/tr/llms.txt"]) {
      test(`${rel}: UTF-8 text whose page links are all indexable sitemap URLs`, async () => {
        const raw = await get(rel);
        expect(raw.status).toBe(200);
        expect(raw.text.includes("�"), "no replacement characters").toBe(false);
        const locs = new Set([...(await get("/sitemap.xml")).text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
        const links = [...raw.text.matchAll(/\]\((\S+?)\)/g)].map((m) => m[1]);
        expect(links.length).toBeGreaterThan(0);
        const bad = links.filter((u) => !/\.(txt|xml)$/.test(u) && !locs.has(u));
        expect(bad, "llms.txt links to pages that are not indexable sitemap URLs").toEqual([]);
      });

      // Rule: llms.txt stays a short index as the library grows: the latest 30 articles
      // (LLMS_ARTICLE_LIMIT in src/lib/seo/llms.ts), current models only, and one-line notes
      // (comparisons carry their 120-160 character summary, never the full intro).
      test(`${rel}: bounded (latest 30 articles, current models only, short link notes)`, async () => {
        const text: string = (await get(rel)).text;
        const lang = rel.startsWith("/tr/") ? "tr" : "en";
        const c = loadContent(site.contentDir);
        const articleLinks = [...text.matchAll(/\]\((\S+?\/blog\/[^)]+)\)/g)].map((m) => m[1]);
        expect(articleLinks.length).toBe(Math.min(30, c.postsIn(lang).length));
        const modelLinks = [...text.matchAll(/\]\((\S+?\/models\/([^/)]+)\/)\)/g)].map((m) => decodeURIComponent(m[2]));
        const notCurrent = modelLinks.filter((slug) => c.models.find((m) => m.slug === slug)?.status !== "current");
        expect(notCurrent, "llms.txt lists only current models").toEqual([]);
        const long = text.split("\n").filter((l) => l.length > 500);
        expect(long, "llms.txt lines over 500 characters").toEqual([]);
      });
    }

    // Rule: the sitemap lists every indexable page of the export and nothing else, and its
    // hreflang alternates are reciprocal (each listed alternate lists the same set back).
    test("sitemap.xml lists exactly the indexable pages, with reciprocal hreflang sets", async ({ page }) => {
      const doc = (await parseXml(page, (await get("/sitemap.xml")).text)) as { urls: { loc: string; alternates: { hreflang: string; href: string }[] }[] };
      const indexable = new Set<string>();
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const abs = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (e.name !== "_next") walk(abs);
          } else if (e.name === "index.html") {
            const html = fs.readFileSync(abs, "utf8");
            if (/<meta name="robots" content="[^"]*noindex/.test(html)) continue;
            const rel = path.relative(site.outDir, path.dirname(abs)).split(path.sep).map(encodeURIComponent).join("/");
            indexable.add(`${O}/${rel ? `${rel}/` : ""}`);
          }
        }
      };
      walk(site.outDir);
      const locs = doc.urls.map((u) => u.loc);
      expect(new Set(locs).size, "no duplicate <loc>").toBe(locs.length);
      expect([...indexable].filter((u) => !locs.includes(u)), "indexable pages missing from the sitemap").toEqual([]);
      expect(locs.filter((u) => !indexable.has(u)), "sitemap URLs that are not indexable pages").toEqual([]);
      const byLoc = new Map(doc.urls.map((u) => [u.loc, u]));
      const key = (alts: { hreflang: string; href: string }[]) => alts.map((a) => `${a.hreflang}=${a.href}`).sort().join(" ");
      const bad: string[] = [];
      for (const u of doc.urls) {
        if (u.alternates.length === 0) continue;
        if (!u.alternates.some((a) => a.href === u.loc)) bad.push(`${u.loc}: does not list itself`);
        for (const a of u.alternates) {
          const other = byLoc.get(a.href);
          if (!other) bad.push(`${u.loc}: alternate ${a.href} is not in the sitemap`);
          else if (key(other.alternates) !== key(u.alternates)) bad.push(`${u.loc}: alternates differ from ${a.href}'s`);
        }
      }
      expect(bad).toEqual([]);
      expect(doc.urls.filter((u) => u.alternates.some((a) => a.hreflang === "tr")).length, "pages with a Turkish pair").toBeGreaterThan(0);
    });
  });
}
