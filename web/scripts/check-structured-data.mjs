// JSON-LD checks over a whole static export (no dependencies). Called by
// scripts/check-html.mjs; also runnable on its own:
//
//   node scripts/check-structured-data.mjs [outDir]
//
// Builders: src/lib/structured-data/schema.ts (rules there). Every rule here is
// an error:
//   - noindex pages (robots noindex, 404 documents) carry no JSON-LD; every
//     other page carries exactly one <script type="application/ld+json">;
//   - the block is valid JSON, contains no raw < > or U+2028/2029 (escaped by
//     serializeJsonLd), and is one graph: exactly {"@context":
//     "https://schema.org", "@graph": [...]};
//   - every top-level node has a string @type and a unique @id; required
//     properties per type are present (below);
//   - every reference ({"@id": x} alone) resolves to a node in the same graph
//     or in another exported page's graph; a node defined on several pages
//     has the same @type and name everywhere;
//   - URLs (url, item, contentUrl, sameAs, @id, publishingPrinciples) are
//     absolute http(s); those on the site origin exist in the export;
//   - exactly one WebPage-type node, whose url is the page's canonical URL,
//     whose @id is that URL + "#webpage", whose name equals the visible h1
//     and whose inLanguage equals <html lang>;
//   - Article: headline equals the visible h1, url is the canonical,
//     datePublished/dateModified valid and dateModified >= datePublished,
//     every image file exists in the export, translation links
//     (workTranslation/translationOfWork) are reciprocal across pages;
//   - BreadcrumbList items equal the visible breadcrumb trail (names, and
//     links as absolute URLs; the unlinked current page has no item), and a
//     page shows a breadcrumb trail exactly when its graph has one;
//   - ItemList: numberOfItems matches, positions run 1..n, and every item URL
//     is a visible link on the page;
//   - post lists (home, /blog/ archive, topic and company pages, and every
//     continuation page `.../page/{n}/`): the entries a page shows are marked
//     `data-list-item`; such a page has exactly one ItemList whose URLs are
//     exactly those entries, in order (so a paginated page lists only its own
//     slice); a page with a pagination nav (`data-pagination`) must show such
//     a list;
//   - the archive (/blog/, /tr/blog/ and their pages) and every continuation
//     page are CollectionPages whose mainEntity is that ItemList (an empty
//     archive has neither entries nor ItemList).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CONTEXT = "https://schema.org";
const WEB_PAGE_TYPES = new Set(["WebPage", "CollectionPage", "ItemPage", "AboutPage"]);
const URL_KEYS = new Set(["url", "item", "contentUrl", "sameAs", "@id", "publishingPrinciples"]);
/** aria-label of the visible breadcrumb <nav> per language (src/lib/i18n/dictionaries.ts `breadcrumb.label`). */
const BREADCRUMB_LABELS = ["Breadcrumb", "Sayfa konumu"];
const ALWAYS_NOINDEX = ["404.html", path.join("tr", "404.html"), path.join("404", "index.html"), path.join("_not-found", "index.html")];

const REQUIRED = {
  Organization: ["name", "url"],
  WebSite: ["name", "url", "inLanguage", "publisher"],
  WebPage: ["url", "name", "inLanguage", "isPartOf", "publisher"],
  Article: ["headline", "description", "image", "datePublished", "dateModified", "author", "publisher", "mainEntityOfPage", "inLanguage", "url"],
  BreadcrumbList: ["itemListElement"],
  ItemList: ["itemListElement", "numberOfItems"],
  CreativeWork: ["name", "url"],
};
const requiredFor = (type) => REQUIRED[WEB_PAGE_TYPES.has(type) ? "WebPage" : type] ?? null;

const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const text = (html) => decode(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decode(m[1] ?? m[2]) : null;
};
const isRef = (v) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v["@id"] === "string";
const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const urlOf = (rel) => "/" + rel.split(path.sep).join("/").replace(/index\.html$/, "").replace(/\.html$/, "/");

/** Visits every object in a JSON value, with the key it sits under. */
function walkJson(value, visit, key = null) {
  if (Array.isArray(value)) for (const v of value) walkJson(v, visit, key);
  else if (value && typeof value === "object") {
    visit(value, key);
    for (const [k, v] of Object.entries(value)) walkJson(v, visit, k);
  }
}

/** Every string under a URL-valued key (including arrays of strings). */
function urlValues(graph) {
  const out = [];
  walkJson(graph, (obj) => {
    for (const [k, v] of Object.entries(obj)) {
      if (!URL_KEYS.has(k)) continue;
      for (const s of list(v)) if (typeof s === "string") out.push([k, s]);
    }
  });
  return out;
}

/** The visible breadcrumb trail: [{ name, href|null }] or null when the page shows none. */
function visibleCrumbs(html) {
  for (const m of html.matchAll(/<nav\b[^>]*>[\s\S]*?<\/nav>/g)) {
    const open = m[0].match(/^<nav\b[^>]*>/)[0];
    if (!BREADCRUMB_LABELS.includes(attr(open, "aria-label") ?? "")) continue;
    return [...m[0].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((li) => {
      const inner = li[1].replace(/<span\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, "");
      const a = inner.match(/<a\b[^>]*>/);
      return { name: text(inner), href: a ? attr(a[0], "href") : null };
    });
  }
  return null;
}

function h1Text(html) {
  const m = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/);
  return m ? text(m[1]) : null;
}

function resolvesInOut(outDir, urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
  return [rel, rel + ".html", path.join(rel, "index.html")].some((c) => {
    const abs = path.join(outDir, c);
    return fs.existsSync(abs) && fs.statSync(abs).isFile();
  });
}

/**
 * Checks every HTML file in `files` (absolute paths under `outDir`).
 * Returns { errors: Map<rel, string[]>, graphs: number, nodes: number }.
 */
export function checkStructuredData(outDir, files, origin) {
  const errors = new Map();
  const err = (rel, msg) => {
    if (!errors.has(rel)) errors.set(rel, []);
    errors.get(rel).push(`structured data: ${msg}`);
  };
  const pages = [];
  /** @id -> [{ rel, node }] for every node defined (more than an @id) anywhere. */
  const defined = new Map();

  // Pass 1: extract, parse, shape.
  for (const file of files) {
    const rel = path.relative(outDir, file);
    const html = fs.readFileSync(file, "utf8");
    const robots = [...html.matchAll(/<meta\s[^>]*>/g)].map((m) => m[0]).filter((t) => attr(t, "name") === "robots").map((t) => attr(t, "content") ?? "");
    const noindex = ALWAYS_NOINDEX.includes(rel) || robots.some((r) => /\bnoindex\b/.test(r));
    const blocks = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => (attr(`<s ${m[1]}>`, "type") ?? "").toLowerCase() === "application/ld+json");
    if (noindex) {
      if (blocks.length) err(rel, `noindex page carries ${blocks.length} JSON-LD block(s); the rule is none`);
      continue;
    }
    if (blocks.length !== 1) {
      err(rel, `${blocks.length} JSON-LD blocks (expected exactly 1)`);
      if (!blocks.length) continue;
    }
    const raw = blocks[0][2];
    if (/[<>\u2028\u2029]/.test(raw)) err(rel, "JSON-LD contains a raw <, > or U+2028/2029 (must be \\u-escaped)");
    let json;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      err(rel, `invalid JSON: ${e.message}`);
      continue;
    }
    const keys = Object.keys(json ?? {}).sort();
    if (!json || Array.isArray(json) || keys.join() !== "@context,@graph") {
      err(rel, `top level must be exactly {"@context","@graph"}, got ${JSON.stringify(keys)}`);
      continue;
    }
    if (json["@context"] !== CONTEXT) err(rel, `@context is ${JSON.stringify(json["@context"])}, expected "${CONTEXT}"`);
    if (!Array.isArray(json["@graph"]) || json["@graph"].length === 0) {
      err(rel, "@graph must be a non-empty array");
      continue;
    }
    const local = new Map();
    for (const node of json["@graph"]) {
      if (typeof node?.["@type"] !== "string") err(rel, `node without a string @type: ${JSON.stringify(node).slice(0, 80)}`);
      if (typeof node?.["@id"] !== "string") {
        err(rel, `top-level node without @id: ${JSON.stringify(node).slice(0, 80)}`);
        continue;
      }
      if (local.has(node["@id"])) err(rel, `duplicate @id in graph: ${node["@id"]}`);
      local.set(node["@id"], node);
    }
    // Nested definitions (e.g. the logo ImageObject) count as defined too.
    walkJson(json["@graph"], (obj) => {
      if (typeof obj["@id"] === "string" && !isRef(obj)) {
        if (!local.has(obj["@id"])) local.set(obj["@id"], obj);
        if (!defined.has(obj["@id"])) defined.set(obj["@id"], []);
        defined.get(obj["@id"]).push({ rel, node: obj });
      }
    });
    pages.push({ rel, html, graph: json["@graph"], local, lang: html.match(/<html[^>]*\slang="([^"]*)"/)?.[1] ?? null });
  }

  // Pass 2: per-page semantics.
  const articles = new Map(); // article @id -> { rel, node }
  for (const p of pages) for (const n of p.graph) if (n["@type"] === "Article") articles.set(n["@id"], { rel: p.rel, node: n });

  for (const { rel, html, graph, local, lang } of pages) {
    const canonical = origin + urlOf(rel);
    const h1 = h1Text(html);

    for (const node of graph) {
      const req = requiredFor(node["@type"]);
      for (const k of req ?? []) {
        const v = node[k];
        if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) err(rel, `${node["@type"]} ${node["@id"]} lacks required "${k}"`);
      }
    }

    // References resolve.
    walkJson(graph, (obj) => {
      if (isRef(obj) && !local.has(obj["@id"]) && !defined.has(obj["@id"])) err(rel, `unresolved reference ${obj["@id"]}`);
    });

    // URLs absolute; on-origin ones exist.
    for (const [k, u] of urlValues(graph)) {
      let parsed;
      try {
        parsed = new URL(u);
      } catch {
        err(rel, `${k} is not an absolute URL: ${u}`);
        continue;
      }
      if (!/^https?:$/.test(parsed.protocol) || !/^https?:\/\//.test(u)) err(rel, `${k} is not an absolute http(s) URL: ${u}`);
      if (u.startsWith(origin + "/") && !resolvesInOut(outDir, parsed.pathname)) err(rel, `${k} ${u} does not exist in the export`);
    }

    // Consistency of shared nodes across pages.
    for (const [id, node] of local) {
      for (const other of defined.get(id) ?? []) {
        if (other.node["@type"] !== node["@type"] || other.node.name !== node.name)
          err(rel, `${id} is defined as ${node["@type"]} "${node.name}" here but as ${other.node["@type"]} "${other.node.name}" on ${urlOf(other.rel)}`);
      }
    }

    // The page node.
    const webPages = graph.filter((n) => WEB_PAGE_TYPES.has(n["@type"]));
    if (webPages.length !== 1) err(rel, `${webPages.length} WebPage-type nodes (expected 1)`);
    const page = webPages[0];
    if (page) {
      if (page.url !== canonical) err(rel, `WebPage url ${page.url} is not the page's canonical ${canonical}`);
      if (page["@id"] !== canonical + "#webpage") err(rel, `WebPage @id ${page["@id"]} is not ${canonical}#webpage`);
      if (page.inLanguage !== lang) err(rel, `WebPage inLanguage ${page.inLanguage} differs from <html lang="${lang}">`);
      if (h1 !== null && page.name !== h1) err(rel, `WebPage name ${JSON.stringify(page.name)} differs from the visible h1 ${JSON.stringify(h1)}`);
      const site = isRef(page.isPartOf) ? local.get(page.isPartOf["@id"]) : null;
      if (site?.["@type"] !== "WebSite") err(rel, "WebPage isPartOf does not point at a WebSite in the graph");
      else if (site.inLanguage !== lang) err(rel, `WebSite ${site["@id"]} inLanguage ${site.inLanguage} differs from the page language ${lang}`);
    }

    // Articles.
    for (const a of graph.filter((n) => n["@type"] === "Article")) {
      if (a.headline !== h1) err(rel, `Article headline ${JSON.stringify(a.headline)} differs from the visible h1 ${JSON.stringify(h1)}`);
      if (a.url !== canonical) err(rel, `Article url ${a.url} is not the canonical ${canonical}`);
      if (!isRef(a.mainEntityOfPage) || a.mainEntityOfPage["@id"] !== canonical + "#webpage") err(rel, "Article mainEntityOfPage is not this page's WebPage");
      if (a.inLanguage !== lang) err(rel, `Article inLanguage ${a.inLanguage} differs from <html lang="${lang}">`);
      const pub = Date.parse(a.datePublished);
      const mod = Date.parse(a.dateModified);
      if (Number.isNaN(pub) || Number.isNaN(mod)) err(rel, `Article dates are not ISO dates: ${a.datePublished}, ${a.dateModified}`);
      else if (mod < pub) err(rel, `Article dateModified ${a.dateModified} is before datePublished ${a.datePublished}`);
      for (const img of list(a.image)) {
        const u = typeof img === "string" ? img : img?.url;
        if (typeof u !== "string" || !u.startsWith(origin + "/") || !resolvesInOut(outDir, new URL(u).pathname)) err(rel, `Article image ${u} is not a file in the export`);
      }
      for (const [rel1, rel2] of [["workTranslation", "translationOfWork"], ["translationOfWork", "workTranslation"]]) {
        for (const t of list(a[rel1])) {
          const target = articles.get(t?.["@id"]);
          if (!target) {
            err(rel, `${rel1} ${t?.["@id"]} is not an Article on an exported page`);
            continue;
          }
          if (target.node.inLanguage === a.inLanguage) err(rel, `${rel1} ${t["@id"]} is in the same language`);
          if (!list(target.node[rel2]).some((b) => b?.["@id"] === a["@id"])) err(rel, `${rel1} ${t["@id"]} is not reciprocal: it lacks ${rel2} -> ${a["@id"]}`);
        }
      }
    }

    // Breadcrumbs = the visible trail.
    const visible = visibleCrumbs(html);
    const trails = graph.filter((n) => n["@type"] === "BreadcrumbList");
    if (trails.length > 1) err(rel, `${trails.length} BreadcrumbLists (expected at most 1)`);
    const trail = trails[0];
    if (visible && !trail) err(rel, "page shows a breadcrumb trail but its graph has no BreadcrumbList");
    if (!visible && trail) err(rel, "graph has a BreadcrumbList but the page shows no breadcrumb trail");
    if (visible && trail) {
      if (page && (!isRef(page.breadcrumb) || page.breadcrumb["@id"] !== trail["@id"])) err(rel, "WebPage breadcrumb does not point at the BreadcrumbList");
      const items = list(trail.itemListElement);
      if (items.length < 2) err(rel, `BreadcrumbList has ${items.length} item(s) (Google requires at least 2)`);
      const expected = visible.map((c) => ({ name: c.name, item: c.href ? new URL(c.href, canonical).href : undefined }));
      const actual = items.map((i) => ({ name: i.name, item: i.item }));
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        err(rel, `BreadcrumbList ${JSON.stringify(actual)} differs from the visible trail ${JSON.stringify(expected)}`);
      items.forEach((i, n) => {
        if (i["@type"] !== "ListItem" || i.position !== n + 1) err(rel, `breadcrumb item ${n + 1} is not a ListItem at position ${n + 1}`);
        if (!i.item && n !== items.length - 1) err(rel, `breadcrumb item ${n + 1} lacks "item" (only the last may)`);
      });
    }

    // Item lists: positions and visibility.
    const hrefs = new Set([...html.matchAll(/<a\b[^>]*>/g)].map((m) => attr(m[0], "href")).filter(Boolean).map((h) => new URL(h, canonical).href));
    const itemLists = graph.filter((n) => n["@type"] === "ItemList");

    // Post lists: the ItemList mirrors exactly the entries shown on this page.
    const entries = [...html.matchAll(/<a\b[^>]*>/g)].filter((m) => /\sdata-list-item(?:=|[\s>])/.test(m[0])).map((m) => new URL(attr(m[0], "href") ?? "", canonical).href);
    const paginated = /\sdata-pagination(?:=|[\s>])/.test(html);
    if (paginated && entries.length === 0) err(rel, "page has a pagination nav but no list entries marked data-list-item");
    if (entries.length) {
      if (itemLists.length !== 1) err(rel, `post list page has ${itemLists.length} ItemList node(s) (expected exactly 1)`);
      const listed = itemLists[0] ? list(itemLists[0].itemListElement).map((i) => i?.url) : [];
      if (JSON.stringify(listed) !== JSON.stringify(entries))
        err(rel, `ItemList ${JSON.stringify(listed)} is not exactly the ${entries.length} entries shown on the page ${JSON.stringify(entries)}`);
    }
    const isArchive = /^\/(?:tr\/)?blog\/(?:page\/\d+\/)?$/.test(urlOf(rel));
    const isContinuation = /\/page\/\d+\/$/.test(urlOf(rel));
    if ((isArchive || isContinuation) && page) {
      if (page["@type"] !== "CollectionPage") err(rel, `${isArchive ? "archive" : "continuation"} page is a ${page["@type"]}, expected CollectionPage`);
      // An empty archive (a language with no posts yet) shows no list and has none.
      const main = itemLists[0];
      if (entries.length && (!main || !isRef(page.mainEntity) || page.mainEntity["@id"] !== main["@id"])) err(rel, "CollectionPage mainEntity is not its ItemList");
      if (!entries.length && main) err(rel, "page shows no list entries but its graph has an ItemList");
    }
    for (const l of itemLists) {
      const items = list(l.itemListElement);
      if (l.numberOfItems !== items.length) err(rel, `ItemList numberOfItems ${l.numberOfItems} != ${items.length} items`);
      items.forEach((i, n) => {
        if (i["@type"] !== "ListItem" || i.position !== n + 1) err(rel, `ItemList item ${n + 1} is not a ListItem at position ${n + 1}`);
        if (!i.name || !i.url) err(rel, `ItemList item ${n + 1} lacks name or url`);
        else if (!hrefs.has(i.url)) err(rel, `ItemList item ${i.url} is not a visible link on the page`);
      });
    }
  }

  return { errors, graphs: pages.length, nodes: defined.size };
}

// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] ?? "out");
  const origin = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://openai.com.tr").replace(/\/+$/, "");
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "_next") walk(abs);
      } else if (e.name.endsWith(".html")) files.push(abs);
    }
  })(outDir);
  const { errors, graphs, nodes } = checkStructuredData(outDir, files.sort(), origin);
  let n = 0;
  for (const [rel, errs] of errors) {
    console.log(`\n${urlOf(rel)}  (${rel})`);
    for (const e of errs) console.log(`  ERROR  ${e}`);
    n += errs.length;
  }
  console.log(`\ncheck-structured-data: ${files.length} pages, ${graphs} graph(s), ${nodes} distinct node id(s), ${n} error(s)`);
  process.exit(n > 0 ? 1 : 0);
}
