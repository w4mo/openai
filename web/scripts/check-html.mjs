// Static checks over the exported site in out/ (no dependencies).
//
//   npm run build && npm run check:html [outDir]
//
// Errors fail the run (exit 1): h1 count, <html lang>, missing <title> or
// meta description, one <main>, skipped heading levels, <img> without alt,
// duplicate ids, inline style attributes (the CSP forbids them), internal
// links (and #fragments) that do not resolve.
//
// Share images, also errors: every generated file (out/og/**.png) must be a
// 1200x630 PNG within the size budget; every page carries og:image (1200x630,
// with alt), twitter:image (= og:image) and a summary_large_image card, and
// each referenced image must exist in out/.
//
// SEO files (scripts/check-seo.mjs), also errors: sitemap.xml, robots.txt, RSS
// feeds, llms.txt, and every page's robots/canonical/hreflang against its
// sitemap entry.
//
// Search metadata (rules in src/views/shared/metadata.ts), also errors:
//   - robots: noindex on exactly the intended pages (404 documents, model pages rendering the thin-coverage note), index everywhere else;
//   - indexable pages: exactly one canonical, absolute on the site origin
//     (NEXT_PUBLIC_SITE_URL, default https://openai.com.tr), trailing slash,
//     pointing at the page itself; og:title, og:description, og:url (= the
//     canonical) and og:type present;
//   - hreflang: indexable pages list themselves; every target exists in out/
//     and is indexable; sets are reciprocal (each target carries the same
//     set); x-default present exactly when an English version is listed, and
//     equal to it; noindex pages carry none;
//   - no duplicate <title> or meta description across indexable pages;
//   - lengths (title <= 60, description 120-160) on indexable non-article pages.
// Warnings are only reported: the same lengths on articles (og:type article).
// JSON-LD structured data: scripts/check-structured-data.mjs (errors).
//
// Size budgets per page type (scripts/check-budget.mjs), also errors: gzipped HTML, font bytes the
// page would download (unicode-range aware), estimated first load.
//
// Affiliation claims (scripts/check-affiliation.mjs), also errors: the agent's full
// affiliation rule over every page's rendered text, title, metas, JSON-LD and alt text, the
// RSS feeds and llms.txt (this script therefore runs under tsx: `npm run check:html`).
//
// Internal link graph (scripts/check-links.mjs), also errors: article bodies
// never link noindex pages; every indexable page has >= 2 inbound links from
// other indexable pages (continuation pages >= 1 from their own list) and is
// at most 3 clicks from its language home; every company hub (with its
// continuation pages) links all its models and articles. Prints a report.
import fs from "node:fs";
import path from "node:path";
import { checkAffiliation } from "./check-affiliation.mjs";
import { checkBuildBudget } from "./check-budget.mjs";
import { checkLinkGraph } from "./check-links.mjs";
import { checkSeoFiles } from "./check-seo.mjs";
import { checkStructuredData } from "./check-structured-data.mjs";

const outDir = path.resolve(process.argv[2] ?? "out");
if (!fs.existsSync(outDir)) {
  console.error(`check-html: ${outDir} does not exist; run \`npm run build\` first`);
  process.exit(1);
}

const TITLE_MAX = 60;
const DESC_MIN = 120;
const DESC_MAX = 160;
const ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://openai.com.tr").replace(/\/+$/, "");
/** Exported files that must be noindex whatever they contain (404 documents and Next's copies). */
const ALWAYS_NOINDEX = ["404.html", path.join("tr", "404.html"), path.join("404", "index.html"), path.join("_not-found", "index.html")];

function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "_next") continue;
      walk(abs, files);
    } else if (e.name.endsWith(".html")) files.push(abs);
  }
  return files;
}

const decode = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");

const strip = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`));
  return m ? decode(m[1] ?? m[2]) : null;
};

/** Does an internal path resolve to a file in out/? */
function resolves(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const candidates = [rel, rel + ".html", path.join(rel, "index.html")];
  return candidates.some((c) => {
    const abs = path.join(outDir, c);
    return fs.existsSync(abs) && fs.statSync(abs).isFile();
  });
}

const allPages = walk(outDir).sort();
const pages = allPages;
const urlOf = (rel) => "/" + rel.split(path.sep).join("/").replace(/index\.html$/, "").replace(/\.html$/, "/");
/** Per-page findings, printed at the end (cross-page checks add to them). */
const report = new Map();
const headCache = new Map();
const entry = (rel) => {
  if (!report.has(rel)) report.set(rel, { url: urlOf(rel), errs: [], warns: [] });
  return report.get(rel);
};
const cache = new Map();
const ids = (file) => {
  if (!cache.has(file)) {
    const html = fs.readFileSync(file, "utf8");
    cache.set(file, new Set([...strip(html).matchAll(/\sid="([^"]*)"/g)].map((m) => m[1])));
  }
  return cache.get(file);
};

const OG_W = 1200;
const OG_H = 630;
const OG_MAX_BYTES = 300 * 1024;

/** Validates every PNG under out/og: signature, IHDR size, byte budget. Returns error strings. */
function checkOgFiles() {
  const dir = path.join(outDir, "og");
  if (!fs.existsSync(dir)) return ["out/og is missing: generate-og (npm postbuild) did not run"];
  const errs = [];
  const pngs = [];
  (function collect(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) collect(abs);
      else pngs.push(abs);
    }
  })(dir);
  for (const lang of ["en", "tr"]) {
    if (!pngs.includes(path.join(dir, lang, "default.png"))) errs.push(`og/${lang}/default.png is missing`);
  }
  for (const f of pngs) {
    const rel = "og/" + path.relative(dir, f);
    const buf = fs.readFileSync(f);
    if (!f.endsWith(".png")) errs.push(`${rel}: not a .png file`);
    else if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a || buf.toString("latin1", 12, 16) !== "IHDR")
      errs.push(`${rel}: not a valid PNG`);
    else {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w !== OG_W || h !== OG_H) errs.push(`${rel}: is ${w}x${h}, expected ${OG_W}x${OG_H}`);
    }
    if (buf.length > OG_MAX_BYTES) errs.push(`${rel}: ${buf.length} bytes exceeds the ${OG_MAX_BYTES} byte budget`);
  }
  return errs;
}

/**
 * Only active once pages reference og:image / twitter:image: each referenced
 * image URL must point at a file that exists in out/ (the helper `ogImageFor`
 * promises that for every exported page). Returns error strings for one page.
 */
function checkOgReferences(html) {
  const errs = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/g)) {
    const key = attr(m[0], "property") ?? attr(m[0], "name");
    if (key !== "og:image" && key !== "twitter:image") continue;
    const content = attr(m[0], "content");
    if (!content) {
      errs.push(`${key} has no content`);
      continue;
    }
    let pathname;
    try {
      pathname = new URL(content, "https://example.invalid").pathname;
    } catch {
      errs.push(`${key} is not a valid URL: ${content}`);
      continue;
    }
    if (!resolves(pathname)) errs.push(`${key} points at ${pathname}, which does not exist in out/`);
  }
  return errs;
}

let ogReferences = 0;
for (const file of pages) {
  const rel = path.relative(outDir, file);
  const url = urlOf(rel);
  const html = strip(fs.readFileSync(file, "utf8"));
  const { errs } = entry(rel);

  // The 404 page serves both trees; every other page must match its tree.
  const is404 = rel === "404.html";
  const expectLang = rel.startsWith("tr" + path.sep) ? "tr" : "en";
  const lang = html.match(/<html[^>]*\slang="([^"]*)"/)?.[1];
  if (!is404 && lang !== expectLang) errs.push(`<html lang> is "${lang}", expected "${expectLang}"`);
  if (is404 && !lang) errs.push("<html lang> missing");

  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) errs.push(`${h1} <h1> elements (expected 1)`);

  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  for (let i = 1; i < levels.length; i++) {
    if (levels[i] > levels[i - 1] + 1) errs.push(`heading level skips from h${levels[i - 1]} to h${levels[i]}`);
  }

  if ((html.match(/<main[\s>]/g) ?? []).length !== 1) errs.push("expected exactly one <main>");
  if (!/<header[\s>]/.test(html)) errs.push("no <header>");
  if (!/<footer[\s>]/.test(html)) errs.push("no <footer>");
  const firstLink = html.match(/<a\s[^>]*>/)?.[0] ?? "";
  if (!/href="#main"/.test(firstLink)) errs.push("first link is not the skip link to #main");
  if (!ids(file).has("main")) errs.push('no element with id="main"');

  // Presence here; lengths and uniqueness in the search-metadata pass below.
  const { title, desc } = head(file);
  if (!title) errs.push("missing <title>");
  if (!desc) errs.push("missing meta description");

  // The CSP (deploy/nginx) has no style-src-attr 'unsafe-inline': no inline style attributes.
  for (const m of html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*\sstyle=[^>]*>/g)) errs.push(`inline style attribute (blocked by the CSP): ${m[0].slice(0, 80)}`);

  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    if (attr(m[0], "alt") === null) errs.push(`<img> without alt: ${m[0].slice(0, 80)}`);
  }

  if (/<meta\b[^>]*(?:property|name)="(?:og|twitter):image"/.test(html)) ogReferences++;
  errs.push(...checkOgReferences(html));

  const seen = new Set();
  for (const m of html.matchAll(/\sid="([^"]*)"/g)) {
    if (seen.has(m[1])) errs.push(`duplicate id "${m[1]}"`);
    seen.add(m[1]);
  }

  for (const m of html.matchAll(/<a\b[^>]*>/g)) {
    const href = attr(m[0], "href");
    if (!href || /^(https?:|mailto:|tel:|\/\/)/.test(href)) continue;
    const [pathAndQuery, hash] = href.split("#");
    const p = pathAndQuery.split("?")[0];
    let target = file;
    if (p) {
      const abs = p.startsWith("/") ? p : path.posix.join(url, p);
      if (!resolves(abs)) {
        errs.push(`broken internal link: ${href}`);
        continue;
      }
      const rr = decodeURIComponent(abs).replace(/^\/+/, "");
      target = [rr, rr + ".html", path.join(rr, "index.html")].map((c) => path.join(outDir, c)).find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
    }
    if (hash && !ids(target).has(decodeURIComponent(hash))) errs.push(`broken fragment: ${href}`);
  }
}

/* ------------------------------------------------------------------------ */
/* Search metadata: robots, canonical, hreflang, Open Graph, titles          */
/* ------------------------------------------------------------------------ */

/** Metadata tags of a page (cached); attribute names are matched case-insensitively (React emits hrefLang). */
function head(file) {
  if (headCache.has(file)) return headCache.get(file);
  const html = strip(fs.readFileSync(file, "utf8"));
  const tags = (re) => [...html.matchAll(re)].map((m) => m[0]);
  const at = (tag, name) => {
    const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, "i"));
    return m ? decode(m[1] ?? m[2]) : null;
  };
  const metaContent = (key, value) =>
    tags(/<meta\s[^>]*>/g)
      .filter((t) => at(t, key) === value)
      .map((t) => at(t, "content"));
  const links = tags(/<link\s[^>]*>/g);
  const info = {
    title: decode(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "").trim(),
    desc: metaContent("name", "description")[0] ?? null,
    robots: metaContent("name", "robots"),
    canonicals: links.filter((t) => at(t, "rel") === "canonical").map((t) => at(t, "href")),
    hreflang: links
      .filter((t) => at(t, "rel") === "alternate" && at(t, "hreflang") !== null)
      .map((t) => [at(t, "hreflang"), at(t, "href")]),
    og: Object.fromEntries(
      tags(/<meta\s[^>]*>/g)
        .filter((t) => /^og:/.test(at(t, "property") ?? ""))
        .map((t) => [at(t, "property"), at(t, "content")]),
    ),
    twitter: Object.fromEntries(
      tags(/<meta\s[^>]*>/g)
        .filter((t) => /^twitter:/.test(at(t, "name") ?? ""))
        .map((t) => [at(t, "name"), at(t, "content")]),
    ),
    thin: /\sdata-thin-page=/.test(html),
  };
  headCache.set(file, info);
  return info;
}

/** out/ file for an absolute URL on the site origin, or null. */
function fileForUrl(abs) {
  if (!abs.startsWith(ORIGIN + "/")) return null;
  const rel = decodeURIComponent(abs.slice(ORIGIN.length)).replace(/^\/+/, "");
  const f = path.join(outDir, rel, "index.html");
  return fs.existsSync(f) ? f : null;
}

const isNoindex = (info) => info.robots.some((r) => /\bnoindex\b/.test(r));
const byFile = new Map(allPages.map((f) => [f, head(f)]));
const firstSeen = { title: new Map(), desc: new Map() };

for (const [file, info] of byFile) {
  const rel = path.relative(outDir, file);
  const url = urlOf(rel);
  const self = ORIGIN + url;
  const { errs, warns } = entry(rel);
  const noindex = isNoindex(info);
  const expectNoindex = ALWAYS_NOINDEX.includes(rel) || info.thin;

  if (info.robots.length > 1) errs.push(`${info.robots.length} robots meta tags (expected 1)`);
  if (expectNoindex && !noindex) errs.push(`expected noindex${info.thin ? " (thin model page)" : ""}, robots is "${info.robots[0] ?? "(none)"}"`);
  if (!expectNoindex && noindex) errs.push(`unexpected noindex: "${info.robots[0]}"`);
  if (!noindex && info.robots[0] !== undefined && !/\bmax-image-preview:large\b/.test(info.robots[0]))
    errs.push(`robots lacks max-image-preview:large: "${info.robots[0]}"`);

  // Share image on every page (ogImageFor via views/shared/page-metadata.ts);
  // checkOgReferences above verifies the file exists.
  if (!info.og["og:image"]) errs.push("missing og:image");
  else {
    if (info.og["og:image:width"] !== "1200" || info.og["og:image:height"] !== "630")
      errs.push(`og:image dimensions are ${info.og["og:image:width"]}x${info.og["og:image:height"]}, expected 1200x630`);
    if (!info.og["og:image:alt"]) errs.push("og:image without og:image:alt");
  }
  if (info.twitter["twitter:card"] !== "summary_large_image") errs.push(`twitter:card is "${info.twitter["twitter:card"]}", expected summary_large_image`);
  if (!info.twitter["twitter:image"]) errs.push("missing twitter:image");
  else if (info.twitter["twitter:image"] !== info.og["og:image"]) errs.push("twitter:image differs from og:image");

  if (noindex) {
    if (info.canonicals.length > 1) errs.push(`${info.canonicals.length} canonical links`);
    if (info.canonicals.length === 1 && info.canonicals[0] !== self) errs.push(`canonical ${info.canonicals[0]} is not the page itself`);
    if (info.hreflang.length) errs.push("noindex page carries hreflang links");
    continue;
  }

  // Canonical: one, absolute on the origin, trailing slash, self.
  if (info.canonicals.length !== 1) errs.push(`${info.canonicals.length} canonical links (expected 1)`);
  const canonical = info.canonicals[0];
  if (canonical) {
    if (!canonical.startsWith(ORIGIN + "/")) errs.push(`canonical is not absolute on ${ORIGIN}: ${canonical}`);
    else if (!canonical.endsWith("/")) errs.push(`canonical lacks a trailing slash: ${canonical}`);
    else if (canonical !== self) errs.push(`canonical ${canonical} is not the page itself (${self})`);
  }

  // Open Graph.
  for (const p of ["og:title", "og:description", "og:url", "og:type"]) {
    if (!info.og[p]) errs.push(`missing ${p}`);
  }
  if (info.og["og:url"] && info.og["og:url"] !== self) errs.push(`og:url ${info.og["og:url"]} is not the page itself`);

  // hreflang.
  const set = new Map();
  for (const [code, href] of info.hreflang) {
    if (set.has(code)) errs.push(`hreflang "${code}" listed twice`);
    set.set(code, href);
  }
  const lang = rel.startsWith("tr" + path.sep) ? "tr" : "en";
  if (set.get(lang) !== self) errs.push(`hreflang set does not list the page itself as "${lang}"`);
  if (set.has("en") !== set.has("x-default")) errs.push("x-default must be present exactly when an English version is listed");
  if (set.has("x-default") && set.get("x-default") !== set.get("en")) errs.push("x-default does not point to the English version");
  for (const [code, href] of set) {
    if (!["en", "tr", "x-default"].includes(code)) errs.push(`unexpected hreflang code "${code}"`);
    if (code === "x-default" || href === self) continue;
    const target = fileForUrl(href);
    if (!target) {
      errs.push(`hreflang "${code}" target does not exist in out/: ${href}`);
      continue;
    }
    const t = byFile.get(target);
    if (isNoindex(t)) errs.push(`hreflang "${code}" target is noindex: ${href}`);
    const back = new Map(t.hreflang);
    if (back.get(lang) !== self) errs.push(`hreflang not reciprocal: ${href} does not list this page as "${lang}"`);
    else if (JSON.stringify([...back].sort()) !== JSON.stringify([...set].sort()))
      errs.push(`hreflang sets differ between this page and ${href}`);
  }

  // Uniqueness across indexable pages.
  for (const [key, value, label] of [["title", info.title, "<title>"], ["desc", info.desc, "meta description"]]) {
    if (!value) continue;
    const prev = firstSeen[key].get(value);
    if (prev) errs.push(`duplicate ${label} (same as ${prev})`);
    else firstSeen[key].set(value, url);
  }

  // Lengths: errors on non-article pages, warnings on articles.
  const sink = info.og["og:type"] === "article" ? warns : errs;
  if (info.title.length > TITLE_MAX) sink.push(`title is ${info.title.length} chars (max ${TITLE_MAX}): "${info.title}"`);
  if (info.desc && (info.desc.length < DESC_MIN || info.desc.length > DESC_MAX))
    sink.push(`meta description is ${info.desc.length} chars (want ${DESC_MIN}-${DESC_MAX}): "${info.desc}"`);
}

// JSON-LD (rules in scripts/check-structured-data.mjs), also errors.
const structuredData = checkStructuredData(outDir, allPages, ORIGIN);
for (const [rel, errs] of structuredData.errors) entry(rel).errs.push(...errs);

let errors = 0;
let warnings = 0;
for (const [rel, { url, errs, warns }] of [...report].sort(([a], [b]) => a.localeCompare(b))) {
  errors += errs.length;
  warnings += warns.length;
  if (errs.length || warns.length) {
    console.log(`\n${url}  (${rel})`);
    for (const e of errs) console.log(`  ERROR  ${e}`);
    for (const w of warns) console.log(`  warn   ${w}`);
  }
}

// Share image files (out/og).
const ogErrors = checkOgFiles();
if (ogErrors.length) {
  console.log("\nShare images (out/og)");
  for (const e of ogErrors) console.log(`  ERROR  ${e}`);
}
errors += ogErrors.length;

// sitemap.xml, robots.txt, RSS feeds, llms.txt (scripts/check-seo.mjs).
const { errors: seoErrors, pagesCompared } = checkSeoFiles(outDir, walk(outDir));
if (seoErrors.length) {
  console.log("\nSEO files");
  for (const e of seoErrors) console.log(`  ERROR  ${e}`);
}
errors += seoErrors.length;

// Affiliation claims anywhere in the built site (scripts/check-affiliation.mjs).
const affiliation = checkAffiliation(outDir);
if (affiliation.length) {
  console.log("\nAffiliation claims");
  for (const e of affiliation) console.log(`  ERROR  ${e.file}: possible claim of affiliation with, endorsement by or official status for a covered company: "${e.claim}"`);
}
errors += affiliation.length;

// Internal link graph (scripts/check-links.mjs): body links to noindex pages,
// inbound links, click depth, company hubs.
const graph = checkLinkGraph(outDir, allPages);
if (graph.errors.length) {
  console.log("\nInternal link graph");
  for (const e of graph.errors) console.log(`  ERROR  ${e}`);
}
errors += graph.errors.length;
console.log(`\n${graph.report}`);

// Size budgets per page type (scripts/check-budget.mjs): gzipped HTML, font bytes, estimated first load.
const budget = checkBuildBudget(outDir);
if (budget.errors.length) {
  console.log("\nBuild size budgets");
  for (const e of budget.errors) console.log(`  ERROR  ${e}`);
}
errors += budget.errors.length;

const noindexed = [...byFile].filter(([, i]) => isNoindex(i)).map(([f]) => urlOf(path.relative(outDir, f)));
console.log(`\nnoindex: ${noindexed.join(" ")}`);
console.log(`sitemap: ${pagesCompared} indexable page(s) match their sitemap entry (canonical, hreflang)`);
console.log(`og:image: ${ogReferences} of ${pages.length} page(s) reference a share image${ogReferences === 0 ? " (reference check inactive)" : ""}`);
console.log(`size budgets: ${budget.rows.length} page(s) within their page type's HTML, font and first-load budget`);
console.log(`structured data: ${structuredData.graphs} page graph(s), ${structuredData.nodes} distinct node id(s)`);
console.log(`\ncheck-html: ${allPages.length} pages, ${errors} error(s), ${warnings} warning(s)`);
process.exit(errors > 0 ? 1 : 0);
