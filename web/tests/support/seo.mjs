// Shared helpers for the SEO suite (tests/seo) and the container suite
// (tests/container): raw HTTP without redirect following or decompression,
// a dependency-free reader for the SEO-relevant parts of raw HTML, and a
// crawler that behaves like a search engine's first (non-rendering) pass.
//
// The crawler starts from the language homes, follows only <a href> links
// found in the raw HTML (no JavaScript), obeys robots.txt (robots-parser, the
// parser Lighthouse uses) for the given user agent, never follows a page
// marked `nofollow`, and records for every URL: status, redirect target,
// robots meta + X-Robots-Tag, canonical, hreflang set, title, description, h1.
import http from "node:http";
import https from "node:https";
import robotsParser from "robots-parser";

/* --------------------------------------------------------------- HTTP --- */

/**
 * One request, no redirect following, no decompression.
 * `base` is where to connect (http://127.0.0.1:port); `headers.host` may
 * spoof the Host header (needed for the container's per-host behaviour).
 */
export function fetchRaw(base, path, { method = "GET", headers = {} } = {}) {
  // Connect to `base`; send `path` verbatim as the request target (`new URL("//x", base)`
  // would read `//x` as a host, but `//x` is exactly what some checks must send).
  const url = new URL(base);
  const target = path.startsWith("/") ? path : `/${path}`;
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      { host: url.hostname, port: url.port, method, path: target, headers: { connection: "close", ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString("utf8") });
        });
        res.on("error", reject);
      },
    );
    req.setTimeout(15_000, () => req.destroy(new Error(`timeout ${method} ${path}`)));
    req.on("error", reject);
    req.end();
  });
}

/* --------------------------------------------------------- HTML parse --- */

export const decodeEntities = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

/** Attributes of one start tag, names lowercased, values decoded. */
export function attrsOf(tag) {
  const out = {};
  const body = tag.replace(/^<[a-zA-Z][\w-]*/, "").replace(/\/?>$/, "");
  for (const m of body.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

const tagsOf = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => attrsOf(m[0]));
const textOf = (fragment) =>
  decodeEntities(fragment.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();

/** The SEO-relevant facts of one raw HTML document (what a non-rendering crawler reads). */
export function parsePage(html) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => ({ attrs: attrsOf(`<script${m[1]}>`), body: m[2] }));
  const noScript = html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "");
  const head = noScript.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const metas = tagsOf(head, "meta");
  const links = tagsOf(head, "link");
  const meta = (key, val) => metas.filter((m) => m[key]?.toLowerCase() === val).map((m) => m.content ?? "");
  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => decodeEntities(m[1]));
  const main = noScript.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? "";
  return {
    htmlLang: attrsOf(noScript.match(/<html\b[^>]*>/i)?.[0] ?? "<html>").lang ?? null,
    titles,
    title: titles[0] ?? null,
    descriptions: meta("name", "description"),
    robots: meta("name", "robots"),
    canonicals: links.filter((l) => (l.rel ?? "").toLowerCase() === "canonical").map((l) => l.href),
    hreflangs: links
      .filter((l) => (l.rel ?? "").toLowerCase() === "alternate" && l.hreflang !== undefined)
      .map((l) => ({ hreflang: l.hreflang, href: l.href })),
    og: Object.fromEntries(metas.filter((m) => m.property?.startsWith("og:")).map((m) => [m.property, m.content ?? ""])),
    ogAll: metas.filter((m) => m.property?.startsWith("og:") || m.property?.startsWith("article:")).map((m) => [m.property, m.content ?? ""]),
    twitter: Object.fromEntries(metas.filter((m) => m.name?.startsWith("twitter:")).map((m) => [m.name, m.content ?? ""])),
    h1s: [...noScript.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1])),
    mainText: textOf(main),
    anchors: tagsOf(noScript, "a").map((a) => a.href).filter((h) => h !== undefined),
    jsonLd: scripts.filter((s) => (s.attrs.type ?? "").toLowerCase() === "application/ld+json").map((s) => s.body),
    scriptCount: scripts.length,
  };
}

export const isNoindex = (values) => values.some((v) => /\b(noindex|none)\b/i.test(v ?? ""));
export const isNofollow = (values) => values.some((v) => /\b(nofollow|none)\b/i.test(v ?? ""));

/* ------------------------------------------------------------ sitemap --- */

const xmlDecode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** `<url>` entries of a sitemap: loc, lastmod, xhtml:link alternates. */
export function parseSitemap(xml) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
    loc: xmlDecode(m[1].match(/<loc>([\s\S]*?)<\/loc>/)?.[1].trim() ?? ""),
    lastmod: m[1].match(/<lastmod>([\s\S]*?)<\/lastmod>/)?.[1].trim() ?? null,
    alternates: [...m[1].matchAll(/<xhtml:link\b([^>]*)\/?>/g)].map((a) => {
      const at = attrsOf(`<x${a[1]}>`);
      return { hreflang: at.hreflang, href: at.href };
    }),
  }));
}

/* ------------------------------------------------------------- robots --- */

export const ROBOTS_AGENTS = ["Googlebot", "Bingbot", "GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "SomeGenericBot/1.0"];

export function robotsFor(origin, text) {
  return robotsParser(`${origin}/robots.txt`, text);
}

/* -------------------------------------------------------------- crawl --- */

/**
 * Crawls `base` like a non-rendering search crawler.
 *
 * - `origin`: the canonical origin the pages refer to (https://openai.com.tr);
 *   absolute links on it are internal and fetched through `base`.
 * - `host`: Host header to send (the container serves the canonical host only
 *   when asked for it); omit for the static test server.
 * - `agent`: user agent for robots.txt (default Googlebot).
 *
 * Returns { pages: Map(path -> record), robots, edges: [from, to] list, errors: [] }.
 * A record: { path, status, location?, contentType, xRobots, page? (parsePage), from: Set }.
 */
export async function crawl({ base, origin, host = "", starts = ["/", "/tr/"], agent = "Googlebot", limit = 5000 }) {
  const headers = host ? { host } : {};
  const robotsRes = await fetchRaw(base, "/robots.txt", { headers });
  const robots = robotsRes.status === 200 ? robotsFor(origin, robotsRes.text) : null;
  const pages = new Map();
  const edges = [];
  const errors = [];
  const queue = [];
  const enqueue = (p, from) => {
    if (!pages.has(p)) {
      pages.set(p, { path: p, from: new Set(from ? [from] : []) });
      queue.push(p);
    } else if (from) pages.get(p).from.add(from);
  };
  for (const s of starts) enqueue(s, null);
  while (queue.length) {
    if (pages.size > limit) {
      errors.push(`crawl stopped after ${limit} URLs (crawler trap?)`);
      break;
    }
    const p = queue.shift();
    const rec = pages.get(p);
    if (robots && !robots.isAllowed(origin + p, agent)) {
      rec.blocked = true;
      continue;
    }
    const res = await fetchRaw(base, p, { headers });
    rec.status = res.status;
    rec.contentType = String(res.headers["content-type"] ?? "");
    rec.xRobots = String(res.headers["x-robots-tag"] ?? "");
    if (res.status >= 300 && res.status < 400) {
      rec.location = String(res.headers.location ?? "");
      const next = internalPath(rec.location, p, origin);
      if (next) enqueue(next, p);
      continue;
    }
    if (res.status !== 200 || !rec.contentType.startsWith("text/html")) continue;
    rec.page = parsePage(res.text);
    if (isNofollow([...rec.page.robots, rec.xRobots])) continue;
    for (const href of rec.page.anchors) {
      const t = internalPath(href, p, origin);
      if (!t) continue;
      edges.push([p, t]);
      enqueue(t, p);
    }
  }
  return { pages, robots, edges, errors };
}

/** Root-relative path (+query) of an internal href, or null for external/fragment/non-http links. */
export function internalPath(href, fromPath, origin) {
  if (!href || href.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(href)) return null;
  let u;
  try {
    u = new URL(href, origin + fromPath);
  } catch {
    return null;
  }
  if (u.origin !== new URL(origin).origin) return null;
  return u.pathname + u.search;
}

/** Is a crawled record an indexable page, as a search engine would decide? */
export function indexableRecord(rec, origin) {
  if (rec.status !== 200 || !rec.page) return false;
  if (isNoindex([...rec.page.robots, rec.xRobots])) return false;
  const canonical = rec.page.canonicals[0];
  return !canonical || canonical === origin + rec.path;
}
