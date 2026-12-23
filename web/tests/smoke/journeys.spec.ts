/**
 * Suite A, journeys on the real site: keyboard, mobile tap targets, language
 * switch, company hub linking, home feed order, and reading without JavaScript.
 * Expectations come from the content tree and the app's route builders and
 * dictionaries; only the featured company id is a product constant.
 */
import fs from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { Lang } from "@/lib/content/langs";
import { blogUrl, companyUrl, compareIndexUrl, homeUrl, modelsUrl, modelUrl, postUrl, pricingUrl, staticPageUrl, topicUrl } from "@/lib/routes";
import { ARCHIVE_PAGE_SIZE, FEED_PAGE_SIZE, pageCount } from "@/lib/pagination";
import { loadContent } from "../support/content";
import { openPage, splitPageSuffix, type PageType, type SitePage } from "../support/site";
import { ORIGIN, PAGES } from "./site";

const content = loadContent();
const LANGS: Lang[] = ["en", "tr"];
const other = (l: Lang): Lang => (l === "en" ? "tr" : "en");

/**
 * The rule for every paginated article list (home feed, /blog/ archive, topic pages, company hubs):
 * - pages hold `size` articles (the last page the rest); page 1 is the plain URL, page n is
 *   `{base}page/{n}/`;
 * - every page is self-canonical and links its neighbours with rel="prev" / rel="next";
 * - page 1's pagination lists every page of the sequence (numbered links, or the "all pages"
 *   disclosure once the window hides some), so any article is at most two clicks from page 1;
 * - across the pages the list is exactly `expected` (newest first), each article once.
 * Returns the violations (empty when the list follows the rule).
 */
async function listProblems(page: Page, base: string, expected: string[], size: number): Promise<string[]> {
  const problems: string[] = [];
  const pages = pageCount(expected.length, size);
  const urlOf = (n: number) => (n === 1 ? base : `${base}page/${n}/`);
  const listed: string[] = [];
  for (let n = 1; n <= pages; n++) {
    const url = urlOf(n);
    await page.goto(ORIGIN + url, { waitUntil: "domcontentloaded" });
    const items = await page.locator("main [data-list-item]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    if (n < pages && items.length !== size) problems.push(`${url}: ${items.length} articles, expected ${size}`);
    listed.push(...items);
    const canonical = await page.locator('link[rel="canonical"]').getAttribute("href");
    if (!canonical || new URL(canonical).pathname !== url) problems.push(`${url}: canonical is ${canonical}`);
    const rel = async (r: string) => page.locator(`main nav[data-pagination] a[rel="${r}"]`).getAttribute("href", { timeout: 300 }).catch(() => null);
    const prev = await rel("prev");
    const next = await rel("next");
    if (prev !== (n > 1 ? urlOf(n - 1) : null)) problems.push(`${url}: rel=prev is ${prev}`);
    if (next !== (n < pages ? urlOf(n + 1) : null)) problems.push(`${url}: rel=next is ${next}`);
    if (n === 1 && pages > 1) {
      const linked = new Set(await page.locator("main nav[data-pagination] a").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
      const missing = Array.from({ length: pages }, (_, i) => urlOf(i + 1)).filter((u) => !linked.has(u));
      if (missing.length) problems.push(`${url}: page 1 does not link page(s) ${missing.join(", ")}`);
    }
  }
  const beyond = await page.request.get(ORIGIN + urlOf(pages + 1), { maxRedirects: 0 });
  if (beyond.status() !== 404) problems.push(`${urlOf(pages + 1)}: answers ${beyond.status()}, expected 404`);
  if (JSON.stringify(listed) !== JSON.stringify(expected)) {
    const missing = expected.filter((h) => !listed.includes(h));
    const extra = listed.filter((h) => !expected.includes(h));
    problems.push(`${base}: listed ${listed.length} articles over ${pages} page(s), expected ${expected.length} (missing ${missing.slice(0, 5).join(", ") || "none"}; unexpected ${extra.slice(0, 5).join(", ") || "none"}; order differs otherwise)`);
  }
  return problems;
}

/** First discovered page of each type in each language. */
function samplePages(): SitePage[] {
  const seen = new Set<string>();
  return PAGES.filter((p) => {
    const k = `${p.lang}:${p.type}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Expected language-switcher target for a page, derived from content + routes. */
function expectedAlternate(p: SitePage): string {
  const target = other(p.lang);
  if (p.type === "post") {
    const slug = decodeURIComponent(p.url.split("/").filter(Boolean).at(-1)!);
    const post = content.posts.find((q) => q.lang === p.lang && q.slug === slug);
    const tr = post ? content.translationOf(post) : null;
    return tr ? postUrl(tr) : homeUrl(target);
  }
  // Page N of a list goes to the other language's first page (the lists differ).
  const segs = (p.lang === "tr" ? p.url.replace(/^\/tr/, "") : p.url).split("/").filter(Boolean);
  const base = splitPageSuffix(segs).base;
  const rest = "/" + base.join("/") + (base.length ? "/" : "");
  return target === "tr" ? `/tr${rest}` : rest;
}

const switcher = (page: Page) => page.locator("header a[hreflang]");

/* -------------------------------------------------------------------------- */
/* (a) Keyboard                                                               */
/* -------------------------------------------------------------------------- */

test.describe("journey (a) keyboard", () => {
  for (const p of samplePages()) {
    test(`${p.url} first Tab focuses the visible skip link and Enter moves focus into main`, async ({ page }) => {
      await openPage(page, ORIGIN + p.url);
      await page.keyboard.press("Tab");
      const first = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const r = el?.getBoundingClientRect();
        return { href: el?.getAttribute("href"), w: r?.width ?? 0, h: r?.height ?? 0, text: el?.textContent?.trim() };
      });
      expect(first.href, "first Tab stop must be the skip link").toBe("#main");
      expect(first.w > 1 && first.h > 1, `skip link is visible when focused (box ${first.w}x${first.h})`).toBe(true);

      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/#main$/);
      const inMainNow = await page.evaluate(() => !!document.getElementById("main")?.contains(document.activeElement));
      let inMain = inMainNow;
      if (!inMainNow) {
        // Browsers move the sequential-focus starting point to the target; the next Tab must land inside main.
        await page.keyboard.press("Tab");
        inMain = await page.evaluate(() => !!document.getElementById("main")?.contains(document.activeElement));
      }
      expect(inMain, "after activating the skip link, focus (or the next Tab stop) is inside <main id=main>").toBe(true);
    });

    test(`${p.url} every focused element shows a visible focus indicator`, async ({ page }) => {
      await openPage(page, ORIGIN + p.url);
      const missing: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press("Tab");
        const info = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          const s = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 1 && !/rgba\(.*,\s*0\)$|transparent/.test(s.outlineColor);
          const shadow = s.boxShadow !== "none";
          return {
            key: `${el.tagName}|${el.getAttribute("href")}|${el.textContent?.trim().slice(0, 40)}|${Math.round(r.top + scrollY)}`,
            label: `<${el.tagName.toLowerCase()} href="${el.getAttribute("href") ?? ""}"> "${el.textContent?.trim().slice(0, 40)}"`,
            ok: outline || shadow,
            visible: r.width > 0 && r.height > 0,
            detail: `outline: ${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}; box-shadow: ${s.boxShadow}`,
          };
        });
        if (!info) break;
        if (seen.has(info.key)) break; // wrapped around
        seen.add(info.key);
        if (!info.ok || !info.visible) missing.push(`${info.label} (${info.visible ? "" : "not visible; "}${info.detail})`);
      }
      expect(seen.size, "number of Tab stops reached").toBeGreaterThan(3);
      expect(missing, `focused elements without a visible focus indicator on ${p.url}`).toEqual([]);
    });
  }
});

/* -------------------------------------------------------------------------- */
/* (b) Mobile 375px: reachable, tappable, >= 44x44 targets                    */
/* -------------------------------------------------------------------------- */

const MIN_TARGET = 44;

async function targetProblems(links: Locator, what: string, minCount = 0): Promise<string[]> {
  const problems: string[] = [];
  const n = await links.count();
  if (n < minCount) problems.push(`expected at least ${minCount} ${what}(s), found ${n}`);
  for (let i = 0; i < n; i++) {
    const a = links.nth(i);
    if (!(await a.isVisible())) continue;
    await a.scrollIntoViewIfNeeded();
    const r = await a.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        w: b.width,
        h: b.height,
        text: el.textContent?.trim() ?? "",
        href: el.getAttribute("href"),
        // 1 px tolerance: scrollIntoViewIfNeeded aligns a target to the viewport edge, and a
        // fractional layout position can leave it a sub-pixel past innerHeight.
        inView: b.left >= -1 && b.right <= innerWidth + 1 && b.top >= -1 && b.bottom <= innerHeight + 1,
        hittable: !!hit && (hit === el || el.contains(hit)),
      };
    });
    const label = `${what} "${r.text}" (${r.href})`;
    if (r.w < MIN_TARGET || r.h < MIN_TARGET) problems.push(`${label} is ${r.w.toFixed(1)}x${r.h.toFixed(1)} px, below ${MIN_TARGET}x${MIN_TARGET}`);
    if (!r.inView) problems.push(`${label} cannot be scrolled fully into view`);
    if (!r.hittable) problems.push(`${label} is covered by another element at its centre`);
  }
  return problems;
}

test.describe("journey (b) mobile 375px", () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  for (const lang of LANGS) {
    const nav = [modelsUrl(lang), compareIndexUrl(lang), pricingUrl(lang), staticPageUrl(lang, "about")];

    test(`[${lang}] every primary nav destination is reachable by tapping from home`, async ({ page }) => {
      for (const href of nav) {
        await openPage(page, ORIGIN + homeUrl(lang));
        const link = page.locator(`header nav a[href="${href}"]`);
        await expect(link, `primary nav link to ${href}`).toHaveCount(1);
        await link.scrollIntoViewIfNeeded();
        await link.tap();
        await expect(page, `tapping the nav link lands on ${href}`).toHaveURL(ORIGIN + href);
      }
    });

    const typesToCheck: PageType[] = ["home", "post", "company", "topic", "model", "static"];
    for (const type of typesToCheck) {
      const p = PAGES.find((x) => x.lang === lang && x.type === type);
      if (!p) continue;
      test(`[${lang}] ${p.url} tap targets (nav, switcher, tabs, chips, footer) are at least 44x44`, async ({ page }) => {
        const t = getDictionary(lang);
        await openPage(page, ORIGIN + p.url);
        const problems = [
          ...(await targetProblems(page.locator("header nav a"), "primary nav link", 4)),
          ...(await targetProblems(switcher(page), "language switcher", 1)),
          // Company/topic tabs exist on home only (TopicTabs); chips are the TagChips pills (rounded-full).
          ...(p.type === "home" ? await targetProblems(page.locator(`main nav[aria-label="${t.tabs.label}"] a`), "tab", 2) : []),
          ...(await targetProblems(page.locator("main a.rounded-full"), "chip", p.type === "post" || p.type === "topic" ? 1 : 0)),
          ...(await targetProblems(page.locator("footer a"), "footer link", 3)),
        ];
        expect(problems, `tap target problems on ${p.url} at 375px`).toEqual([]);
      });
    }
  }
});

/* -------------------------------------------------------------------------- */
/* (c) Language switch                                                        */
/* -------------------------------------------------------------------------- */

test.describe("journey (c) language switch", () => {
  const pairs = content.postsIn("en").flatMap((p) => {
    const tr = content.translationOf(p);
    return tr ? [{ en: p, tr }] : [];
  });

  test("there is at least one translated article pair to test", () => {
    expect(pairs.length).toBeGreaterThan(0);
  });

  for (const { en, tr } of pairs) {
    test(`article ${postUrl(en)} -> ${postUrl(tr)} -> back lands on the matching articles`, async ({ page }) => {
      await openPage(page, ORIGIN + postUrl(en));
      await switcher(page).click();
      await expect(page).toHaveURL(ORIGIN + postUrl(tr));
      await expect(page.locator("h1")).toHaveText(tr.title);
      await expect(page.locator("html")).toHaveAttribute("lang", "tr");
      await switcher(page).click();
      await expect(page).toHaveURL(ORIGIN + postUrl(en));
      await expect(page.locator("h1")).toHaveText(en.title);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    });
  }

  for (const p of samplePages()) {
    test(`clicking the switcher on ${p.url} (${p.type}) opens the equivalent page`, async ({ page }) => {
      const expected = expectedAlternate(p);
      await openPage(page, ORIGIN + p.url);
      await switcher(page).click();
      await expect(page).toHaveURL(ORIGIN + expected);
      await expect(page.locator("html")).toHaveAttribute("lang", other(p.lang));
    });
  }

  test("on every page the switcher links to the equivalent page, which exists", async ({ page }) => {
    // One test visits every page of the site (750+ at 117 articles): its budget grows with the page count.
    test.setTimeout(Math.max(60_000, PAGES.length * 400));
    const urls = new Set(PAGES.map((p) => p.url));
    const problems: string[] = [];
    for (const p of PAGES) {
      await page.goto(ORIGIN + p.url, { waitUntil: "domcontentloaded" });
      const hrefs = await switcher(page).evaluateAll((as) => as.map((a) => [a.getAttribute("href"), a.getAttribute("hreflang")]));
      const expected = expectedAlternate(p);
      if (hrefs.length !== 1) problems.push(`${p.url}: ${hrefs.length} switcher links`);
      else {
        const [href, hreflang] = hrefs[0];
        if (href !== expected) problems.push(`${p.url}: switcher goes to ${href}, expected ${expected}`);
        if (hreflang !== other(p.lang)) problems.push(`${p.url}: switcher hreflang=${hreflang}`);
        if (href && !urls.has(href)) problems.push(`${p.url}: switcher target ${href} is not an exported page`);
      }
    }
    expect(problems).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* (d) Hub linking from the featured company                                  */
/* -------------------------------------------------------------------------- */

test.describe("journey (d) featured company hub", () => {
  const featured = content.featured;
  test("the featured company exists in the content", () => {
    expect(featured, "company with the featured id").not.toBeNull();
  });
  if (!featured) return;
  const models = content.models.filter((m) => m.companyId === featured.id);

  for (const lang of LANGS) {
    // Rule: the hub's first page links every model of the company in one click;
    // its article list, paginated like the home feed (FEED_PAGE_SIZE per page,
    // continuation pages chained with rel="next"), lists exactly the articles
    // whose `companies` include the company, newest first, each once.
    test(`[${lang}] ${companyUrl(lang, featured.slug)} links every ${featured.name} model, and its article list (with continuation pages) is exactly the posts that list ${featured.name}`, async ({ page }) => {
      await openPage(page, ORIGIN + companyUrl(lang, featured.slug));
      const hrefs = new Set(await page.locator("main a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
      const missingModels = models.map((m) => modelUrl(lang, m.slug)).filter((u) => !hrefs.has(u));
      expect(missingModels, "models not linked from the hub's first page").toEqual([]);

      const expected = content.postsIn(lang).filter((p) => p.companies.includes(featured.id)).map((p) => postUrl(p));
      const listed: string[] = [];
      const pageSizes: number[] = [];
      let url: string | null = companyUrl(lang, featured.slug);
      for (let i = 0; url && i < 50; i++) {
        if (i > 0) await openPage(page, ORIGIN + url);
        const cards = await page.locator("main article").evaluateAll((els) => els.map((el) => el.querySelector("h2 a, h3 a")?.getAttribute("href") ?? ""));
        pageSizes.push(cards.length);
        listed.push(...cards);
        url = await page.locator('main nav[data-pagination] a[rel="next"]').getAttribute("href", { timeout: 1000 }).catch(() => null);
      }
      expect(listed, `articles listed across ${pageSizes.length} hub page(s)`).toEqual(expected);
      expect(pageSizes.length).toBe(pageCount(expected.length, FEED_PAGE_SIZE));
      expect(pageSizes.slice(0, -1).every((n) => n === FEED_PAGE_SIZE), `page sizes ${pageSizes.join(", ")}`).toBe(true);
      // One click really gets there: follow the first model link.
      if (models[0]) {
        await openPage(page, ORIGIN + companyUrl(lang, featured.slug));
        await page.locator(`main a[href="${modelUrl(lang, models[0].slug)}"]`).first().click();
        await expect(page).toHaveURL(ORIGIN + modelUrl(lang, models[0].slug));
      }
    });

    test(`[${lang}] every model page links back to its company`, async ({ page }) => {
      const problems: string[] = [];
      for (const m of content.models) {
        const company = content.companies.find((c) => c.id === m.companyId)!;
        await page.goto(ORIGIN + modelUrl(lang, m.slug), { waitUntil: "domcontentloaded" });
        const n = await page.locator(`main a[href="${companyUrl(lang, company.slug)}"]`).count();
        if (n === 0) problems.push(`${modelUrl(lang, m.slug)} has no link to ${companyUrl(lang, company.slug)}`);
      }
      expect(problems).toEqual([]);
    });
  }
});

/* -------------------------------------------------------------------------- */
/* (e) Home feed order and company tabs                                       */
/* -------------------------------------------------------------------------- */

test.describe("journey (e) home feed", () => {
  for (const lang of LANGS) {
    test(`[${lang}] home lists posts newest first, matching the content (across all feed pages)`, async ({ page }) => {
      // Follows rel="next" from the home page through every feed page.
      const cards: { date: string; href: string }[] = [];
      let url: string | null = homeUrl(lang);
      for (let i = 0; url && i < 100; i++) {
        await openPage(page, ORIGIN + url);
        cards.push(
          ...(await page.locator("main article").evaluateAll((els) =>
            els.map((el) => ({ date: el.querySelector("time")?.getAttribute("datetime") ?? "", href: el.querySelector("h2 a, h3 a")?.getAttribute("href") ?? "" })),
          )),
        );
        url = await page.locator('main nav[data-pagination] a[rel="next"]').getAttribute("href", { timeout: 1000 }).catch(() => null);
      }
      const dates = cards.map((c) => Date.parse(c.date));
      for (let i = 1; i < dates.length; i++) {
        expect(dates[i], `card ${i + 1} (${cards[i].href}) is not newer than card ${i}`).toBeLessThanOrEqual(dates[i - 1]);
      }
      expect(cards.map((c) => c.href)).toEqual(content.postsIn(lang).map((p) => postUrl(p)));
    });

    test(`[${lang}] home states what the site is in a visible h1 and lead, links the featured hub first, and never claims to be the lab's site`, async ({ page }) => {
      const t = getDictionary(lang);
      await openPage(page, ORIGIN + homeUrl(lang));
      const h1 = page.locator("h1");
      await expect(h1).toHaveCount(1);
      await expect(h1).toBeVisible();
      await expect(h1).toHaveText(t.home.heading);
      expect(t.home.heading).toContain(content.featured!.name);
      // The wordmark stays the brand in the header; the h1 is not the brand.
      await expect(page.locator("header a").first()).toHaveText(t.siteName);
      const intro = page.locator("[data-home-intro]");
      await expect(intro).toContainText(t.home.lead);
      expect(t.home.lead).toMatch(lang === "en" ? /not affiliated with OpenAI/ : /OpenAI ile bir bağlantısı yoktur/);
      const links = await intro.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      expect(links).toEqual([companyUrl(lang, content.featured!.slug), pricingUrl(lang), modelsUrl(lang)]);
      // Intro sits above the tabs.
      const above = await page.evaluate((label) => {
        const intro = document.querySelector("[data-home-intro]")!;
        const tabs = document.querySelector(`main nav[aria-label="${label}"]`)!;
        return Boolean(intro.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING);
      }, t.tabs.label);
      expect(above).toBe(true);
    });

    test(`[${lang}] the featured company is the first company tab`, async ({ page }) => {
      const t = getDictionary(lang);
      await openPage(page, ORIGIN + homeUrl(lang));
      const tabs = await page.locator(`main nav[aria-label="${t.tabs.label}"] a`).evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      const companyHrefs = new Set(content.companies.map((c) => companyUrl(lang, c.slug)));
      const firstCompanyTab = tabs.find((h) => h && companyHrefs.has(h));
      expect(firstCompanyTab).toBe(companyUrl(lang, content.featured!.slug));
    });

    test(`[${lang}] every topic with articles has a page, linked from home and, visibly at 390px, from the /blog/ archive`, async ({ browser }) => {
      const topics = content.topics.filter((tp) => content.postsIn(lang).some((p) => p.topics.includes(tp.slug)));
      // The registry's newer topics are among them (they have articles in both languages).
      for (const slug of ["concepts", "business", "products"]) expect(topics.map((tp) => tp.slug), slug).toContain(slug);
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      const problems: string[] = [];
      for (const tp of topics) {
        const r = await page.request.get(ORIGIN + topicUrl(lang, tp.slug));
        if (r.status() !== 200) problems.push(`${topicUrl(lang, tp.slug)} answers ${r.status()}`);
      }
      await openPage(page, ORIGIN + homeUrl(lang));
      const fromHome = new Set(await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
      for (const tp of topics) if (!fromHome.has(topicUrl(lang, tp.slug))) problems.push(`home does not link ${topicUrl(lang, tp.slug)}`);
      await openPage(page, ORIGIN + blogUrl(lang));
      for (const tp of topics) {
        const link = page.locator(`main a[href="${topicUrl(lang, tp.slug)}"]`).first();
        if (!(await link.isVisible().catch(() => false))) problems.push(`/blog/ does not visibly link ${topicUrl(lang, tp.slug)} at 390px`);
      }
      await ctx.close();
      expect(problems).toEqual([]);
    });

    test(`[${lang}] the header nav and the home tabs fit a 390px screen (no horizontal overflow, nothing clipped)`, async ({ browser }) => {
      const t = getDictionary(lang);
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      await openPage(page, ORIGIN + homeUrl(lang));
      const r = await page.evaluate((tabsLabel) => {
        const vw = document.documentElement.clientWidth;
        const out: string[] = [];
        if (document.documentElement.scrollWidth > vw) out.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
        for (const [what, sel] of [["header nav", "header nav a"], ["tab", `main nav[aria-label="${tabsLabel}"] a`]] as const) {
          for (const a of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
            const b = a.getBoundingClientRect();
            if (b.left < 0 || b.right > vw + 0.5) out.push(`${what} "${a.textContent?.trim()}" spans ${Math.round(b.left)}..${Math.round(b.right)} of ${vw}`);
            if (a.scrollWidth > a.clientWidth + 1) out.push(`${what} "${a.textContent?.trim()}" is clipped`);
          }
        }
        const tabs = document.querySelector<HTMLElement>(`main nav[aria-label="${tabsLabel}"]`);
        const rows = tabs ? new Set(Array.from(tabs.querySelectorAll("li")).map((li) => Math.round(li.getBoundingClientRect().top))).size : 0;
        return { out, rows };
      }, t.tabs.label);
      await ctx.close();
      expect(r.out).toEqual([]);
      // The tabs wrap; at 390px they must not turn into a wall of links above the feed.
      expect(r.rows, "rows of home tabs at 390px").toBeLessThanOrEqual(4);
    });

    test(`[${lang}] the pricing chart is short on a phone (one row per lab) and shows the per-model panels on a wide screen`, async ({ browser }) => {
      for (const [width, expectPanels] of [[390, false], [1280, true]] as const) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 } });
        const page = await ctx.newPage();
        await openPage(page, ORIGIN + pricingUrl(lang));
        const fig = page.locator('figure[data-chart="pricing-overview"]');
        await expect(fig).toHaveCount(1);
        const box = await fig.boundingBox();
        const panels = await fig.locator(".chart-panel").evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).length);
        const rangeRows = await fig.locator(".chart-narrow .chart-row:not(.chart-row--axis)").evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).length);
        await ctx.close();
        if (expectPanels) {
          expect(panels, `panels visible at ${width}px`).toBeGreaterThan(1);
          expect(rangeRows, `range rows hidden at ${width}px`).toBe(0);
        } else {
          expect(panels, `panels hidden at ${width}px`).toBe(0);
          expect(rangeRows, `one range row per lab at ${width}px`).toBeGreaterThan(1);
          expect(box!.height, `pricing chart height at ${width}px`).toBeLessThan(900);
        }
      }
    });
  }
});

/* -------------------------------------------------------------------------- */
/* (f) Without JavaScript                                                     */
/* -------------------------------------------------------------------------- */

test.describe("journey (f) without JavaScript", () => {
  for (const p of PAGES) {
    test(`${p.url} is fully readable without JavaScript`, async ({ browser }) => {
      const snapshot = async (js: boolean) => {
        const ctx = await browser.newContext({ javaScriptEnabled: js, viewport: { width: 1440, height: 900 } });
        const page = await ctx.newPage();
        await page.goto(ORIGIN + p.url, { waitUntil: "load" });
        const snap = await page.evaluate(() => ({
          main: (document.querySelector("main")?.innerText ?? "").trim(),
          links: Array.from(document.querySelectorAll("a[href]")).map((a) => a.getAttribute("href")),
          tables: document.querySelectorAll("table").length,
          navLinks: document.querySelectorAll("header nav a[href]").length,
          h1: document.querySelector("h1")?.textContent?.trim() ?? "",
        }));
        await ctx.close();
        return snap;
      };
      const [off, on] = [await snapshot(false), await snapshot(true)];
      expect(off.main.length, "main text without JS").toBeGreaterThan(0);
      expect(off.navLinks, "primary nav links without JS").toBeGreaterThanOrEqual(4);
      expect(off.h1, "h1 without JS").toBe(on.h1);
      expect(off.tables, "tables without JS").toBe(on.tables);
      expect(off.links, "links without JS").toEqual(on.links);
      expect(off.main, "main text without JS equals main text with JS").toBe(on.main);
      if (p.type === "post") {
        const slug = decodeURIComponent(p.url.split("/").filter(Boolean).at(-1)!);
        const post = content.posts.find((q) => q.lang === p.lang && q.slug === slug)!;
        for (const s of post.summary) expect(off.main, "summary line in the static HTML").toContain(s);
        for (const s of post.sources) expect(off.links, `source link ${s.url}`).toContain(s.url);
      }
    });
  }
});

/* -------------------------------------------------------------------------- */
/* (g) Internal linking: entity links, related links, archive, pagination      */
/* -------------------------------------------------------------------------- */

test.describe("journey (g) internal links", () => {
  const indexable = (url: string) => {
    const p = PAGES.find((x) => x.url === url);
    if (!p) return false;
    return !/<meta name="robots" content="[^"]*noindex/.test(fs.readFileSync(p.file, "utf8"));
  };

  for (const lang of LANGS) {
    test(`[${lang}] article bodies auto-link the first mention of tracked entities, once, never in headings or code`, async ({ page }) => {
      const problems: string[] = [];
      let total = 0;
      for (const post of content.postsIn(lang)) {
        await page.goto(ORIGIN + postUrl(post), { waitUntil: "domcontentloaded" });
        const links = await page.locator("[data-post-body] a[data-entity-link]").evaluateAll((as) =>
          as.map((a) => ({
            key: a.getAttribute("data-entity-link") ?? "",
            href: a.getAttribute("href") ?? "",
            text: a.textContent ?? "",
            next: a.nextSibling?.textContent?.slice(0, 3) ?? "",
            inForbidden: !!a.closest("h1, h2, h3, h4, h5, h6, code, pre, th, sup, [data-footnotes]"),
          })),
        );
        total += links.length;
        const keys = links.map((l) => l.key);
        if (new Set(keys).size !== keys.length) problems.push(`${postUrl(post)}: an entity is auto-linked twice (${keys.join(", ")})`);
        for (const l of links) {
          if (l.inForbidden) problems.push(`${postUrl(post)}: auto-link "${l.text}" inside a heading/code/table header/footnote`);
          if (!indexable(l.href)) problems.push(`${postUrl(post)}: auto-link "${l.text}" -> ${l.href} is not an indexable page`);
          if (!l.href.startsWith(lang === "tr" ? "/tr/" : "/") || (lang === "en" && l.href.startsWith("/tr/"))) problems.push(`${postUrl(post)}: auto-link to the other language: ${l.href}`);
          if (/['’]/.test(l.text)) problems.push(`${postUrl(post)}: auto-link text includes an apostrophe suffix: "${l.text}"`);
        }
      }
      expect(problems).toEqual([]);
      expect(total, "auto-links across the real articles").toBeGreaterThan(0);
    });
  }

  // Rule: when the first linkable mention of OpenAI carries a Turkish suffix
  // ("OpenAI'ın"), the automatic link covers "OpenAI" only and the suffix
  // follows it as text. Articles that already link the hub by hand get no
  // automatic link (entity-links.ts), so they cannot exercise this; the
  // rendered link decides which mention was first, not a guess from the source.
  test("[tr] a Turkish suffix after an apostrophe stays outside the link (OpenAI'ın)", async ({ page }) => {
    const hub = companyUrl("tr", "openai");
    const candidates = content.postsIn("tr").filter((p) => /OpenAI['’]\p{L}/u.test(p.body) && !p.body.includes(`](${hub})`));
    expect(candidates.length, "Turkish articles with a suffixed OpenAI mention and no hand-written hub link").toBeGreaterThan(0);
    const suffixed: string[] = [];
    for (const post of candidates) {
      await page.goto(ORIGIN + postUrl(post), { waitUntil: "domcontentloaded" });
      const link = page.locator(`[data-post-body] a[data-entity-link="company:openai"]`);
      const count = await link.count();
      expect(count, `${postUrl(post)} auto-links OpenAI at most once`).toBeLessThanOrEqual(1);
      if (count === 0) continue; // every mention is in a heading, table header, link or code
      const next = await link.evaluate((a) => a.nextSibling?.textContent ?? "");
      if (!/^['’]\p{L}/u.test(next)) continue;
      await expect(link).toHaveText("OpenAI");
      await expect(link).toHaveAttribute("href", hub);
      suffixed.push(postUrl(post));
    }
    expect(suffixed.length, "articles whose OpenAI auto-link is followed by an apostrophe suffix").toBeGreaterThan(0);
  });

  for (const lang of LANGS) {
    test(`[${lang}] each article links its covered companies/models and its chronological neighbours`, async ({ page }) => {
      const t = getDictionary(lang);
      const posts = content.postsIn(lang);
      const problems: string[] = [];
      for (const [i, post] of posts.entries()) {
        await page.goto(ORIGIN + postUrl(post), { waitUntil: "domcontentloaded" });
        const strip = await page.locator("nav[aria-labelledby=post-covered] a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
        for (const id of post.companies) {
          const c = content.companies.find((x) => x.id === id)!;
          if (!strip.includes(companyUrl(lang, c.slug))) problems.push(`${postUrl(post)}: no "${t.post.inThisArticle}" link to ${c.name}`);
        }
        for (const id of post.models) {
          const m = content.models.find((x) => x.id === id)!;
          const href = modelUrl(lang, m.slug);
          if (indexable(href) !== strip.includes(href)) problems.push(`${postUrl(post)}: strip link to ${href} should be present iff the page is indexable`);
        }
        const adjacent = page.locator(`nav[aria-label="${t.post.adjacentLabel}"]`);
        const older = await adjacent.locator('a[rel="prev"]').getAttribute("href", { timeout: 500 }).catch(() => null);
        const newer = await adjacent.locator('a[rel="next"]').getAttribute("href", { timeout: 500 }).catch(() => null);
        if (older !== (posts[i + 1] ? postUrl(posts[i + 1]) : null)) problems.push(`${postUrl(post)}: previous article is ${older}`);
        if (newer !== (posts[i - 1] ? postUrl(posts[i - 1]) : null)) problems.push(`${postUrl(post)}: next article is ${newer}`);
        if ((await page.locator(`main nav a[href="${blogUrl(lang)}"]`).count()) === 0) problems.push(`${postUrl(post)}: breadcrumb does not link the archive`);
      }
      expect(problems).toEqual([]);
    });

    test(`[${lang}] the /blog/ archive is linked from home and pages through every article newest first (${ARCHIVE_PAGE_SIZE} per page)`, async ({ page }) => {
      await openPage(page, ORIGIN + homeUrl(lang));
      await expect(page.locator(`main a[href="${blogUrl(lang)}"]`)).toHaveCount(1);
      expect(await listProblems(page, blogUrl(lang), content.postsIn(lang).map((p) => postUrl(p)), ARCHIVE_PAGE_SIZE)).toEqual([]);
    });

    test(`[${lang}] every topic page and every company hub pages through exactly its articles (${FEED_PAGE_SIZE} per page)`, async ({ page }) => {
      const problems: string[] = [];
      const posts = content.postsIn(lang);
      for (const topic of content.topics) {
        const expected = posts.filter((p) => p.topics.includes(topic.slug)).map((p) => postUrl(p));
        if (expected.length === 0) continue; // topic pages exist only in languages with posts on them
        problems.push(...(await listProblems(page, topicUrl(lang, topic.slug), expected, FEED_PAGE_SIZE)));
      }
      for (const c of content.companies) {
        const expected = posts.filter((p) => p.companies.includes(c.id)).map((p) => postUrl(p));
        problems.push(...(await listProblems(page, companyUrl(lang, c.slug), expected, FEED_PAGE_SIZE)));
      }
      expect(problems).toEqual([]);
    });

    test(`[${lang}] pricing links every company; company pages link their sibling companies; model pages link pricing`, async ({ page }) => {
      await openPage(page, ORIGIN + pricingUrl(lang));
      const fromPricing = new Set(await page.locator("main a").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
      expect(content.companies.map((c) => companyUrl(lang, c.slug)).filter((u) => !fromPricing.has(u))).toEqual([]);
      for (const c of content.companies) {
        await page.goto(ORIGIN + companyUrl(lang, c.slug), { waitUntil: "domcontentloaded" });
        const hrefs = new Set(await page.locator("main a").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
        const missing = content.companies.filter((o) => o.id !== c.id && !hrefs.has(companyUrl(lang, o.slug)));
        expect(missing.map((o) => o.slug), `siblings missing on ${companyUrl(lang, c.slug)}`).toEqual([]);
      }
      for (const m of content.models) {
        await page.goto(ORIGIN + modelUrl(lang, m.slug), { waitUntil: "domcontentloaded" });
        expect(await page.locator(`main a[href="${pricingUrl(lang)}"]`).count(), `${modelUrl(lang, m.slug)} links pricing`).toBeGreaterThan(0);
      }
    });

    test(`[${lang}] pagination URLs that do not exist answer 404 (no /page/1/, nothing past the last page)`, async ({ request }) => {
      const pages = pageCount(content.postsIn(lang).length, FEED_PAGE_SIZE);
      const prefix = lang === "tr" ? "/tr" : "";
      for (const u of [`${prefix}/page/1/`, `${prefix}/page/${pages + 1}/`, `${prefix}/blog/page/1/`, `${prefix}/page/02/`, `${companyUrl(lang, content.featured!.slug)}page/1/`]) {
        expect((await request.get(ORIGIN + u, { maxRedirects: 0 })).status(), u).toBe(404);
      }
    });
  }
});
