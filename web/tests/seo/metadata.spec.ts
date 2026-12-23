/**
 * B: metadata robustness with hostile and extreme content, at the export level.
 *
 * seo-hostile (edge-cases + tests/fixtures/generators/seo.mjs `writeHostilePosts`):
 *   markup/quotes/ampersands, emoji + RTL marks, a very long word, padded
 *   title/description, seoTitle at 59/60 Turkish code points, plain titles at
 *   the 45/46 suffix boundary and a 60-character Turkish title; plus the
 *   edge-cases trees (en-only and tr-only posts, a tr-only topic, a company with
 *   zero posts, a thin model).
 * seo-pagination: lists of exactly 20, 21, 40 and 41 posts.
 *
 * On every exported page of the real export and the fixtures: Open Graph and
 * Twitter tags agree with the canonical and the page's language, share images
 * exist as 1200x630 PNGs, and every JSON-LD block parses with no way out of
 * its <script> element.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Lang } from "@/lib/content/langs";
import { ARCHIVE_PAGE_SIZE, FEED_PAGE_SIZE, pageCount } from "@/lib/pagination";
import { blogUrl, companyUrl, homeUrl, postUrl, topicUrl } from "@/lib/routes";
import { HOSTILE, PAGINATION } from "../fixtures/generators/seo.mjs";
import { loadContent } from "../support/content";
import { discoverPages } from "../support/site";
import { fetchRaw, isNoindex, parsePage } from "../support/seo.mjs";
import { fixtureSite, SITE_ORIGIN, SITES, type Site } from "./site";

const O = SITE_ORIGIN;
const SUFFIX = " | Model Ledger";
/** The site's title rule, restated independently: suffix only when the whole fits 60 characters. */
const expectedTitle = (base: string) => (base.trim().length + SUFFIX.length <= 60 ? base.trim() + SUFFIX : base.trim());

function pngSize(file: string) {
  const b = fs.readFileSync(file);
  const sig = b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString("latin1", 12, 16) === "IHDR";
  return sig ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length } : null;
}

const pagesOf = (site: Site) => discoverPages(site.outDir).map((p) => ({ ...p, meta: parsePage(fs.readFileSync(p.file, "utf8")) }));

/* ------------------------------------------------------- every site --- */

for (const site of SITES) {
  test.describe(`${site.name}: share tags and JSON-LD`, () => {
    test("Open Graph and Twitter tags agree with the canonical, the language and the share image file", () => {
      if (site.build) expect(site.build.exitCode, `fixture build failed, see ${site.build.log}`).toBe(0);
      const bad: string[] = [];
      for (const p of pagesOf(site)) {
        const { og, twitter, canonicals, robots, titles } = p.meta;
        const where = p.url;
        const want = (k: string, cond: boolean, msg: string) => cond || bad.push(`${where}: ${k} ${msg}`);
        want("og:locale", og["og:locale"] === (p.lang === "en" ? "en_US" : "tr_TR"), `is ${og["og:locale"]}`);
        if (!isNoindex(robots)) want("og:url", og["og:url"] === canonicals[0] && og["og:url"] === O + p.url, `is ${og["og:url"]}, canonical ${canonicals[0]}`);
        want("og:type", og["og:type"] === (p.type === "post" ? "article" : "website"), `is ${og["og:type"]}`);
        want("og:title", Boolean(og["og:title"]?.trim()) && og["og:title"] === og["og:title"].trim(), `"${og["og:title"]}" empty or padded`);
        want("og:title", !og["og:title"]?.endsWith(SUFFIX) || p.type === "home", "repeats the site-name suffix (og:site_name carries it)");
        want("og:description", og["og:description"] === p.meta.descriptions[0], "differs from the meta description");
        want("twitter:title", twitter["twitter:title"] === og["og:title"], "differs from og:title");
        want("twitter:card", twitter["twitter:card"] === "summary_large_image", `is ${twitter["twitter:card"]}`);
        want("twitter:image", twitter["twitter:image"] === og["og:image"], "differs from og:image");
        want("og:image:alt", Boolean(og["og:image:alt"]?.trim()), "missing");
        want("<title>", titles.length === 1, `${titles.length} title elements`);
        const img = og["og:image"] ?? "";
        if (!img.startsWith(`${O}/og/`)) bad.push(`${where}: og:image not an absolute /og/ URL on ${O}: ${img}`);
        else {
          const file = path.join(site.outDir, decodeURIComponent(new URL(img).pathname));
          const s = fs.existsSync(file) ? pngSize(file) : null;
          if (!s) bad.push(`${where}: og:image ${img} is missing or not a PNG`);
          else if (s.w !== 1200 || s.h !== 630) bad.push(`${where}: og:image is ${s.w}x${s.h}`);
          want("og:image:width/height", og["og:image:width"] === "1200" && og["og:image:height"] === "630", "not 1200x630");
        }
      }
      expect(bad).toEqual([]);
    });

    test("every JSON-LD block parses, cannot break out of its <script>, and matches the page", () => {
      const bad: string[] = [];
      for (const p of pagesOf(site)) {
        if (!p.meta.jsonLd.length && !isNoindex(p.meta.robots)) bad.push(`${p.url}: indexable page without JSON-LD`);
        for (const raw of p.meta.jsonLd) {
          if (/<\/script|<!--|<script/i.test(raw)) bad.push(`${p.url}: JSON-LD contains a raw <script, </script or <!-- sequence`);
          let data: unknown;
          try {
            data = JSON.parse(raw);
          } catch (e) {
            bad.push(`${p.url}: JSON-LD does not parse: ${(e as Error).message}`);
            continue;
          }
          const nodes = ((data as { "@graph"?: unknown[] })["@graph"] ?? [data]) as Record<string, unknown>[];
          const article = nodes.find((n) => /Article/.test(String(n["@type"])));
          if (p.type === "post") {
            if (!article) bad.push(`${p.url}: post without an Article node`);
            else {
              const lang = String(article.inLanguage ?? "");
              if (lang && lang !== p.lang) bad.push(`${p.url}: Article inLanguage ${lang}`);
              const day = (v: unknown) => String(v ?? "").slice(0, 10);
              if (day(article.dateModified) !== day(p.meta.ogAll.find(([k]) => k === "article:modified_time")?.[1]))
                bad.push(`${p.url}: Article dateModified ${article.dateModified} differs from article:modified_time`);
            }
          }
        }
      }
      expect(bad).toEqual([]);
    });
  });
}

/* --------------------------------------------------------- hostile --- */

test.describe("fixture seo-hostile: titles, descriptions and share images of hostile text", () => {
  const site = fixtureSite("seo-hostile");
  const c = loadContent(site.contentDir);
  const page = (url: string) => parsePage(fs.readFileSync(path.join(site.outDir, decodeURIComponent(url), "index.html"), "utf8"));

  const cases: { key: string; title: string }[] = [
    { key: "markup-in-title", title: expectedTitle(HOSTILE.markup) },
    { key: "emoji-and-rtl", title: expectedTitle(HOSTILE.emoji) },
    { key: "long-word-title", title: expectedTitle(HOSTILE.longWord) },
    { key: "padded-title", title: expectedTitle(HOSTILE.padded) },
    { key: "title-45", title: HOSTILE.title45 + SUFFIX },
    { key: "title-46", title: HOSTILE.title46 },
    { key: "seo-baslik-59", title: HOSTILE.seo59 },
    { key: "seo-baslik-60", title: HOSTILE.seo60 },
    { key: "baslik-60-seo-yok", title: HOSTILE.title60 },
    { key: "akilli-tirnaklar", title: expectedTitle(HOSTILE.trQuotes) },
  ];

  for (const k of cases) {
    test(`${k.key}: <title> is exactly "${k.title}", og:title the page title without suffix, h1 the full title, text never parsed as markup`, () => {
      const post = c.posts.find((p) => p.translationKey === k.key)!;
      expect(post, `fixture post ${k.key}`).toBeTruthy();
      const m = page(postUrl(post));
      expect(m.titles).toEqual([k.title]);
      expect(m.og["og:title"]).toBe((post.seoTitle ?? post.title).trim());
      expect(m.h1s).toEqual([post.title.trim()]);
      expect(m.descriptions).toEqual([post.description.trim()]);
      // Markup in the title stays text: one <title>, and no stray <b> element from the title.
      const html = fs.readFileSync(path.join(site.outDir, postUrl(post), "index.html"), "utf8");
      expect(html.includes("<b>bold</b>"), "title markup rendered as HTML").toBe(false);
    });
  }

  test("a post without translation, a tr-only topic and a company with zero posts: no dangling hreflang, self-canonical, indexable", () => {
    const enOnly = c.posts.find((p) => p.translationKey === "english-only-note")!;
    const m = page(postUrl(enOnly));
    expect(m.hreflangs.map((h) => h.hreflang).sort()).toEqual(["en", "x-default"]);
    expect(m.og["og:locale:alternate"], "no og:locale:alternate without a translation").toBeUndefined();
    const trTopic = page(topicUrl("tr", "turkce-karakterler"));
    expect(trTopic.hreflangs.map((h) => h.hreflang)).toEqual(["tr"]);
    expect(fs.existsSync(path.join(site.outDir, topicUrl("en", "turkce-karakterler"))), "the en topic page does not exist").toBe(false);
    const hollow = page(companyUrl("en", "hollow"));
    expect(hollow.canonicals).toEqual([`${O}/hollow/`]);
    expect(isNoindex(hollow.robots), "an empty company hub is still indexable").toBe(false);
  });

  test("every share image of the fixture is a 1200x630 PNG with a distinct file per article", () => {
    const files = new Map<string, string>();
    for (const p of c.posts) {
      const m = page(postUrl(p));
      const img = new URL(m.og["og:image"]).pathname;
      expect(img, `${p.slug} has its own image`).toBe(`/og/${p.lang}/blog/${p.slug}.png`);
      const s = pngSize(path.join(site.outDir, img));
      expect(s, img).toEqual(expect.objectContaining({ w: 1200, h: 630 }));
      expect(files.has(img)).toBe(false);
      files.set(img, p.slug);
    }
  });
});

/* ------------------------------------------------------ pagination --- */

test.describe("fixture seo-pagination: lists of exactly 20, 21, 40 and 41 posts", () => {
  const site = fixtureSite("seo-pagination");
  const c = loadContent(site.contentDir);

  test("the fixture has the intended list sizes", () => {
    expect(site.build!.exitCode, `build failed, see ${site.build!.log}`).toBe(0);
    expect(c.postsIn("en")).toHaveLength(PAGINATION.en);
    expect(c.postsIn("tr")).toHaveLength(PAGINATION.tr);
    expect(FEED_PAGE_SIZE, "the boundaries assume pages of 20").toBe(PAGINATION.pageSize);
  });

  const lists = (lang: Lang) => [
    { name: "home", base: homeUrl(lang), posts: c.postsIn(lang), size: FEED_PAGE_SIZE },
    { name: "archive", base: blogUrl(lang), posts: c.postsIn(lang), size: ARCHIVE_PAGE_SIZE },
    ...["openai", "acme"].map((id) => ({ name: `company ${id}`, base: companyUrl(lang, id), posts: c.postsIn(lang).filter((p) => p.companies.includes(id)), size: FEED_PAGE_SIZE })),
    ...["guides", "pricing-notes"].map((t) => ({ name: `topic ${t}`, base: topicUrl(lang, t), posts: c.postsIn(lang).filter((p) => p.topics.includes(t)), size: FEED_PAGE_SIZE })),
  ];

  for (const lang of ["en", "tr"] as const) {
    for (const l of lists(lang)) {
      const n = l.posts.length;
      if (n === 0) continue;
      const pages = pageCount(n, l.size);
      test(`[${lang}] ${l.name}: ${n} posts -> ${pages} page(s); no empty or extra page; unique titles and descriptions; last page holds ${n - (pages - 1) * l.size}`, async ({ request }) => {
        const seen: string[] = [];
        const titles = new Set<string>();
        const descs = new Set<string>();
        for (let i = 1; i <= pages; i++) {
          const url = i === 1 ? l.base : `${l.base}page/${i}/`;
          const res = await fetchRaw(site.base, url);
          expect(res.status, url).toBe(200);
          const m = parsePage(res.text);
          expect(m.canonicals, url).toEqual([O + url]);
          titles.add(m.title ?? "");
          descs.add(m.descriptions[0] ?? "");
          const hrefs = [...new Set(m.anchors.filter((h) => l.posts.some((p) => postUrl(p) === h)))];
          // A list page links each of its posts (card title, maybe image): count distinct post links.
          const expected = l.posts.slice((i - 1) * l.size, i * l.size).map((p) => postUrl(p));
          expect(hrefs.sort(), `${url} lists exactly its slice`).toEqual([...expected].sort());
          seen.push(...expected);
        }
        expect(titles.size, "titles differ per page").toBe(pages);
        expect(descs.size, "descriptions differ per page").toBe(pages);
        for (const u of [`${l.base}page/${pages + 1}/`, `${l.base}page/1/`]) {
          expect((await request.get(site.base + u, { maxRedirects: 0 })).status(), `${u} must not exist`).toBe(404);
        }
      });
    }
  }
});
