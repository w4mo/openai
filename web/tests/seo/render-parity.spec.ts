/**
 * A2: rendered vs raw parity. For one page of every type in each language of
 * the real export (plus the hostile-text articles of seo-hostile), the SEO
 * facts a non-rendering crawler reads from the raw HTML (JavaScript disabled)
 * must equal what a JavaScript-enabled browser shows after hydration and
 * Next's prefetches have settled: title, meta description, canonical, hreflang
 * set, robots meta, <html lang>, h1, main text and JSON-LD. Nothing may be
 * injected, removed or changed client-side
 * (https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics).
 */
import { expect, test, type Browser } from "@playwright/test";
import { discoverPages, type SitePage } from "../support/site";
import { fixtureSite, REAL, type Site } from "./site";

async function snapshot(browser: Browser, url: string, js: boolean) {
  const ctx = await browser.newContext({ javaScriptEnabled: js });
  const page = await ctx.newPage();
  const res = await page.goto(url, { waitUntil: "load" });
  if (js) await page.waitForLoadState("networkidle");
  const facts = await page.evaluate(() => {
    const attr = (sel: string, a: string) => [...document.querySelectorAll(sel)].map((e) => e.getAttribute(a));
    const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    return {
      title: document.title,
      titles: document.querySelectorAll("title").length,
      description: attr('meta[name="description"]', "content"),
      robots: attr('meta[name="robots"]', "content"),
      canonical: attr('link[rel="canonical"]', "href"),
      hreflang: [...document.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.getAttribute("hreflang")}=${l.getAttribute("href")}`).sort(),
      og: [...document.querySelectorAll('meta[property^="og:"], meta[property^="article:"], meta[name^="twitter:"]')].map((m) => `${m.getAttribute("property") ?? m.getAttribute("name")}=${m.getAttribute("content")}`).sort(),
      lang: document.documentElement.lang,
      h1: [...document.querySelectorAll("h1")].map((h) => norm(h.textContent)),
      // textContent, not innerText: independent of layout, CSS and visibility.
      main: norm(document.querySelector("main")?.textContent),
      links: [...document.querySelectorAll("main a[href]")].map((a) => a.getAttribute("href")),
      jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent),
    };
  });
  await ctx.close();
  return { status: res?.status(), ...facts };
}

function pick(site: Site): SitePage[] {
  const pages = discoverPages(site.outDir);
  const seen = new Set<string>();
  const out: SitePage[] = [];
  for (const p of pages) {
    const key = `${p.lang}:${p.type}:${p.pageNumber ? "n" : "1"}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

const hostile = fixtureSite("seo-hostile");
const targets: { site: Site; page: SitePage }[] = [
  ...pick(REAL).map((page) => ({ site: REAL, page })),
  ...discoverPages(hostile.outDir)
    .filter((p) => /\/(markup-in-title|emoji-and-rtl|akilli-tirnaklar|seo-baslik-60)\/$/.test(p.url))
    .map((page) => ({ site: hostile, page })),
];

for (const { site, page } of targets) {
  test(`${site.name} ${page.url} (${page.lang} ${page.type}${page.pageNumber ? ` page ${page.pageNumber}` : ""}): raw HTML equals the hydrated DOM for every SEO fact`, async ({ browser }) => {
    const raw = await snapshot(browser, site.base + page.url, false);
    const rendered = await snapshot(browser, site.base + page.url, true);
    expect(raw.status).toBe(200);
    expect(raw.titles, "exactly one <title> in the raw HTML").toBe(1);
    expect(rendered.titles, "exactly one <title> after hydration").toBe(1);
    for (const k of ["title", "description", "robots", "canonical", "hreflang", "og", "lang", "h1", "main", "links", "jsonLd"] as const) {
      expect(rendered[k], `${k} changed client-side`).toEqual(raw[k]);
    }
  });
}
