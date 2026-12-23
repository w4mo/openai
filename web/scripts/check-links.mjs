// Internal link graph of the exported site (no dependencies); run by check-html.mjs.
//
// Crawls every exported HTML page (404 documents excluded), builds the graph
// of internal <a href> links and fails on:
//   - links that do not resolve to an exported page (also reported per page by check-html);
//   - links inside an article body (`[data-post-body]`) to a noindex page;
//   - an indexable page with fewer than 2 inbound links from other indexable
//     pages (continuation pages `.../page/{n}/`: at least 1, from their own
//     sequence; a 2-page list has only page 1 to link its page 2);
//   - an indexable page more than MAX_DEPTH clicks from its language's home
//     (breadth-first over same-language links);
//   - a company hub (all pages of its sequence: `<main data-hub>`) that does
//     not link every page declaring it in `<main data-belongs-to>` (its models
//     and the articles that list the company).
// Prints a short report: pages, links, depth, top hubs by inbound links.
import fs from "node:fs";
import path from "node:path";

export const MAX_DEPTH = 3;
const MIN_INBOUND = 2;
const EXCLUDED = new Set(["404.html", "tr/404.html", "404/index.html", "_not-found/index.html"]);
const CONTINUATION = /\/page\/\d+\/$/;

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decode(m[1] ?? m[2]) : null;
};
const strip = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");

/** Inner HTML of the first element carrying `marker` (balanced on its tag name), or "". */
export function regionOf(html, marker) {
  const at = html.search(new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\s${marker}(?:=|[\\s>])`));
  if (at < 0) return "";
  const open = html.slice(at).match(/^<([a-zA-Z][\w-]*)\b[^>]*>/);
  const tag = open[1].toLowerCase();
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = at;
  let depth = 0;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].endsWith("/>")) continue;
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(at + open[0].length, m.index);
  }
  return html.slice(at + open[0].length);
}

/** Root-relative page URL an href points to (fragment/query dropped), or null for external links. */
function target(href, fromUrl) {
  if (!href || /^(https?:|mailto:|tel:|\/\/|#)/i.test(href)) return null;
  const p = href.split("#")[0].split("?")[0];
  if (!p) return null;
  const abs = p.startsWith("/") ? p : path.posix.join(fromUrl, p);
  try {
    return encodeURI(decodeURI(abs));
  } catch {
    return abs;
  }
}

const linksIn = (html, fromUrl) =>
  [...html.matchAll(/<a\b[^>]*>/g)].map((m) => target(attr(m[0], "href"), fromUrl)).filter((t) => t !== null);

const langOf = (url) => (url === "/tr/" || url.startsWith("/tr/") ? "tr" : "en");
const homeOf = (lang) => (lang === "tr" ? "/tr/" : "/");

export function checkLinkGraph(outDir, htmlFiles) {
  const errors = [];
  const pages = new Map();
  for (const file of htmlFiles) {
    const rel = path.relative(outDir, file).split(path.sep).join("/");
    if (EXCLUDED.has(rel) || rel.startsWith("_next/")) continue;
    // Only directory-style pages (`x/index.html`) are pages; out/404.html etc. are excluded above.
    if (!rel.endsWith("index.html")) continue;
    const url = "/" + rel.replace(/index\.html$/, "");
    const html = strip(fs.readFileSync(file, "utf8"));
    const robots = [...html.matchAll(/<meta\s[^>]*>/g)].map((m) => m[0]).filter((t) => attr(t, "name") === "robots").map((t) => attr(t, "content") ?? "");
    const main = html.match(/<main\b[^>]*>/)?.[0] ?? "";
    pages.set(url, {
      url,
      lang: langOf(url),
      indexable: !robots.some((r) => /\bnoindex\b/.test(r)),
      links: linksIn(html, url),
      bodyLinks: linksIn(regionOf(html, "data-post-body"), url),
      hub: attr(main, "data-hub"),
      belongsTo: (attr(main, "data-belongs-to") ?? "").split(/\s+/).filter(Boolean),
    });
  }

  // Broken links and body links to noindex pages.
  let linkCount = 0;
  const edges = new Set();
  for (const p of pages.values()) {
    for (const t of p.links) {
      linkCount++;
      if (!pages.has(t)) {
        // Files (feed.xml, llms.txt) are not pages; check-html resolves those.
        if (!/\.[a-z0-9]+$/i.test(t) || /\.html?$/i.test(t)) errors.push(`${p.url}: broken internal link ${t}`);
        continue;
      }
      if (t !== p.url) edges.add(`${p.url}\u0000${t}`);
    }
    for (const t of new Set(p.bodyLinks)) {
      const q = pages.get(t);
      if (q && !q.indexable) errors.push(`${p.url}: article body links to the noindex page ${t}`);
    }
  }

  // Inbound links from other indexable pages (distinct source pages).
  const inbound = new Map([...pages.keys()].map((u) => [u, new Set()]));
  for (const e of edges) {
    const [from, to] = e.split("\u0000");
    if (pages.get(from).indexable) inbound.get(to).add(from);
  }

  // Click depth from each language home, over same-language links.
  const depth = new Map();
  for (const lang of ["en", "tr"]) {
    const home = homeOf(lang);
    if (!pages.has(home)) {
      errors.push(`${home}: language home page is missing`);
      continue;
    }
    depth.set(home, 0);
    let frontier = [home];
    for (let d = 1; frontier.length; d++) {
      const next = [];
      for (const u of frontier) {
        for (const t of pages.get(u).links) {
          const q = pages.get(t);
          if (!q || q.lang !== lang || depth.has(t)) continue;
          depth.set(t, d);
          next.push(t);
        }
      }
      frontier = next;
    }
  }

  for (const p of pages.values()) {
    if (!p.indexable) continue;
    const d = depth.get(p.url);
    if (d === undefined) errors.push(`${p.url}: orphan, not reachable from ${homeOf(p.lang)}`);
    else if (d > MAX_DEPTH) errors.push(`${p.url}: ${d} clicks from ${homeOf(p.lang)} (max ${MAX_DEPTH})`);
    const n = inbound.get(p.url).size;
    const isContinuation = CONTINUATION.test(p.url);
    const min = isContinuation ? 1 : MIN_INBOUND;
    if (p.url !== homeOf(p.lang) && n < min)
      errors.push(`${p.url}: ${n} inbound link(s) from other indexable pages (min ${min})`);
    if (isContinuation) {
      const base = p.url.replace(CONTINUATION, "/");
      const fromSequence = [...inbound.get(p.url)].some((s) => s === base || s.startsWith(base + "page/"));
      if (!fromSequence) errors.push(`${p.url}: not linked from its own list (${base})`);
    }
  }

  // Company hubs link every model and article that belongs to them.
  const hubLinks = new Map();
  for (const p of pages.values()) {
    if (!p.hub) continue;
    const set = hubLinks.get(p.hub) ?? new Set();
    p.links.forEach((t) => set.add(t));
    hubLinks.set(p.hub, set);
  }
  let belongChecks = 0;
  for (const p of pages.values()) {
    for (const hub of p.belongsTo) {
      belongChecks++;
      const set = hubLinks.get(hub);
      if (!set) errors.push(`${p.url}: declares hub ${hub}, which is not an exported company hub`);
      else if (!set.has(p.url)) errors.push(`${p.url}: not linked from its company hub ${hub} (or its continuation pages)`);
    }
  }

  // Report.
  const indexable = [...pages.values()].filter((p) => p.indexable);
  const maxDepth = (lang) => Math.max(0, ...indexable.filter((p) => p.lang === lang).map((p) => depth.get(p.url) ?? Infinity));
  const histogram = (lang) => {
    const h = {};
    for (const p of indexable.filter((x) => x.lang === lang)) {
      const d = depth.get(p.url) ?? "orphan";
      h[d] = (h[d] ?? 0) + 1;
    }
    return Object.entries(h).map(([d, n]) => `${d}:${n}`).join(" ");
  };
  const ranked = (filter) =>
    indexable
      .filter(filter)
      .map((p) => ({ url: p.url, n: inbound.get(p.url).size }))
      .sort((a, b) => b.n - a.n || a.url.localeCompare(b.url));
  const isEntity = (p) => Boolean(p.hub && !CONTINUATION.test(p.url)) || /^\/(tr\/)?models\/[^/]+\/$/.test(p.url);
  const lines = [];
  lines.push(
    `link graph: ${pages.size} pages (${indexable.length} indexable), ${linkCount} internal links, ${edges.size} distinct page-to-page edges`,
  );
  for (const lang of ["en", "tr"]) {
    lines.push(`  ${lang}: max click depth ${maxDepth(lang)} from ${homeOf(lang)} (depth:pages ${histogram(lang)})`);
  }
  lines.push(`  hub checks: ${belongChecks} model/article -> company hub links verified`);
  lines.push(`  top pages by inbound links: ${ranked(() => true).slice(0, 8).map((r) => `${r.url} ${r.n}`).join(", ")}`);
  for (const lang of ["en", "tr"]) {
    const ents = ranked((p) => p.lang === lang && isEntity(p));
    lines.push(`  ${lang} entity pages by inbound links: ${ents.slice(0, 6).map((r, i) => `${i + 1}. ${r.url} ${r.n}`).join(", ")}`);
  }
  const homes = ["/", "/tr/"].filter((u) => inbound.has(u)).map((u) => `${u} ${inbound.get(u).size}`);
  lines.push(`  home pages inbound: ${homes.join(", ")}`);
  return { errors, report: lines.join("\n"), pages, inbound, depth };
}
