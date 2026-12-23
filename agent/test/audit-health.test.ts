/** The live health check (HttpSiteHealth) against a scripted site served through a fake fetch. */
import { describe, expect, it } from "vitest";
import { DEFAULT_HEALTH_PATHS, HttpSiteHealth } from "../src/audit/health.js";
import { renderToyPage, TOY_SITE, type ToyPage } from "./audit-kit.js";

const ORIGIN = "https://openai.com.tr";

function site(over: { pages?: Record<string, Partial<ToyPage> | null>; files?: Record<string, string | null>; status?: Record<string, number> } = {}) {
  const pages: Record<string, ToyPage> = {};
  for (const p of DEFAULT_HEALTH_PATHS) pages[p] = { title: `Title ${p}`, h1: `H ${p}`, body: "words ".repeat(100), jsonld: true };
  for (const [p, v] of Object.entries(over.pages ?? {})) {
    if (v === null) delete pages[p];
    else pages[p] = { ...(pages[p] ?? { title: "t", h1: "h", body: "b", jsonld: true }), ...v };
  }
  const sitemap = `<?xml version="1.0"?><urlset>${Object.keys(pages).map((p) => `<url><loc>${ORIGIN}${p}</loc></url>`).join("")}</urlset>`;
  const files: Record<string, string | null> = {
    "/robots.txt": "User-agent: *\nAllow: /\nSitemap: https://openai.com.tr/sitemap.xml\n",
    "/sitemap.xml": sitemap,
    "/feed.xml": '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>a</title></item></channel></rss>',
    "/tr/feed.xml": '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title></channel></rss>',
    "/version.txt": "0123456789abcdef0123456789abcdef01234567\n",
    ...over.files,
  };
  const fetchFn = (async (input: URL | string) => {
    const u = new URL(String(input));
    const status = over.status?.[u.pathname];
    if (u.pathname in files) {
      const body = files[u.pathname];
      return new Response(body ?? "not found", { status: status ?? (body === null ? 404 : 200) });
    }
    const page = pages[u.pathname];
    if (!page) return new Response("not found", { status: 404 });
    return new Response(renderToyPage(ORIGIN, u.pathname, page), { status: status ?? 200 });
  }) as typeof fetch;
  return new HttpSiteHealth({ origin: ORIGIN, paths: DEFAULT_HEALTH_PATHS, timeoutMs: 1000, attempts: 2, retryDelayMs: 1, sitemapSample: 5 }, { fetchFn, sleep: async () => {} });
}

describe("HttpSiteHealth", () => {
  it("a healthy site passes and reports its sitemap", async () => {
    const r = await site().check();
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.sitemapUrls).toContain(`${ORIGIN}/openai/`);
    expect(r.checked).toBeGreaterThan(DEFAULT_HEALTH_PATHS.length);
  });

  it("reads the version marker; anything else is no marker", async () => {
    expect(await site().liveVersion()).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(await site({ files: { "/version.txt": "unknown\n" } }).liveVersion()).toBeNull();
    expect(await site({ files: { "/version.txt": "<html>evil</html>" } }).liveVersion()).toBeNull();
    expect(await site({ files: { "/version.txt": null } }).liveVersion()).toBeNull();
  });

  it.each<[string, Parameters<typeof site>[0], RegExp]>([
    ["a page answers 500", { status: { "/tr/openai/": 500 } }, /\/tr\/openai\/: status 500/],
    ["a page is missing", { pages: { "/pricing/": null } }, /\/pricing\/: status 404/],
    ["the not-affiliated statement is gone", { pages: { "/openai/": { footer: false } } }, /\/openai\/: not-affiliated statement missing/],
    ["noindex on the OpenAI hub", { pages: { "/openai/": { robots: "noindex" } } }, /\/openai\/: robots meta noindex/],
    ["an empty h1", { pages: { "/": { h1: "" } } }, /\/: empty h1/],
    ["no JSON-LD", { pages: { "/tr/": { jsonld: false } } }, /\/tr\/: JSON-LD 0\/0/],
    ["robots.txt without a sitemap", { files: { "/robots.txt": "User-agent: *\nDisallow: /\n" } }, /robots.txt: no User-agent or Sitemap/],
    ["a malformed sitemap", { files: { "/sitemap.xml": "<urlset><url>" } }, /sitemap.xml: missing or malformed/],
    ["a broken feed", { files: { "/tr/feed.xml": "<rss><channel>" } }, /\/tr\/feed.xml: unclosed/],
  ])("fails when %s", async (_n, over, re) => {
    const r = await site(over).check();
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(re);
  });

  it("fails when a page of the pre-deploy sitemap is no longer listed", async () => {
    const pre = [`${ORIGIN}/`, `${ORIGIN}/blog/old-post/`];
    const r = await site().check({ preSitemap: pre });
    expect(r.failures).toEqual(expect.arrayContaining([`sitemap lost ${ORIGIN}/blog/old-post/`, "/blog/old-post/: status 404"]));
  });

  it("a fetch error is a failure, not a crash", async () => {
    const h = new HttpSiteHealth({ origin: ORIGIN, paths: ["/"], timeoutMs: 10, attempts: 1, retryDelayMs: 0, sitemapSample: 1 }, { fetchFn: (async () => { throw new Error("getaddrinfo ENOTFOUND openai.com.tr"); }) as typeof fetch });
    const r = await h.check();
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/ENOTFOUND/);
    void TOY_SITE;
  });
});
