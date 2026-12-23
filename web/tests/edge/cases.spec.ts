/**
 * Suite B, behaviour of each edge case on the fixture builds. Expectations are
 * derived from the fixture content (through the app's own reader), the route
 * builders and the UI dictionaries.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import type { Lang } from "@/lib/content/langs";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { blogUrl, companyUrl, compareIndexUrl, compareSlugUrl, homeUrl, modelsUrl, modelUrl, postUrl, pricingUrl, topicUrl } from "@/lib/routes";
import { ARCHIVE_PAGE_SIZE, FEED_PAGE_SIZE, pageCount } from "@/lib/pagination";
import { checkLinkGraph } from "../../scripts/check-links.mjs";
import { loadContent } from "../support/content";
import { forbiddenStrings, measureOverflow, openPage, formatOverflow } from "../support/site";
import { fixture, SUCCESS_FIXTURES } from "./site";

const LANGS: Lang[] = ["en", "tr"];
const other = (l: Lang): Lang => (l === "en" ? "tr" : "en");
const exists = (outDir: string, url: string) => fs.existsSync(path.join(outDir, decodeURIComponent(url), "index.html"));

function allFiles(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) allFiles(abs, acc);
    else acc.push(abs);
  }
  return acc;
}

async function mainText(page: Page) {
  return page.locator("main").innerText();
}

/* -------------------------------------------------------------------------- */
/* edge-cases fixture                                                         */
/* -------------------------------------------------------------------------- */

test.describe("fixture edge-cases", () => {
  const fx = fixture("edge-cases");
  const c = loadContent(fx.build.contentDir);
  const O = fx.origin;
  const out = fx.build.outDir;

  test("(1) a post in only one language: switcher falls back to the other home, the other tree has no page", async ({ page }) => {
    const single = c.posts.filter((p) => !c.translationOf(p));
    expect(single.length, "single-language posts in the fixture").toBeGreaterThanOrEqual(2);
    for (const p of single) {
      const url = postUrl(p);
      expect(exists(out, url), `${url} is exported`).toBe(true);
      // The other tree has exactly one page per post in that language, none for this one.
      const otherDir = path.join(out, ...(p.lang === "en" ? ["tr", "blog"] : ["blog"]));
      const otherSlugs = fs.existsSync(otherDir) ? fs.readdirSync(otherDir).filter((d) => fs.statSync(path.join(otherDir, d)).isDirectory()) : [];
      expect(otherSlugs.sort(), `post pages in the ${other(p.lang)} tree`).toEqual(c.postsIn(other(p.lang)).map((q) => q.slug).sort());
      expect(otherSlugs, `no ${other(p.lang)} page for ${p.slug}`).not.toContain(p.slug);

      await openPage(page, O + url);
      const sw = page.locator("header a[hreflang]");
      await expect(sw, `switcher on ${url}`).toHaveAttribute("href", homeUrl(other(p.lang)));
      await sw.click();
      await expect(page).toHaveURL(O + homeUrl(other(p.lang)));
      await expect(page.locator("html")).toHaveAttribute("lang", other(p.lang));
      // The other language's home does not list it.
      expect(await page.locator(`main a[href="${url}"]`).count(), `${other(p.lang)} home links to ${url}`).toBe(0);
    }
  });

  test("(2) a model with no pricing, release date or context window renders no 0/NaN/null/undefined and shows the thin-page note", async ({ page }) => {
    const thin = c.models.filter((m) => !m.pricing && !m.releaseDate && !m.contextWindowTokens);
    expect(thin.length, "models without price, date and context in the fixture").toBeGreaterThan(0);
    for (const m of thin) {
      for (const lang of LANGS) {
        const t = getDictionary(lang);
        const url = modelUrl(lang, m.slug);
        await openPage(page, O + url);
        const text = await mainText(page);
        expect(text, `thin-page note on ${url}`).toContain(t.model.coverageNote);
        expect(text, `"no price recorded" statement on ${url}`).toContain(t.model.noPricing);
        const zero = /(^|[\s(:$])0(?:[.,]0+)?(?=$|[\s),.;:%$])/m;
        expect(zero.exec(text)?.[0] ?? null, `a standalone zero rendered on ${url}`).toBeNull();
        expect(await forbiddenStrings(page, ["null"]), `forbidden strings on ${url}`).toEqual([]);
        // Wherever the model is listed, missing values are em dashes, never 0.
        for (const listUrl of [companyUrl(lang, c.companies.find((x) => x.id === m.companyId)!.slug), modelsUrl(lang)]) {
          await openPage(page, O + listUrl);
          const row = page.locator("main tr", { has: page.locator(`a[href="${url}"]`) });
          await expect(row, `row for ${m.name} on ${listUrl}`).toHaveCount(1);
          const cells = await row.locator("td").allInnerTexts();
          for (const cell of cells) expect(cell.trim(), `cell in the ${m.name} row on ${listUrl}`).not.toMatch(/^\$?0([.,]0+)?$|NaN|undefined|null|Invalid Date/);
        }
      }
    }
  });

  test("(3) a company with no models and no posts renders sensible empty states", async ({ page }) => {
    const empty = c.companies.filter((co) => !c.models.some((m) => m.companyId === co.id) && !c.posts.some((p) => p.companies.includes(co.id)));
    expect(empty.length, "companies with no models and no published posts").toBeGreaterThan(0);
    for (const co of empty) {
      for (const lang of LANGS) {
        const t = getDictionary(lang);
        const url = companyUrl(lang, co.slug);
        const res = await openPage(page, O + url);
        expect(res?.status()).toBe(200);
        await expect(page.locator("h1")).toHaveText(co.name);
        const text = await mainText(page);
        expect(text).toContain(t.company.noModels);
        expect(text).toContain(t.company.noAnalysis);
        expect(await page.locator("main table").count(), "no empty model table").toBe(0);
        expect(await page.locator("main article").count(), "no post cards (drafts excluded)").toBe(0);
      }
    }
  });

  test("(8) company hub overview: one-language hub renders between lead and models table; other language and hub-less companies render as before", async ({ page }) => {
    const hubs = c.hubs.filter((h) => !h.draft);
    const hub = hubs.find((h) => h.company === "openai" && h.lang === "en")!;
    expect(hub, "fixture has an English-only OpenAI hub").toBeTruthy();
    expect(hubs.some((h) => h.company === "openai" && h.lang === "tr"), "no Turkish OpenAI hub").toBe(false);
    const co = c.companies.find((x) => x.id === "openai")!;
    const t = getDictionary("en");
    const url = companyUrl("en", co.slug);
    await openPage(page, O + url);

    const overview = page.locator("#overview");
    await expect(overview).toHaveCount(1);
    // Between the lead and the models table.
    const order = await page.evaluate(() => {
      const ov = document.querySelector("#overview")!;
      const models = document.querySelector("#models")!;
      return ov.compareDocumentPosition(models) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(order).toBeTruthy();
    // Short version, table of contents (4+ sections) with working fragments.
    for (const item of hub.summary) await expect(overview).toContainText(item);
    const toc = await page.locator("nav[aria-labelledby='on-this-page'] a").evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
    expect(toc.length).toBeGreaterThanOrEqual(4);
    for (const href of toc) expect(await page.locator(`[id="${decodeURIComponent(href.slice(1))}"]`).count(), href).toBe(1);
    expect(toc).toContain("#release-timeline");
    expect(toc).toContain("#price-history");
    // Automatic entity links: never the company itself, never in headings; models are linked.
    const body = page.locator("[data-hub-overview]");
    expect(await body.locator(`a[href="${url}"]`).count(), "no self link").toBe(0);
    expect(await body.locator(":is(h2, h3) a").count(), "no links in headings").toBe(0);
    expect(await body.locator(`a[data-entity-link="model:orbit-2"]`).count()).toBe(1);
    // Release timeline from entity data: dated models only, newest first.
    const dated = c.models.filter((m) => m.companyId === "openai" && m.releaseDate).sort((a, b) => b.releaseDate!.localeCompare(a.releaseDate!));
    const timeline = await page.locator("[data-hub-timeline] li a").allInnerTexts();
    expect(timeline).toEqual(dated.map((m) => m.name));
    // Price-change history from priceHistory, newest first.
    const changes = c.models.filter((m) => m.companyId === "openai").flatMap((m) => m.priceHistory.map((h) => h.date)).sort().reverse();
    const dates = await page.locator("[data-hub-price-history] tbody time").evaluateAll((ts) => ts.map((x) => x.getAttribute("datetime")));
    expect(dates).toEqual(changes);
    // Visible "Last updated" and the overview's sources.
    await expect(page.locator(`[data-hub-updated="${hub.updatedAt}"]`)).toContainText(t.company.lastUpdated("").trim());
    const sources = await page.locator("#sources a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(sources).toEqual(hub.sources.map((s) => s.url));
    // Metadata: description from the hub; JSON-LD ItemPage keeps the company to name/url/sameAs.
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toBe(hub.description);
    const graph = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!)["@graph"] as Record<string, unknown>[];
    const webPage = graph.find((n) => n["@type"] === "ItemPage")!;
    expect(String(webPage.dateModified).slice(0, 10) >= hub.updatedAt).toBe(true);
    expect(Object.keys(graph.find((n) => String(n["@id"]).endsWith(`${url}#company`))!).sort()).toEqual(["@id", "@type", "name", "sameAs", "url"]);

    // The Turkish page and a company without any hub: no overview, no data sections.
    for (const u of [companyUrl("tr", co.slug), companyUrl("en", "acme")]) {
      await openPage(page, O + u);
      expect(await page.locator("#overview, [data-hub-timeline], [data-hub-price-history], #on-this-page").count(), u).toBe(0);
      expect(await page.locator('meta[name="description"]').getAttribute("content"), u).not.toBe(hub.description);
    }
  });

  test("(4a) an empty comparison registry: index shows the empty state and no comparison pages exist", async ({ page }) => {
    expect(c.comparisons, "fixture registry is empty").toEqual([]);
    for (const lang of LANGS) {
      const t = getDictionary(lang);
      const url = compareIndexUrl(lang);
      await openPage(page, O + url);
      expect(await mainText(page)).toContain(t.pages.compareIndex.empty);
      const dir = path.join(out, decodeURIComponent(url));
      const subdirs = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
      expect(subdirs, `directories under ${url} in the export`).toEqual([]);
      expect(await page.locator(`a[href^="${url}"]:not([href="${url}"])`).count(), "links to comparison pages").toBe(0);
    }
  });

  test("(5a) extreme text: 110-char title and 170-char description render whole, tables scroll inside their own region", async ({ page }) => {
    const p = [...c.posts].sort((a, b) => b.title.length - a.title.length)[0];
    expect(p.title.length, "longest fixture title").toBe(110);
    expect(p.description.length, "its description").toBe(170);
    const url = postUrl(p);
    await page.setViewportSize({ width: 375, height: 900 });
    await openPage(page, O + url);
    await expect(page.locator("h1")).toHaveText(p.title);
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toBe(p.description);
    const tables = await page.locator("article table").evaluateAll((ts) =>
      ts.map((t) => {
        const region = t.closest('[role="region"]') as HTMLElement | null;
        return {
          cols: t.querySelectorAll("thead th").length,
          region: !!region,
          focusable: region?.tabIndex === 0,
          scrolls: region ? region.scrollWidth > region.clientWidth : false,
        };
      }),
    );
    const nine = tables.filter((t) => t.cols === 9);
    expect(nine.length, "9-column tables (GFM + DataTable)").toBe(2);
    for (const t of nine) expect(t, "9-column table sits in a focusable region that scrolls horizontally at 375px").toEqual({ cols: 9, region: true, focusable: true, scrolls: true });
    const r = await measureOverflow(page);
    expect(r.scrollWidth > r.clientWidth || r.offenders.length > 0, formatOverflow(url, 375, r)).toBe(false);
    const longSource = p.sources.reduce((a, b) => (b.url.length > a.url.length ? b : a));
    await expect(page.locator(`#sources a[href="${longSource.url}"]`), "long source URL is listed").toHaveCount(1);
  });

  test("(5b) escaped braces and HTML-looking text render as text, never as markup", async ({ page }) => {
    const p = c.posts.find((q) => q.body.includes("&lt;script&gt;"))!;
    expect(p, "fixture post with HTML-looking text").toBeTruthy();
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await openPage(page, O + postUrl(p));
    const text = await page.locator("article").innerText();
    for (const literal of [
      "{ this is not an expression }",
      "3 < 5",
      "<script>window.__pwned = 1</script>",
      '<img src=x onerror="window.__pwned=2">',
      "<b>not bold</b>",
      "{curly}",
      '<div onclick="window.__pwned = 3">code block</div>',
    ]) {
      expect(text, "literal text in the article").toContain(literal);
    }
    const injected = await page.evaluate(() => ({
      scripts: document.querySelectorAll("article script").length,
      imgs: document.querySelectorAll("article img").length,
      bold: document.querySelectorAll("article b").length,
      handlers: Array.from(document.querySelectorAll("article *")).filter((e) => Array.from(e.attributes).some((a) => a.name.startsWith("on"))).length,
      pwned: (window as unknown as { __pwned?: number }).__pwned ?? null,
    }));
    expect(injected).toEqual({ scripts: 0, imgs: 0, bold: 0, handlers: 0, pwned: null });
    expect(dialogs).toEqual([]);
  });

  test("(5c) Turkish characters in titles, headings and heading ids; every heading id is a working fragment", async ({ page }) => {
    const p = c.posts.find((q) => q.lang === "tr" && /[ıİşğ]/.test(q.title) && /^#{2,3} .*[ıİşğçöüâ]/m.test(q.body))!;
    expect(p, "fixture post with Turkish characters in the title and body headings").toBeTruthy();
    const url = postUrl(p);
    await openPage(page, O + url);
    await expect(page.locator("h1")).toHaveText(p.title);
    expect(await page.title()).toContain(p.title);
    const headings = await page.locator("article :is(h2, h3)[id]").evaluateAll((hs) => hs.map((h) => ({ id: h.id, text: h.textContent?.trim() ?? "" })));
    const bodyHeadings = headings.filter((h) => /[ıİşğçöüâ]/i.test(h.text));
    expect(bodyHeadings.length, "body headings with Turkish characters").toBeGreaterThanOrEqual(3);
    expect(new Set(headings.map((h) => h.id)).size, "heading ids are unique").toBe(headings.length);
    expect(bodyHeadings.some((h) => /[ışğçöüâ]/.test(h.id)), `some heading id keeps Turkish letters: ${JSON.stringify(headings.map((h) => h.id))}`).toBe(true);
    for (const h of bodyHeadings) {
      expect(h.text, "heading text keeps its characters").toMatch(/[ıİşğçöüâ]/i);
      await page.goto(`${O}${url}#${encodeURIComponent(h.id)}`);
      const target = await page.evaluate(() => document.querySelector(":target")?.id ?? null);
      expect(target, `#${h.id} targets its heading`).toBe(h.id);
    }
  });

  test("(6) a draft post is absent from the output and from every list", () => {
    expect(c.drafts.length, "draft posts in the fixture").toBeGreaterThan(0);
    const files = allFiles(out).filter((f) => /\.(html|txt)$/.test(f));
    for (const d of c.drafts) {
      expect(exists(out, postUrl(d)), `${postUrl(d)} exported`).toBe(false);
      const marker = d.body.match(/[A-Z]+-DRAFT-MARKER/)?.[0];
      const leaks = files.filter((f) => {
        const s = fs.readFileSync(f, "utf8");
        return s.includes(`/blog/${d.slug}/`) || s.includes(d.title) || (marker ? s.includes(marker) : false);
      });
      expect(leaks.map((f) => path.relative(out, f)), `files mentioning draft ${d.slug}`).toEqual([]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* models-compare fixture                                                     */
/* -------------------------------------------------------------------------- */

test.describe("fixture models-compare", () => {
  const fx = fixture("models-compare");
  const c = loadContent(fx.build.contentDir);
  const O = fx.origin;

  test('(4b) a kind: "models" comparison renders the spec table, em dashes for missing values and links', async ({ page }) => {
    const cmps = c.comparisons.filter((x) => x.kind === "models");
    expect(cmps.length, "model comparisons in the fixture").toBeGreaterThan(0);
    for (const cmp of cmps) {
      const [a, b] = cmp.items.map((id) => c.models.find((m) => m.id === id)!);
      for (const lang of LANGS) {
        const t = getDictionary(lang);
        const url = compareSlugUrl(lang, cmp.id);
        const res = await openPage(page, O + url);
        expect(res?.status(), url).toBe(200);
        const table = page.locator("main table", { has: page.locator("caption", { hasText: t.compare.specsCaption(a.name, b.name) }) });
        await expect(table, `spec table on ${url}`).toHaveCount(1);
        await expect(table.locator("thead th")).toHaveText([t.compare.property, a.name, b.name]);
        const rows = await table.locator("tbody tr").evaluateAll((trs) => trs.map((tr) => Array.from(tr.children).map((td) => (td.textContent ?? "").trim())));
        const row = (label: string) => rows.find((r) => r[0] === label);
        const dash = t.compare.missing;
        const expectCell = (label: string, missing: [boolean, boolean]) => {
          const r = row(label);
          expect(r, `row "${label}" on ${url}`).toBeTruthy();
          [1, 2].forEach((i) => {
            if (missing[i - 1]) expect(r![i], `${label} for ${[a, b][i - 1].name} is an em dash`).toBe(dash);
            else expect(r![i], `${label} for ${[a, b][i - 1].name} has a value`).not.toBe(dash);
            expect(r![i], `${label} cell`).not.toMatch(/^$|NaN|undefined|null|Invalid Date/);
          });
        };
        expectCell(t.compare.released, [!a.releaseDate, !b.releaseDate]);
        expectCell(t.compare.contextWindow, [!a.contextWindowTokens, !b.contextWindowTokens]);
        expectCell(t.compare.inputPrice, [!a.pricing, !b.pricing]);
        expectCell(t.compare.outputPrice, [!a.pricing, !b.pricing]);
        expectCell(t.compare.company, [false, false]);
        expectCell(t.compare.status, [false, false]);
        expectCell(t.compare.modalities, [false, false]);
        for (const m of [a, b]) {
          expect(await page.locator(`main a[href="${modelUrl(lang, m.slug)}"]`).count(), `link to ${m.name}`).toBeGreaterThan(0);
        }
        expect(await page.locator(`main a[href="${compareIndexUrl(lang)}"]`).count(), "breadcrumb to the compare index").toBe(1);
        // Both model pages link to the comparison, and the index lists it.
        for (const m of [a, b]) {
          await openPage(page, O + modelUrl(lang, m.slug));
          expect(await page.locator(`main a[href="${url}"]`).count(), `${modelUrl(lang, m.slug)} links to ${url}`).toBeGreaterThan(0);
        }
        await openPage(page, O + compareIndexUrl(lang));
        expect(await page.locator(`main a[href="${url}"]`).count(), "compare index links to it").toBe(1);
      }
    }
  });

  test("a language tree with zero posts: home shows the empty state, no blog or topic pages", async ({ page }) => {
    const empty = LANGS.filter((l) => c.postsIn(l).length === 0);
    expect(empty.length, "languages without posts in this fixture").toBeGreaterThan(0);
    for (const lang of empty) {
      await openPage(page, O + homeUrl(lang));
      expect(await mainText(page)).toContain(getDictionary(lang).pages.home.empty);
      for (const section of ["blog", "topics"]) {
        const dir = path.join(fx.build.outDir, decodeURIComponent(homeUrl(lang)), section);
        const pages = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory()) : [];
        expect(pages, `${section} pages in the ${lang} tree`).toEqual([]);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* volume fixture: measured and reported, not failed on size                   */
/* -------------------------------------------------------------------------- */

test.describe("fixture volume", () => {
  const fx = fixture("volume");
  const c = loadContent(fx.build.contentDir);
  const O = fx.origin;

  for (const lang of LANGS) {
    const lists = [
      { name: "home", url: homeUrl(lang) },
      ...c.companies.map((co) => ({ name: `company ${co.slug}`, url: companyUrl(lang, co.slug) })),
      ...c.topics.map((tp) => ({ name: `topic ${tp.slug}`, url: topicUrl(lang, tp.slug) })),
    ];
    for (const l of lists) {
      test(`(7) [${lang}] ${l.url} with ${c.postsIn(lang).length} posts: page weight and list behaviour (reported)`, async ({ page }) => {
        await page.setViewportSize({ width: 375, height: 812 });
        const res = await openPage(page, O + l.url);
        expect(res?.status()).toBe(200);
        const html = fs.readFileSync(path.join(fx.build.outDir, decodeURIComponent(l.url), "index.html"));
        const m = await page.evaluate(() => {
          const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
          const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
          return {
            cards: document.querySelectorAll("main article").length,
            dates: Array.from(document.querySelectorAll("main article time")).map((t) => t.getAttribute("datetime") ?? ""),
            domNodes: document.getElementsByTagName("*").length,
            pageHeight: document.documentElement.scrollHeight,
            totalBytes: nav.encodedBodySize + resources.reduce((n, r) => n + r.encodedBodySize, 0),
            requests: resources.length + 1,
            pagination: !!document.querySelector('a[rel="next"], nav[aria-label*="agin" i]'),
          };
        });
        const expected = l.name === "home" ? c.postsIn(lang) : l.name.startsWith("company") ? c.postsIn(lang).filter((p) => p.companies.includes(l.name.split(" ")[1])) : c.postsIn(lang).filter((p) => p.topics.includes(l.name.split(" ")[1]));
        const row = {
          page: l.url,
          posts: expected.length,
          cards: m.cards,
          htmlKB: +(html.length / 1024).toFixed(1),
          htmlGzipKB: +(zlib.gzipSync(html).length / 1024).toFixed(1),
          totalKB: +(m.totalBytes / 1024).toFixed(1),
          requests: m.requests,
          domNodes: m.domNodes,
          heightAt375px: m.pageHeight,
          screensAt812px: +(m.pageHeight / 812).toFixed(1),
          pagination: m.pagination,
        };
        test.info().annotations.push({ type: "volume", description: JSON.stringify(row) });
        console.log(`volume ${JSON.stringify(row)}`);
        // Functional expectations only (size is reported, never failed on):
        // the first page lists the newest FEED_PAGE_SIZE posts and paginates the rest.
        expect(m.cards, "first page lists the newest posts, up to the page size").toBe(Math.min(expected.length, FEED_PAGE_SIZE));
        expect(m.pagination, "pagination nav present exactly when the list has more than one page").toBe(expected.length > FEED_PAGE_SIZE);
        const ts = m.dates.map((d) => Date.parse(d));
        for (let i = 1; i < ts.length; i++) expect(ts[i], "newest first").toBeLessThanOrEqual(ts[i - 1]);
      });
    }
  }
});

/* -------------------------------------------------------------------------- */
/* volume fixture: pagination                                                  */
/* -------------------------------------------------------------------------- */

test.describe("fixture volume pagination", () => {
  const fx = fixture("volume");
  const c = loadContent(fx.build.contentDir);
  const O = fx.origin;
  const out = fx.build.outDir;

  /** Every paginated list of a language with its expected posts. */
  const lists = (lang: Lang) => [
    { name: "home", base: homeUrl(lang), posts: c.postsIn(lang), size: FEED_PAGE_SIZE },
    { name: "archive", base: blogUrl(lang), posts: c.postsIn(lang), size: ARCHIVE_PAGE_SIZE },
    ...c.companies.map((co) => ({ name: `company ${co.slug}`, base: companyUrl(lang, co.slug), posts: c.postsIn(lang).filter((p) => p.companies.includes(co.id)), size: FEED_PAGE_SIZE })),
    ...c.topics.map((tp) => ({ name: `topic ${tp.slug}`, base: topicUrl(lang, tp.slug), posts: c.postsIn(lang).filter((p) => p.topics.includes(tp.slug)), size: FEED_PAGE_SIZE })),
  ];

  for (const lang of LANGS) {
    for (const l of lists(lang)) {
      const pages = pageCount(l.posts.length, l.size);
      test(`[${lang}] ${l.name}: ${l.posts.length} posts on ${pages} page(s), all listed newest first, every page self-canonical with a working nav`, async ({ page }) => {
        const t = getDictionary(lang);
        const seen: string[] = [];
        for (let n = 1; n <= pages; n++) {
          const url = n === 1 ? l.base : `${l.base}page/${n}/`;
          const res = await openPage(page, O + url);
          expect(res?.status(), url).toBe(200);
          expect(await page.locator('link[rel="canonical"]').getAttribute("href"), `canonical of ${url}`).toBe(`https://openai.com.tr${url}`);
          if (n > 1) {
            expect(await page.title(), `title of ${url}`).toContain(lang === "en" ? `(page ${n})` : `(sayfa ${n})`);
            expect(await page.locator('meta[name="robots"]').getAttribute("content"), "page 2+ stays indexable").toMatch(/^index/);
            // A page past the first has no cross-language equivalent; the switcher goes to the other first page.
            const otherFirstPage = lang === "en" ? `/tr${l.base}` : l.base.replace(/^\/tr/, "");
            await expect(page.locator("header a[hreflang]")).toHaveAttribute("href", otherFirstPage);
            const hreflangs = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((ls) => ls.map((x) => x.getAttribute("hreflang")));
            expect(hreflangs.sort(), "hreflang lists only itself").toEqual(lang === "en" ? ["en", "x-default"] : ["tr"]);
          }
          const nav = page.locator("main nav[data-pagination]");
          if (pages === 1) {
            await expect(nav).toHaveCount(0);
          } else {
            await expect(nav).toHaveAttribute("aria-label", t.pagination.label);
            await expect(nav.locator('ul > li > a[aria-current="page"]')).toHaveText(String(n));
            await expect(nav.locator('a[rel="prev"]')).toHaveCount(n > 1 ? 1 : 0);
            await expect(nav.locator('a[rel="next"]')).toHaveCount(n < pages ? 1 : 0);
            if (n < pages) await expect(nav.locator('a[rel="next"]')).toHaveAttribute("href", `${l.base}page/${n + 1}/`);
            if (n > 1) await expect(nav.locator('a[rel="prev"]')).toHaveAttribute("href", n === 2 ? l.base : `${l.base}page/${n - 1}/`);
          }
          const sel = l.name === "archive" ? "main section li a.font-semibold" : "main article h2 a, main article h3 a";
          seen.push(...(await page.locator(sel).evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))));
        }
        expect(seen, "every post exactly once, newest first, across the pages").toEqual(l.posts.map((p) => postUrl(p)));
        // Past the last page, page 1 as /page/1/, and non-canonical spellings do not exist.
        for (const u of [`${l.base}page/${pages + 1}/`, `${l.base}page/1/`, `${l.base}page/02/`]) {
          expect(fs.existsSync(path.join(out, decodeURIComponent(u), "index.html")), `${u} exported`).toBe(false);
          expect((await page.request.get(O + u, { maxRedirects: 0 })).status(), u).toBe(404);
        }
      });
    }

    test(`[${lang}] company hub continuation pages: articles only, with a link back to the hub`, async ({ page }) => {
      const t = getDictionary(lang);
      const co = c.featured!;
      const posts = c.postsIn(lang).filter((p) => p.companies.includes(co.id));
      expect(pageCount(posts.length, FEED_PAGE_SIZE), "the featured company has more than one page in this fixture").toBeGreaterThan(1);
      const url = `${companyUrl(lang, co.slug)}page/2/`;
      await openPage(page, O + url);
      await expect(page.locator("h1")).toHaveText(t.company.pagedHeading(co.name, 2));
      await expect(page.locator(`main > p a[href="${companyUrl(lang, co.slug)}"]`)).toContainText(t.company.backToHub(co.name));
      expect(await page.locator("main table").count(), "no models table past page 1").toBe(0);
      // The hub and its continuation pages together link every model and article of the company.
      const hrefs = new Set<string>();
      for (let n = 1; n <= pageCount(posts.length, FEED_PAGE_SIZE); n++) {
        await openPage(page, O + (n === 1 ? companyUrl(lang, co.slug) : `${companyUrl(lang, co.slug)}page/${n}/`));
        for (const h of await page.locator("main a").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))) hrefs.add(h);
      }
      const expected = [...c.models.filter((m) => m.companyId === co.id).map((m) => modelUrl(lang, m.slug)), ...posts.map((p) => postUrl(p))];
      expect(expected.filter((u) => !hrefs.has(u))).toEqual([]);
    });
  }
});

/* -------------------------------------------------------------------------- */
/* edge-cases fixture: automatic entity links                                  */
/* -------------------------------------------------------------------------- */

test.describe("fixture edge-cases entity links", () => {
  const fx = fixture("edge-cases");
  const c = loadContent(fx.build.contentDir);
  const O = fx.origin;

  for (const lang of LANGS) {
    test(`[${lang}] first mentions link to entity pages (name only, never in headings, code, summary or thin pages)`, async ({ page }) => {
      const post = c.postsIn(lang).find((p) => p.translationKey === "entity-links-in-prose")!;
      expect(post, "fixture post").toBeTruthy();
      await openPage(page, O + postUrl(post));
      const links = await page.locator("[data-post-body] a").evaluateAll((as) =>
        as.map((a) => ({ text: a.textContent, href: a.getAttribute("href"), auto: a.hasAttribute("data-entity-link"), after: (a.nextSibling?.textContent ?? "").slice(0, 3) })),
      );
      const model = (id: string) => modelUrl(lang, c.models.find((m) => m.id === id)!.slug);
      expect(links.map(({ text, href, auto }) => ({ text, href, auto }))).toEqual([
        { text: "OpenAI", href: companyUrl(lang, "openai"), auto: true },
        { text: "Orbit 2 Mini", href: model("orbit-2-mini"), auto: true },
        { text: "Orbit 2", href: model("orbit-2"), auto: true },
        { text: "Acme AI", href: companyUrl(lang, "acme"), auto: true },
        { text: "Acme One", href: model("acme-one"), auto: true },
        { text: lang === "en" ? "pricing table" : "Fiyat tablosu", href: pricingUrl(lang), auto: false },
      ]);
      // The apostrophe suffix stays outside the link ("OpenAI's", "OpenAI'ın", "Orbit 2'den", "Acme AI'ın").
      expect(links[0].after).toBe(lang === "en" ? "'s " : "'ın");
      if (lang === "tr") expect(links[2].after).toBe("'de");
      expect(await page.locator("[data-post-body] :is(h2, h3) a").count(), "links in headings").toBe(0);
      expect(await page.locator("[data-post-body] code a").count(), "links in code").toBe(0);
      expect(await page.locator("main a[data-entity-link]").count(), "auto-links outside the body (summary box, sources)").toBe(links.filter((l) => l.auto).length);
      expect(await page.locator(`[data-post-body] a[href="${model("acme-ghost")}"]`).count(), "thin model page never linked").toBe(0);
    });
  }
});

/* -------------------------------------------------------------------------- */
/* every fixture: the internal link graph rules (scripts/check-links.mjs)      */
/* -------------------------------------------------------------------------- */

function htmlFiles(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "_next") htmlFiles(abs, acc);
    } else if (e.name.endsWith(".html")) acc.push(abs);
  }
  return acc;
}

for (const f of SUCCESS_FIXTURES) {
  test(`fixture ${f.name}: link graph has no broken links, no orphans, depth <= 3, >= 2 inbound links, complete company hubs`, () => {
    const fx = fixture(f.name);
    expect(fx.ok, "build succeeded").toBe(true);
    const { errors, report } = checkLinkGraph(fx.build.outDir, htmlFiles(fx.build.outDir));
    test.info().annotations.push({ type: "link-graph", description: report });
    console.log(`${f.name}\n${report}`);
    expect(errors).toEqual([]);
  });
}
