/**
 * Shared helpers for the smoke (real content) and edge (fixture) browser suites.
 * Pages are discovered from the exported folder, never hard-coded.
 */
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

export type PageType =
  | "home"
  | "blog"
  | "post"
  | "company"
  | "models"
  | "model"
  | "compareIndex"
  | "compare"
  | "pricing"
  | "topic"
  | "static";

/** `pageNumber` is set on continuation pages of a paginated list (`.../page/{n}/`, n >= 2). */
export type SitePage = { url: string; lang: "en" | "tr"; type: PageType; file: string; pageNumber?: number };

const STATIC = new Set(["about", "methodology", "corrections"]);
/** Not part of the public site: the 404 page (also emitted as /404/ and /_not-found/). */
const EXCLUDED_TOP = new Set(["_next", "404", "_not-found"]);

/** Splits a trailing `page/{n}` off a path: `["openai", "page", "2"]` -> `{ base: ["openai"], pageNumber: 2 }`. */
export function splitPageSuffix(segments: string[]): { base: string[]; pageNumber?: number } {
  const n = segments.length;
  if (n >= 2 && segments[n - 2] === "page" && /^[1-9]\d*$/.test(segments[n - 1])) {
    return { base: segments.slice(0, -2), pageNumber: Number(segments[n - 1]) };
  }
  return { base: segments };
}

function classify(segments: string[]): PageType {
  const [a, b] = segments;
  if (segments.length === 0) return "home";
  if (a === "blog") return b ? "post" : "blog";
  if (a === "models") return b ? "model" : "models";
  if (a === "compare") return b ? "compare" : "compareIndex";
  if (a === "pricing") return "pricing";
  if (a === "topics" && b) return "topic";
  if (STATIC.has(a)) return "static";
  return "company";
}

/** Every `index.html` under `outDir`, as site URLs ("/", "/tr/models/", ...), sorted. */
export function discoverPages(outDir: string): SitePage[] {
  const pages: SitePage[] = [];
  const walk = (dir: string, segs: string[]) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (segs.length === 0 && EXCLUDED_TOP.has(e.name)) continue;
        walk(path.join(dir, e.name), [...segs, e.name]);
      } else if (e.name === "index.html") {
        const lang = segs[0] === "tr" ? "tr" : "en";
        const rest = lang === "tr" ? segs.slice(1) : segs;
        const url = "/" + segs.map(encodeURIComponent).join("/") + (segs.length ? "/" : "");
        const { base, pageNumber } = splitPageSuffix(rest);
        pages.push({ url, lang, type: classify(base), file: path.join(dir, e.name), ...(pageNumber ? { pageNumber } : {}) });
      }
    }
  };
  walk(outDir, []);
  return pages.sort((x, y) => x.url.localeCompare(y.url));
}

export const WIDTHS = [375, 768, 1024, 1440] as const;
export const FORBIDDEN_TEXT = ["undefined", "NaN", "Invalid Date", "[object Object]"] as const;

/* -------------------------------------------------------------------------- */
/* Load guard: console, page errors, failed requests, hydration               */
/* -------------------------------------------------------------------------- */

export type LoadProblems = string[];

/** Starts recording problems; call before `page.goto`. */
export function guardPage(page: Page, origin: string): LoadProblems {
  const problems: LoadProblems = [];
  page.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error") problems.push(`console.error: ${text.slice(0, 400)}`);
    else if (/hydrat/i.test(text)) problems.push(`hydration ${msg.type()}: ${text.slice(0, 400)}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message.slice(0, 400)}`));
  page.on("requestfailed", (req) => {
    if (req.url().startsWith(origin)) problems.push(`request failed: ${req.url()} (${req.failure()?.errorText})`);
  });
  page.on("response", (res) => {
    if (res.url().startsWith(origin) && res.status() >= 400) problems.push(`HTTP ${res.status()}: ${res.url()}`);
  });
  return problems;
}

/** Navigates and waits until the page, its fonts and Next's prefetches have settled. */
export async function openPage(page: Page, url: string) {
  const res = await page.goto(url, { waitUntil: "load" });
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return res;
}

/* -------------------------------------------------------------------------- */
/* Overflow                                                                   */
/* -------------------------------------------------------------------------- */

export type OverflowReport = {
  innerWidth: number;
  clientWidth: number;
  scrollWidth: number;
  offenders: { desc: string; path: string; left: number; right: number; width: number; text: string }[];
};

/**
 * Measures horizontal overflow. Two signals:
 * 1. `documentElement.scrollWidth > clientWidth` (the page scrolls sideways);
 * 2. any rendered element whose box extends past the viewport edge and is not
 *    inside a narrower clipping/scrolling container (body has
 *    `overflow-x: clip`, which hides overflow instead of scrolling, so signal 1
 *    alone would miss content that is cut off).
 */
export async function measureOverflow(page: Page): Promise<OverflowReport> {
  return page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const describe = (el: Element) => {
      const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 4).join(".") : "";
      return `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls}>`;
    };
    const pathOf = (el: Element) => {
      const parts: string[] = [];
      for (let n: Element | null = el; n && n !== document.body && parts.length < 6; n = n.parentElement) {
        const idx = n.parentElement ? Array.from(n.parentElement.children).indexOf(n) + 1 : 1;
        parts.unshift(`${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ""}:nth-child(${idx})`);
      }
      return "body > " + parts.join(" > ");
    };
    const inside = (r: DOMRect) => r.right <= vw + 0.5 && r.left >= -0.5;
    /**
     * Is `el` clipped by a scrolling/clipping ancestor that itself fits the
     * viewport? Follows the containing-block chain: an absolutely positioned
     * element (e.g. an sr-only span) is only clipped by its offsetParent and
     * that element's own chain, not by the overflow:auto wrapper it sits in.
     * html/body never count (body's overflow-x: clip hides, it does not fix).
     */
    const contained = (el: Element): boolean => {
      let node = el as HTMLElement;
      for (;;) {
        const pos = getComputedStyle(node).position;
        if (pos === "fixed") return false;
        const next = (pos === "absolute" ? node.offsetParent : node.parentElement) as HTMLElement | null;
        if (!next || next === document.body || next === de) return false;
        if (getComputedStyle(next).overflowX !== "visible" && inside(next.getBoundingClientRect())) return true;
        node = next;
      }
    };
    const offenders: OverflowReport["offenders"] = [];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (inside(r)) continue;
      // A 1px visually-hidden box (sr-only, margin -1px) poking out on the left hides nothing and cannot
      // be scrolled to; on the right it still creates scrollable overflow, so it counts there.
      if (r.right <= vw + 0.5 && r.width <= 1 && r.height <= 1) continue;
      const s = getComputedStyle(el);
      if (s.visibility === "hidden" || s.display === "contents") continue;
      if (contained(el)) continue;
      offenders.push({
        desc: describe(el),
        path: pathOf(el),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60),
      });
    }
    // Widest first; among equal right edges, the outermost element (root cause) first.
    offenders.sort((a, b) => b.right - a.right || a.path.split(">").length - b.path.split(">").length);
    return { innerWidth: window.innerWidth, clientWidth: vw, scrollWidth: de.scrollWidth, offenders: offenders.slice(0, 8) };
  });
}

export function formatOverflow(url: string, width: number, r: OverflowReport): string {
  const lines = [
    `Horizontal overflow on ${url} at ${width}px: documentElement.scrollWidth=${r.scrollWidth}, clientWidth=${r.clientWidth}.`,
  ];
  if (r.offenders.length === 0) {
    lines.push("No rendered element lies past the viewport edge; the overflow comes from scrollable overflow of a hidden or zero-size box.");
  } else {
    const w = r.offenders[0];
    lines.push(
      `Widest offending element: ${w.desc} right edge ${w.right}px (${w.right - r.clientWidth}px past the viewport), width ${w.width}px, left ${w.left}px`,
      `  path: ${w.path}`,
      `  text: "${w.text}"`,
    );
    if (r.offenders.length > 1) {
      lines.push("Other offenders:");
      for (const o of r.offenders.slice(1)) lines.push(`  ${o.desc} right=${o.right}px width=${o.width}px  ${o.path}`);
    }
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Axe                                                                        */
/* -------------------------------------------------------------------------- */

export async function runAxe(page: Page, url: string, width: number) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const fmt = (v: (typeof results.violations)[number]) =>
    `${v.impact} ${v.id}: ${v.help} (${v.nodes.length} node(s)): ` +
    v.nodes
      .slice(0, 5)
      .map((n) => n.target.join(" "))
      .join(" | ");
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const other = results.violations.filter((v) => v.impact !== "serious" && v.impact !== "critical");
  for (const v of other) {
    test.info().annotations.push({ type: "axe-moderate", description: `${url} @${width}px ${fmt(v)}` });
  }
  return { blocking: blocking.map(fmt), other: other.map(fmt) };
}

/* -------------------------------------------------------------------------- */
/* Page-level text and structure                                              */
/* -------------------------------------------------------------------------- */

export async function structure(page: Page) {
  return page.evaluate(() => {
    const h1s = Array.from(document.querySelectorAll("h1"));
    return {
      h1Count: h1s.length,
      h1Rendered: h1s.map((h) => h.checkVisibility({ visibilityProperty: true, opacityProperty: true })),
      h1Text: h1s.map((h) => (h.textContent ?? "").trim()),
      title: document.title.trim(),
      description: document.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ?? null,
      lang: document.documentElement.getAttribute("lang"),
    };
  });
}

/** Forbidden tokens in the rendered text, title and meta description, with context. */
export async function forbiddenStrings(page: Page, extra: readonly (string | RegExp)[] = []) {
  const text = await page.evaluate(
    () =>
      [document.body.innerText, document.title, document.querySelector('meta[name="description"]')?.getAttribute("content") ?? ""].join(
        "\n",
      ),
  );
  const hits: string[] = [];
  const patterns: RegExp[] = [
    ...FORBIDDEN_TEXT.map((s) => new RegExp(`(?<![\\w])${s.replace(/[[\]]/g, "\\$&")}(?![\\w])`, "g")),
    ...extra.map((e) => (typeof e === "string" ? new RegExp(`(?<![\\w])${e}(?![\\w])`, "g") : e)),
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const i = m.index ?? 0;
      hits.push(`${JSON.stringify(m[0])} in "…${text.slice(Math.max(0, i - 40), i + 40).replace(/\s+/g, " ")}…"`);
    }
  }
  return hits;
}

/* -------------------------------------------------------------------------- */
/* Links                                                                      */
/* -------------------------------------------------------------------------- */

export async function internalHrefs(page: Page, origin: string): Promise<string[]> {
  const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => (a as HTMLAnchorElement).href));
  return [...new Set(hrefs.filter((h) => h.startsWith(origin)).map((h) => h.split("#")[0]))].filter(Boolean);
}

const linkCache = new Map<string, number>();

/** Export folder a discovered page lives in (`file` is `<outDir>/<url segments>/index.html`). */
export function outDirOfPage(p: SitePage): string {
  const depth = p.url.split("/").filter(Boolean).length;
  return path.resolve(path.dirname(p.file), ...Array<string>(depth).fill(".."));
}

/**
 * A link to a file resource rather than a page: the last path segment has a
 * non-HTML file extension (`/feed.xml`, `/tr/llms.txt`) and that file exists
 * in the export. Such URLs legitimately have no trailing slash.
 */
export function isExportedFile(outDir: string, pathname: string): boolean {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  if (!/\.[a-z0-9]+$/i.test(rel) || /\.html?$/i.test(rel)) return false;
  const abs = path.join(outDir, rel);
  return abs.startsWith(outDir + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile();
}

/**
 * Status of each internal URL without following redirects (a 301 to add a
 * slash is a failure). Page links must end with "/"; links to file resources
 * that exist in `outDir` (see `isExportedFile`) are exempt from that rule only.
 */
export async function checkLinks(page: Page, origin: string, outDir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const href of await internalHrefs(page, origin)) {
    const u = new URL(href);
    if (!u.pathname.endsWith("/") && !isExportedFile(outDir, u.pathname)) problems.push(`link does not end with "/": ${u.pathname}${u.search}`);
    let status = linkCache.get(href);
    if (status === undefined) {
      const res = await page.request.get(href, { maxRedirects: 0 });
      status = res.status();
      linkCache.set(href, status);
    }
    if (status !== 200) problems.push(`link returns HTTP ${status}: ${u.pathname}${u.search}`);
  }
  return problems;
}

/* -------------------------------------------------------------------------- */
/* The per-page checks of suite A, reused for fixture builds in suite B        */
/* -------------------------------------------------------------------------- */

export type PageCheckOptions = {
  /** Label prefix in test titles, e.g. "real" or "fixture edge-cases". */
  label: string;
  origin: string;
  pages: SitePage[];
  /** Overflow widths; default all four. */
  widths?: readonly number[];
  /** Extra forbidden tokens (strings are matched as whole words). */
  extraForbidden?: readonly (string | RegExp)[];
};

export function definePageChecks({ label, origin, pages, widths = WIDTHS, extraForbidden = [] }: PageCheckOptions) {
  for (const p of pages) {
    const name = `${label} ${p.url}`;
    test.describe(name, () => {
      test("loads with 200 and no console, page, request or hydration errors", async ({ page }) => {
        const problems = guardPage(page, origin);
        const res = await openPage(page, origin + p.url);
        expect(res?.status(), `HTTP status of ${p.url}`).toBe(200);
        expect(problems, `problems while loading ${p.url}`).toEqual([]);
      });

      test("has one h1, a title, a meta description, the right <html lang> and no broken values", async ({ page }) => {
        await openPage(page, origin + p.url);
        const s = await structure(page);
        expect.soft(s.h1Count, `number of <h1> on ${p.url} (texts: ${JSON.stringify(s.h1Text)})`).toBe(1);
        expect.soft(s.h1Rendered.every(Boolean), `<h1> on ${p.url} is rendered (visible or sr-only, not display:none)`).toBe(true);
        expect.soft(s.h1Text.every((t) => t.length > 0), `<h1> on ${p.url} has text`).toBe(true);
        expect.soft(s.title, `<title> of ${p.url}`).not.toBe("");
        expect.soft(s.description ?? "", `meta description of ${p.url}`).not.toBe("");
        expect.soft(s.lang, `<html lang> of ${p.url}`).toBe(p.lang);
        expect.soft(await forbiddenStrings(page, extraForbidden), `forbidden strings rendered on ${p.url}`).toEqual([]);
      });

      for (const width of widths) {
        test(`no horizontal overflow at ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 });
          await openPage(page, origin + p.url);
          const r = await measureOverflow(page);
          expect(r.innerWidth, `viewport emulation for ${width}px`).toBe(width);
          const overflowing = r.scrollWidth > r.clientWidth || r.offenders.length > 0;
          expect(overflowing, formatOverflow(p.url, width, r)).toBe(false);
        });
      }

      for (const width of [1440, 375]) {
        test(`axe WCAG 2.1 A/AA: no serious or critical violations at ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 });
          await openPage(page, origin + p.url);
          const { blocking } = await runAxe(page, p.url, width);
          expect(blocking, `serious/critical axe violations on ${p.url} at ${width}px`).toEqual([]);
        });
      }

      test("every internal link resolves with 200 and ends with a slash (or is a file in the export)", async ({ page }) => {
        await openPage(page, origin + p.url);
        expect(await checkLinks(page, origin, outDirOfPage(p)), `internal links on ${p.url}`).toEqual([]);
      });
    });
  }
}

/* -------------------------------------------------------------------------- */
/* 404 documents: out/404.html (English) and out/tr/404.html (Turkish)          */
/* -------------------------------------------------------------------------- */

export type NotFoundTexts = Record<"en" | "tr", { title: string; body: string }>;

/**
 * The static host answers unknown URLs with out/404.html, and unknown URLs
 * under /tr/ with out/tr/404.html (nginx `location /tr/`; mirrored by
 * tests/support/static-server.mjs). Both are 404s, in their own language,
 * noindex, and render without errors.
 */
export function defineNotFoundChecks({ label, origin, outDir, texts }: { label: string; origin: string; outDir: string; texts: NotFoundTexts }) {
  test.describe(`${label} 404 pages`, () => {
    test("the export has out/404.html and out/tr/404.html, and no /tr/404/ page", () => {
      expect(fs.existsSync(path.join(outDir, "404.html")), "out/404.html").toBe(true);
      expect(fs.existsSync(path.join(outDir, "tr", "404.html")), "out/tr/404.html").toBe(true);
      expect(fs.existsSync(path.join(outDir, "tr", "404")), "out/tr/404/ (must be removed by postbuild)").toBe(false);
    });

    const cases = [
      { lang: "en" as const, url: "/no-such-page-xyz/" },
      { lang: "en" as const, url: "/blog/no-such-post-xyz/" },
      { lang: "tr" as const, url: "/tr/no-such-page-xyz/" },
      { lang: "tr" as const, url: "/tr/blog/no-such-post-xyz/" },
      { lang: "tr" as const, url: "/tr/404/" },
    ];
    for (const c of cases) {
      test(`${c.url} answers 404 with the ${c.lang === "en" ? "English" : "Turkish"} not-found page (noindex, lang="${c.lang}")`, async ({ page }) => {
        const problems = guardPage(page, origin);
        const res = await openPage(page, origin + c.url);
        expect(res?.status(), `HTTP status of ${c.url}`).toBe(404);
        const s = await structure(page);
        expect(s.lang, `<html lang> of the 404 for ${c.url}`).toBe(c.lang);
        expect(s.h1Text, `h1 of the 404 for ${c.url}`).toEqual([texts[c.lang].title]);
        expect(await page.locator("main").innerText(), "body text").toContain(texts[c.lang].body);
        const robots = await page.locator('meta[name="robots"]').evaluateAll((ms) => ms.map((m) => m.getAttribute("content") ?? ""));
        expect(robots.length, `robots meta tags on the 404 for ${c.url}: ${JSON.stringify(robots)}`).toBe(1);
        expect(robots[0], "robots").toMatch(/\bnoindex\b/);
        expect(await page.locator('link[rel="canonical"], link[rel="alternate"][hreflang]').count(), "no canonical/hreflang").toBe(0);
        // The page's own document is the expected 404 (the browser also logs it
        // once to the console); nothing else may fail.
        const docLog = "console.error: Failed to load resource: the server responded with a status of 404 (Not Found)";
        const rest = problems.filter((p) => p !== `HTTP 404: ${origin}${c.url}`);
        const docLogIndex = rest.indexOf(docLog);
        if (docLogIndex >= 0 && !rest.some((p) => p.startsWith("HTTP ") || p.startsWith("request failed"))) rest.splice(docLogIndex, 1);
        expect(rest, `problems while loading ${c.url}`).toEqual([]);
      });
    }

    test("the error documents themselves are not reachable as pages", async ({ request }) => {
      for (const u of ["/404.html", "/tr/404.html"]) {
        expect((await request.get(origin + u, { maxRedirects: 0 })).status(), u).toBe(404);
      }
    });
  });
}
