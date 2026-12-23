/**
 * Suite C (container): the production image (web/Dockerfile: nginx serving
 * the static export) as search engines and browsers meet it. Started by
 * tests/container/run.mjs (`npm run test:container`), which builds the image,
 * runs it and passes:
 *   CONTAINER_BASE   http://127.0.0.1:<port> of the container (CANONICAL_HOST=openai.com.tr)
 *   CONTAINER_ID     its docker id (for `docker exec` checks)
 *   HARDENED_BASE    a second container of the same image run with
 *                    --read-only --cap-drop ALL --security-opt no-new-privileges
 *                    (tmpfs on /tmp and /etc/nginx/conf.d), or "" if it did not start
 *   HARDENED_ERROR   why it did not start (logs), when HARDENED_BASE is ""
 *
 * Requests go straight to the container with an explicit Host header (the
 * proxy in front of it passes the client's Host through), no redirects are
 * followed and nothing is decompressed implicitly.
 *
 * Google references:
 *   redirects/status codes https://developers.google.com/search/docs/crawling-indexing/http-network-errors
 *   duplicates/canonical   https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls
 *   soft 404               https://developers.google.com/search/docs/crawling-indexing/http-network-errors#soft-404-errors
 */
import { execFileSync } from "node:child_process";
import zlib from "node:zlib";
import { expect, test } from "@playwright/test";
import { crawl, fetchRaw, indexableRecord, isNoindex, parsePage, parseSitemap } from "../support/seo.mjs";

const BASE = process.env.CONTAINER_BASE ?? "";
const ID = process.env.CONTAINER_ID ?? "";
const CANON = "openai.com.tr";
const O = `https://${CANON}`;
const H = { host: CANON };

test.beforeAll(() => {
  if (!BASE) throw new Error("CONTAINER_BASE is not set: run `npm run test:container` (tests/container/run.mjs), which starts the container");
});

const get = (p: string, headers: Record<string, string> = H, method = "GET") => fetchRaw(BASE, p, { method, headers });
const header = (r: { headers: Record<string, unknown> }, k: string) => String(r.headers[k] ?? "");
let sitemapPaths: string[] = [];
test.beforeAll(async () => {
  const sm = await get("/sitemap.xml");
  sitemapPaths = parseSitemap(sm.text).map((e) => new URL(e.loc).pathname);
});

/* ------------------------------------------------------ crawl (A1) --- */

test("crawl of the container (canonical Host, raw <a href>, robots.txt): reachable indexable URLs equal the sitemap; every link answers 200 directly", async () => {
  const r = await crawl({ base: BASE, origin: O, host: CANON });
  expect(r.errors).toEqual([]);
  const recs = [...r.pages.values()] as { path: string; status?: number; location?: string; from: Set<string> }[];
  expect(recs.filter((p) => p.status !== 200).map((p) => `${p.status} ${p.path}${p.location ? ` -> ${p.location}` : ""} (from ${[...p.from][0]})`)).toEqual([]);
  const reached = recs.filter((p) => indexableRecord(p, O)).map((p) => p.path).sort();
  expect(reached).toEqual([...sitemapPaths].sort());
});

/* --------------------------------- one URL per page: variants (A1/A4) --- */

test("non-canonical forms of every sitemap URL never answer 200: missing slash and index.html 301 in one hop to the canonical; uppercase and `//` are 301 or 404", async () => {
  expect(sitemapPaths.length).toBeGreaterThan(0);
  const bad: string[] = [];
  for (const p of sitemapPaths) {
    const variants: { url: string; must301To?: string }[] = [{ url: `${p}index.html`, must301To: p }];
    if (p !== "/") variants.push({ url: p.slice(0, -1), must301To: p });
    if (/[a-z]/.test(p)) variants.push({ url: p.toUpperCase() });
    variants.push({ url: `/${p}` }); // leading //
    if (p.split("/").length > 3) variants.push({ url: p.replace(/\/([^/]+)\/$/, "//$1/") }); // inner //
    for (const v of variants) {
      const r = await get(v.url);
      const loc = header(r, "location");
      if (v.must301To) {
        if (r.status !== 301 || loc !== v.must301To) bad.push(`${v.url}: ${r.status} ${loc} (want 301 -> ${v.must301To})`);
      } else if (r.status === 200) bad.push(`${v.url}: 200 (duplicate of ${p}; want 301 to ${p} or 404)`);
      if (r.status === 301) {
        const t = await get(new URL(loc, O).pathname + new URL(loc, O).search);
        if (t.status !== 200) bad.push(`${v.url}: redirect chain, ${loc} answers ${t.status}`);
      }
    }
  }
  expect(bad).toEqual([]);
});

test("a query string does not create an indexable duplicate: 200 with the clean canonical (or a redirect to it)", async () => {
  const bad: string[] = [];
  for (const p of sitemapPaths) {
    const r = await get(`${p}?utm_source=test&ref=x`);
    if (r.status === 301) {
      if (header(r, "location") !== p) bad.push(`${p}?...: 301 to ${header(r, "location")}`);
      continue;
    }
    if (r.status !== 200) {
      bad.push(`${p}?...: ${r.status}`);
      continue;
    }
    const m = parsePage(r.text);
    if (m.canonicals[0] !== O + p) bad.push(`${p}?...: canonical ${m.canonicals[0]}`);
  }
  expect(bad).toEqual([]);
});

test("HEAD answers the same status (and Location) as GET for pages, variants, files and 404s", async () => {
  const urls = [...sitemapPaths, ...sitemapPaths.filter((p) => p !== "/").map((p) => p.slice(0, -1)), "/sitemap.xml", "/robots.txt", "/feed.xml", "/no-such-page/", "/tr/no-such-page/", "/index.html"];
  const bad: string[] = [];
  for (const u of urls) {
    const g = await get(u);
    const h = await get(u, H, "HEAD");
    if (g.status !== h.status || header(g, "location") !== header(h, "location")) bad.push(`${u}: GET ${g.status} ${header(g, "location")} / HEAD ${h.status} ${header(h, "location")}`);
    if (h.body.length) bad.push(`${u}: HEAD returned a body`);
  }
  expect(bad).toEqual([]);
});

/* ---------------------------------------------------- soft 404 (A4) --- */

const firstOf = (re: RegExp) => sitemapPaths.find((p) => re.test(p));
const NOT_FOUND: { url: string; lang: "en" | "tr" }[] = [
  { url: "/no-such-page/", lang: "en" },
  { url: "/tr/no-such-page/", lang: "tr" },
  { url: "/page/999/", lang: "en" },
  { url: "/tr/page/999/", lang: "tr" },
  { url: "/page/1/", lang: "en" },
  { url: "/blog/page/999/", lang: "en" },
  { url: "/tr/blog/page/999/", lang: "tr" },
  { url: "/blog/no-such-post/", lang: "en" },
  { url: "/tr/blog/no-such-post/", lang: "tr" },
  { url: "/models/no-such-model/", lang: "en" },
  { url: "/tr/models/no-such-model/", lang: "tr" },
  { url: "/compare/no-vs-such/", lang: "en" },
  { url: "/tr/compare/no-vs-such/", lang: "tr" },
  { url: "/topics/no-such-topic/", lang: "en" },
  { url: "/tr/topics/no-such-topic/", lang: "tr" },
  { url: "/no-such-company/page/2/", lang: "en" },
  { url: "/tr/no-such-company/", lang: "tr" },
  { url: "/openai/page/999/", lang: "en" },
  { url: "/tr/openai/page/999/", lang: "tr" },
  { url: "/en/", lang: "en" },
  { url: "/tr-tr/", lang: "en" },
  { url: "/tr/tr/", lang: "tr" },
  { url: "/tr/en/", lang: "tr" },
  { url: "/404/", lang: "en" },
  { url: "/404.html", lang: "en" },
  { url: "/_not-found/", lang: "en" },
  { url: "/tr/404/", lang: "tr" },
  { url: "/tr/404.html", lang: "tr" },
  { url: "/_next/", lang: "en" },
  { url: "/og/", lang: "en" },
  { url: "/no-such-file.xml", lang: "en" },
];

test("unknown URLs in both trees answer 404 (never a soft 404) with the localized 404 page, noindex, and no long caching", async () => {
  const bad: string[] = [];
  for (const { url, lang } of NOT_FOUND) {
    const r = await get(url);
    if (r.status !== 404) {
      bad.push(`${url}: ${r.status}${header(r, "location") ? ` -> ${header(r, "location")}` : ""} (want 404)`);
      continue;
    }
    if (url.endsWith(".xml")) continue;
    const m = parsePage(r.text);
    if (m.htmlLang !== lang) bad.push(`${url}: 404 body is <html lang="${m.htmlLang}">, want ${lang}`);
    if (!isNoindex(m.robots)) bad.push(`${url}: 404 body without robots noindex`);
    if (m.canonicals.length) bad.push(`${url}: 404 body carries a canonical ${m.canonicals[0]}`);
    if (/immutable|max-age=[1-9]/.test(header(r, "cache-control"))) bad.push(`${url}: 404 cached: ${header(r, "cache-control")}`);
    if (!header(r, "content-type").startsWith("text/html")) bad.push(`${url}: 404 content-type ${header(r, "content-type")}`);
  }
  expect(bad).toEqual([]);
});

test("an unknown slug under every section of the site answers 404 in both languages", async () => {
  const sections = [...new Set(sitemapPaths.map((p) => p.replace(/^\/tr/, "").split("/")[1]).filter(Boolean))];
  const bad: string[] = [];
  for (const s of sections) {
    for (const prefix of ["", "/tr"]) {
      const u = `${prefix}/${s}/no-such-thing-404/`;
      const r = await get(u);
      if (r.status !== 404) bad.push(`${u}: ${r.status}`);
    }
  }
  expect(sections.length).toBeGreaterThan(4);
  expect(bad).toEqual([]);
});

/* ------------------------------------------------- hosts (A4) --- */

test("X-Robots-Tag: noindex on every response for non-canonical hosts (IP, preview domain, random) and never on the canonical host", async () => {
  const deep = firstOf(/^\/blog\/[^/]+\/$/) ?? "/about/";
  const paths = ["/", deep, deep.slice(0, -1), "/no-such-page/", "/sitemap.xml", "/og/en/default.png"];
  const bad: string[] = [];
  for (const host of [CANON, "203.0.113.10", "preview-abc123.sslip.io", "random.example", `${CANON}.evil.example`]) {
    for (const p of paths) {
      const r = await get(p, { host });
      const tag = header(r, "x-robots-tag");
      if (host === CANON && tag) bad.push(`${host}${p} (${r.status}): X-Robots-Tag "${tag}" on the canonical host`);
      if (host !== CANON && !/noindex/.test(tag)) bad.push(`${host}${p} (${r.status}): no X-Robots-Tag noindex`);
    }
  }
  expect(bad).toEqual([]);
});

test("www. redirects to the apex with a single 301 hop to the final URL (no chain), keeping path and query", async () => {
  const deep = firstOf(/^\/blog\/[^/]+\/$/) ?? "/about/";
  const bad: string[] = [];
  for (const [path, final] of [
    ["/", "/"],
    [deep, deep],
    [`${deep}?a=1`, `${deep}?a=1`],
    [deep.slice(0, -1), deep],
    [`${deep}index.html`, deep],
  ]) {
    const r = await get(path, { host: `www.${CANON}` });
    const loc = header(r, "location");
    if (r.status !== 301) bad.push(`www${path}: ${r.status}`);
    else if (loc !== `${O}${final}`) bad.push(`www${path}: 301 -> ${loc}; want one hop to ${O}${final} (otherwise a redirect chain)`);
  }
  expect(bad).toEqual([]);
});

/* ------------------------------------------------- headers (E) --- */

const SECURITY = ["content-security-policy", "x-content-type-options", "referrer-policy", "permissions-policy", "x-frame-options", "cross-origin-opener-policy", "strict-transport-security"];

test("security headers on 200, 301 and 404 responses (canonical host); CSP has no unsafe-* and allows scripts only by hash", async () => {
  const deep = firstOf(/^\/blog\/[^/]+\/$/) ?? "/about/";
  const bad: string[] = [];
  for (const [p, status] of [["/", 200], [deep, 200], [deep.slice(0, -1), 301], ["/no-such-page/", 404], ["/tr/no-such-page/", 404], ["/sitemap.xml", 200]] as const) {
    const r = await get(p);
    if (r.status !== status) bad.push(`${p}: ${r.status}, want ${status}`);
    for (const h of SECURITY) if (!header(r, h)) bad.push(`${p} (${r.status}): no ${h}`);
    const csp = header(r, "content-security-policy");
    if (/unsafe-/.test(csp)) bad.push(`${p}: CSP contains unsafe-*: ${csp}`);
    if (header(r, "x-content-type-options") !== "nosniff") bad.push(`${p}: X-Content-Type-Options ${header(r, "x-content-type-options")}`);
    if (/\d/.test(header(r, "server"))) bad.push(`${p}: Server header leaks a version: ${header(r, "server")}`);
  }
  const home = await get("/");
  const scriptSrc = header(home, "content-security-policy").split(";").map((s) => s.trim()).find((s) => s.startsWith("script-src")) ?? "";
  expect(scriptSrc, "script-src: self plus per-page hashes").toMatch(/^script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')+$/);
  // Every inline executable script of the page is covered by a hash in its CSP.
  const crypto = await import("node:crypto");
  const inline = [...home.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\ssrc=/.test(m[1]) && !/type="application\/ld\+json"/.test(m[1]));
  for (const m of inline) {
    const h = `'sha256-${crypto.createHash("sha256").update(m[2], "utf8").digest("base64")}'`;
    if (!scriptSrc.includes(h)) bad.push(`/: inline script not covered by the CSP: ${m[2].slice(0, 60)}`);
  }
  expect(bad).toEqual([]);
});

test("cache headers per file class: HTML and RSC revalidate, hashed assets immutable, share images/feeds/sitemaps cacheable, 404 not cached", async () => {
  const home = await get("/");
  const js = home.text.match(/\/_next\/static\/[^"']+\.js/)![0];
  const css = home.text.match(/\/_next\/static\/[^"']+\.css/)?.[0];
  const font = home.text.match(/\/_next\/static\/media\/[^"']+\.woff2/)?.[0];
  const cases: [string, RegExp, RegExp][] = [
    ["/", /^public, max-age=0, must-revalidate$/, /^text\/html; charset=utf-8$/],
    [js, /max-age=31536000.*immutable/, /javascript/],
    ...(css ? [[css, /max-age=31536000.*immutable/, /^text\/css/] as [string, RegExp, RegExp]] : []),
    ...(font ? [[font, /max-age=31536000.*immutable/, /font\/woff2/] as [string, RegExp, RegExp]] : []),
    ["/og/en/default.png", /^public, max-age=86400/, /^image\/png$/],
    ["/og/tr/default.png", /^public, max-age=86400/, /^image\/png$/],
    ["/sitemap.xml", /^public, max-age=3600/, /^application\/xml; charset=utf-8$/],
    ["/feed.xml", /^public, max-age=3600/, /^application\/rss\+xml; charset=utf-8$/],
    ["/tr/feed.xml", /^public, max-age=3600/, /^application\/rss\+xml; charset=utf-8$/],
    ["/robots.txt", /^public, max-age=3600/, /^text\/plain; charset=utf-8$/],
    ["/llms.txt", /^public, max-age=3600/, /^text\/plain; charset=utf-8$/],
    ["/tr/llms.txt", /^public, max-age=3600/, /^text\/plain; charset=utf-8$/],
    ["/index.txt", /^public, max-age=0, must-revalidate$/, /^text\/plain; charset=utf-8$/],
    ["/tr/index.txt", /^public, max-age=0, must-revalidate$/, /^text\/plain; charset=utf-8$/],
    ["/favicon.ico", /^public, max-age=86400$/, /^image\/(x-icon|vnd\.microsoft\.icon)$/],
    ["/healthz", /^no-store$/, /^text\/plain/],
  ];
  const bad: string[] = [];
  for (const [p, cc, ct] of cases) {
    const r = await get(p);
    if (r.status !== 200) bad.push(`${p}: ${r.status}`);
    if (!cc.test(header(r, "cache-control"))) bad.push(`${p}: Cache-Control "${header(r, "cache-control")}" !~ ${cc}`);
    if (!ct.test(header(r, "content-type"))) bad.push(`${p}: Content-Type "${header(r, "content-type")}" !~ ${ct}`);
    if (p !== "/healthz" && !header(r, "etag") && !header(r, "last-modified")) bad.push(`${p}: no validator (ETag/Last-Modified)`);
  }
  const missing = await get("/_next/static/chunks/does-not-exist.js");
  if (missing.status !== 404 || /immutable/.test(header(missing, "cache-control"))) bad.push(`missing asset: ${missing.status} ${header(missing, "cache-control")}`);
  // A revalidation with the validator answers 304.
  const etag = header(home, "etag");
  if (etag) {
    const again = await get("/", { ...H, "if-none-match": etag });
    if (again.status !== 304) bad.push(`/ with If-None-Match: ${again.status}, want 304`);
  }
  expect(bad).toEqual([]);
});

test("gzip is served for html, css, js, xml and txt (and decodes to the identity body), with Vary: Accept-Encoding", async () => {
  const home = await get("/");
  const js = home.text.match(/\/_next\/static\/[^"']+\.js/)![0];
  const css = home.text.match(/\/_next\/static\/[^"']+\.css/)?.[0];
  const deep = firstOf(/^\/blog\/[^/]+\/$/) ?? "/about/";
  const bad: string[] = [];
  for (const p of ["/", "/tr/", deep, js, ...(css ? [css] : []), "/sitemap.xml", "/feed.xml", "/tr/feed.xml", "/llms.txt", "/index.txt", "/no-such-page/"]) {
    const plain = await get(p);
    const z = await get(p, { ...H, "accept-encoding": "gzip" });
    if (header(z, "content-encoding") !== "gzip") {
      bad.push(`${p}: Content-Encoding "${header(z, "content-encoding")}" (${plain.body.length} bytes)`);
      continue;
    }
    if (!/accept-encoding/i.test(header(z, "vary"))) bad.push(`${p}: no Vary: Accept-Encoding`);
    if (!zlib.gunzipSync(z.body).equals(plain.body)) bad.push(`${p}: gzip body differs from the identity body`);
  }
  expect(bad).toEqual([]);
});

test("/healthz answers 200 `ok`, uncached, on any host", async () => {
  for (const host of [CANON, "127.0.0.1", "anything.example"]) {
    const r = await get("/healthz", { host });
    expect(r.status, host).toBe(200);
    expect(r.text.trim()).toBe("ok");
  }
});

/* ------------------------------------------------- process (E) --- */

const dexec = (...args: string[]) => execFileSync("docker", ["exec", ID, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("nginx runs as a non-root user and cannot modify the served files", () => {
  expect(ID, "CONTAINER_ID").toBeTruthy();
  expect(dexec("id", "-u")).not.toBe("0");
  const procs = dexec("ps", "-o", "user,comm");
  expect(procs.split("\n").filter((l) => /nginx/.test(l) && /^root\b/.test(l)), "nginx processes owned by root").toEqual([]);
  let wrote = true;
  try {
    dexec("sh", "-c", "touch /usr/share/nginx/html/index.html 2>/dev/null || exit 1; touch /usr/share/nginx/html/new-file 2>/dev/null || exit 1");
  } catch {
    wrote = false;
  }
  expect(wrote, "the nginx user can write to the web root").toBe(false);
});

test("the image runs with a read-only root filesystem, no capabilities and no-new-privileges (tmpfs on /tmp and on /etc/nginx/conf.d owned by uid 101)", async () => {
  const hb = process.env.HARDENED_BASE ?? "";
  expect(hb, `hardened container did not start: ${process.env.HARDENED_ERROR ?? ""}`).toBeTruthy();
  const r = await fetchRaw(hb, "/", { headers: H });
  expect(r.status).toBe(200);
  expect((await fetchRaw(hb, "/healthz")).status).toBe(200);
  expect((await fetchRaw(hb, "/tr/no-such-page/", { headers: H })).status).toBe(404);
});
