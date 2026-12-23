/**
 * A1 + A3: crawlability and hreflang, as a non-rendering crawler sees the
 * export. For the real export and every SEO fixture build:
 *
 * - start at / and /tr/, follow only raw-HTML <a href> links, obey robots.txt
 *   (Googlebot) and robots meta; the set of reachable indexable URLs must equal
 *   the sitemap's <loc> set exactly;
 * - every internal link answers 200 directly (no link to a redirect or a 404);
 * - every indexable page has exactly one absolute, self-referencing canonical;
 * - hreflang per https://developers.google.com/search/docs/specialty/international/localized-versions:
 *   absolute URLs, valid ISO 639-1 codes (+ x-default), self-reference,
 *   reciprocity, x-default present, HTML set = sitemap set, targets indexable
 *   and self-canonical, <html lang> = the page's own hreflang code, and a page
 *   never canonicalises into the other language tree;
 * - titles and meta descriptions are unique across indexable pages.
 */
import { expect, test } from "@playwright/test";
import { crawl, fetchRaw, indexableRecord, isNoindex, parseSitemap } from "../support/seo.mjs";
import { SITE_ORIGIN, SITES } from "./site";

type Rec = {
  path: string;
  status?: number;
  location?: string;
  xRobots?: string;
  blocked?: boolean;
  from: Set<string>;
  page?: ReturnType<typeof import("../support/seo.mjs").parsePage>;
};

const O = SITE_ORIGIN;
const langOfPath = (p: string) => (p === "/tr/" || p.startsWith("/tr/") ? "tr" : "en");
const HREFLANG = /^(x-default|[a-z]{2}(-[A-Z][a-z]{3})?(-[A-Z]{2})?)$/i;

for (const site of SITES) {
  test.describe(`${site.name}: crawl`, () => {
    test.describe.configure({ mode: "serial" });
    let pages: Map<string, Rec>;
    let sitemap: ReturnType<typeof parseSitemap>;
    let indexable: Rec[];

    test.beforeAll(async () => {
      if (site.build) expect(site.build.exitCode, `fixture build failed, see ${site.build.log}`).toBe(0);
      const r = await crawl({ base: site.base, origin: O });
      expect(r.errors).toEqual([]);
      pages = r.pages as Map<string, Rec>;
      sitemap = parseSitemap((await fetchRaw(site.base, "/sitemap.xml")).text);
      indexable = [...pages.values()].filter((p) => indexableRecord(p, O));
    });

    test("reachable indexable URLs (raw <a href>, no JS) equal the sitemap exactly", () => {
      const reached = new Set(indexable.map((p) => O + p.path));
      const listed = new Set(sitemap.map((e) => e.loc));
      expect(listed.size, "sitemap is not empty").toBeGreaterThan(0);
      expect([...listed].filter((u) => !reached.has(u)), "in the sitemap but not reachable by following links (orphans)").toEqual([]);
      expect([...reached].filter((u) => !listed.has(u)), "reachable and indexable but missing from the sitemap").toEqual([]);
      expect(sitemap.length, "no duplicate <loc>").toBe(listed.size);
    });

    test("no crawled URL is blocked by robots.txt and every internal link answers 200 without a redirect", () => {
      const bad = [...pages.values()]
        .filter((p) => p.blocked || p.status !== 200)
        .map((p) => `${p.blocked ? "blocked by robots.txt" : p.status}${p.location ? ` -> ${p.location}` : ""} ${p.path} (linked from ${[...p.from].slice(0, 3).join(", ")})`);
      expect(bad).toEqual([]);
    });

    test("no URL is reachable in two forms (query strings, index.html, missing slash, uppercase, //)", () => {
      const bad = [...pages.keys()].filter((p) => /[?#]|index\.html$|[A-Z]|\/\/|[^/]$/.test(p) && !/\.(xml|txt|png)$/.test(p));
      expect(bad, "internal links must use the one canonical form of each URL").toEqual([]);
    });

    test("every indexable page has exactly one absolute self-referencing canonical", () => {
      const bad: string[] = [];
      for (const p of [...pages.values()].filter((r) => r.status === 200 && r.page && !isNoindex([...r.page.robots, r.xRobots ?? ""]))) {
        const c = p.page!.canonicals;
        if (c.length !== 1) bad.push(`${p.path}: ${c.length} canonical tags`);
        else if (c[0] !== O + p.path) bad.push(`${p.path}: canonical ${c[0]} is not the page itself (${O + p.path})`);
      }
      expect(bad).toEqual([]);
    });

    test("a page never canonicalises into the other language tree, and <html lang> matches its tree", () => {
      const bad: string[] = [];
      for (const p of [...pages.values()].filter((r) => r.page)) {
        const lang = langOfPath(p.path);
        for (const c of p.page!.canonicals) {
          const cl = langOfPath(new URL(c).pathname);
          if (cl !== lang) bad.push(`${p.path} (${lang}) canonical -> ${c} (${cl})`);
        }
        if (p.page!.htmlLang !== lang) bad.push(`${p.path}: <html lang="${p.page!.htmlLang}"> in the ${lang} tree`);
      }
      expect(bad).toEqual([]);
    });

    test("hreflang: absolute, valid codes, self-reference, reciprocity, x-default, targets indexable and self-canonical", () => {
      const bad: string[] = [];
      const byUrl = new Map(indexable.map((p) => [O + p.path, p]));
      const fmt = (set: { hreflang: string; href: string }[]) => set.map((a) => `${a.hreflang.toLowerCase()}=${a.href}`).sort().join(" ");
      for (const p of [...pages.values()].filter((r) => r.page)) {
        const set = p.page!.hreflangs;
        const self = O + p.path;
        if (!indexableRecord(p, O)) {
          if (set.length) bad.push(`${p.path}: noindex page carries hreflang links`);
          continue;
        }
        if (!set.length) {
          bad.push(`${p.path}: indexable page without hreflang (expected at least a self-reference)`);
          continue;
        }
        const codes = set.map((a) => a.hreflang.toLowerCase());
        if (new Set(codes).size !== codes.length) bad.push(`${p.path}: duplicate hreflang codes ${codes.join(",")}`);
        for (const a of set) {
          if (!HREFLANG.test(a.hreflang)) bad.push(`${p.path}: invalid hreflang code "${a.hreflang}"`);
          if (!/^https:\/\//.test(a.href) || !a.href.startsWith(O + "/")) bad.push(`${p.path}: hreflang ${a.hreflang} href is not absolute on ${O}: ${a.href}`);
          if (a.hreflang !== "x-default" && langOfPath(new URL(a.href).pathname) !== a.hreflang.slice(0, 2).toLowerCase())
            bad.push(`${p.path}: hreflang ${a.hreflang} points into the other tree: ${a.href}`);
        }
        const own = set.find((a) => a.href === self && a.hreflang !== "x-default");
        if (!own) bad.push(`${p.path}: hreflang set does not reference the page itself`);
        else if (own.hreflang.toLowerCase() !== p.page!.htmlLang) bad.push(`${p.path}: own hreflang "${own.hreflang}" differs from <html lang="${p.page!.htmlLang}">`);
        // x-default is optional for Google; the site's rule: present exactly when an English version is, pointing at it.
        const en = set.find((a) => a.hreflang.toLowerCase() === "en");
        const xd = set.find((a) => a.hreflang.toLowerCase() === "x-default");
        if (Boolean(en) !== Boolean(xd) || (en && xd && en.href !== xd.href)) bad.push(`${p.path}: x-default must exist exactly when an en version does, and equal it`);
        for (const a of set) {
          const t = byUrl.get(a.href);
          if (!t) {
            bad.push(`${p.path}: hreflang ${a.hreflang} target ${a.href} is not a reachable indexable self-canonical page`);
            continue;
          }
          if (fmt(t.page!.hreflangs) !== fmt(set)) bad.push(`${p.path}: hreflang set not reciprocated by ${a.href}`);
        }
      }
      expect(bad).toEqual([]);
    });

    test("hreflang in the HTML equals the sitemap's xhtml:link alternates for every URL", () => {
      const bad: string[] = [];
      const fmt = (set: { hreflang: string; href: string }[]) => set.map((a) => `${a.hreflang.toLowerCase()}=${a.href}`).sort().join(" ");
      const byUrl = new Map(indexable.map((p) => [O + p.path, p]));
      for (const e of sitemap) {
        const p = byUrl.get(e.loc);
        if (!p) continue; // reported by the sitemap-equality test
        if (fmt(e.alternates) !== fmt(p.page!.hreflangs)) bad.push(`${e.loc}: sitemap [${fmt(e.alternates)}] vs HTML [${fmt(p.page!.hreflangs)}]`);
      }
      expect(bad).toEqual([]);
    });

    test("titles and meta descriptions are present, single and unique across indexable pages", () => {
      const bad: string[] = [];
      const seenT = new Map<string, string>();
      const seenD = new Map<string, string>();
      for (const p of indexable) {
        const { titles, descriptions } = p.page!;
        if (titles.length !== 1 || !titles[0].trim()) bad.push(`${p.path}: ${titles.length} <title> (or empty)`);
        if (descriptions.length !== 1 || !descriptions[0].trim()) bad.push(`${p.path}: ${descriptions.length} meta description(s) (or empty)`);
        const t = titles[0] ?? "";
        const d = descriptions[0] ?? "";
        if (t !== t.trim() || d !== d.trim()) bad.push(`${p.path}: title or description has leading/trailing whitespace`);
        if (seenT.has(t)) bad.push(`${p.path}: duplicate title of ${seenT.get(t)}: "${t}"`);
        if (seenD.has(d)) bad.push(`${p.path}: duplicate description of ${seenD.get(d)}`);
        seenT.set(t, p.path);
        seenD.set(d, p.path);
      }
      expect(bad).toEqual([]);
    });

    test("exactly one h1 on every indexable page", () => {
      const bad = indexable.filter((p) => p.page!.h1s.length !== 1).map((p) => `${p.path}: ${p.page!.h1s.length} h1`);
      expect(bad).toEqual([]);
    });
  });
}
