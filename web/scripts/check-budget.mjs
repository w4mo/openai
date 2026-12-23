// Build-output budgets over the exported site (no dependencies, no Docker); run by check-html.mjs
// and standalone:  npm run build && node scripts/check-budget.mjs [outDir] [--report]
//
// `npm run test:perf` (Lighthouse on the production image) is the end-to-end budget, but it needs
// Docker and minutes. This is its cheap early warning: for every exported page it computes, from
// the files alone,
//   - the gzipped HTML size (the document nginx sends),
//   - the web font bytes the page would download: the preloaded fonts plus every @font-face whose
//     unicode-range wins (later face wins, as in browsers) for a character of the page's text,
//   - an estimate of the first load: gzipped HTML + CSS + JS chunks + those fonts (header-link RSC
//     prefetches, ~75 KB, come on top and are only visible in the real run),
// and fails when one exceeds the budget of its page type. Budgets are the measured maxima (2026-12-23)
// plus ~15% headroom, so growth shows up here instead of in the Docker run, and each page type is
// named in the message. `--report` prints the heaviest pages per type.
//
// What this would have caught: the Turkish hub pulling both full latin-ext font files (127 KB) for
// ğ ş İ (fonts 224 KB, transfer 529 KB > 500 KB budget); it now loads ~7 KB subsets.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const KB = 1024;

/** Page types, in the order they are reported. Budgets in KB: gzipped HTML, font bytes, estimated first load. */
export const BUDGETS = {
  home: { html: 18, fonts: 130, load: 345 },
  hub: { html: 56, fonts: 130, load: 385 },
  article: { html: 46, fonts: 130, load: 375 },
  model: { html: 31, fonts: 130, load: 355 },
  compare: { html: 62, fonts: 130, load: 390 },
  other: { html: 33, fonts: 130, load: 360 },
};

const STATIC_ROOTS = new Set(["about", "blog", "compare", "corrections", "meta", "methodology", "models", "pricing", "topics", "page", "404", "_not-found", "_next", "og"]);

/** Page type of a route like "tr/openai/page/2" (a company hub is any other single top-level segment, optionally paginated). */
export function pageType(route) {
  const parts = route.split("/").filter(Boolean);
  if (parts[0] === "tr") parts.shift();
  if (parts.length === 0 || (parts[0] === "page" && parts.length <= 2)) return "home";
  if (parts[0] === "blog" && parts.length >= 2 && parts[1] !== "page") return "article";
  if (parts[0] === "models" && parts.length === 2 && parts[1] !== "page") return "model";
  if (parts[0] === "compare" && parts.length === 1) return "compare";
  if (!STATIC_ROOTS.has(parts[0]) && (parts.length === 1 || parts[1] === "page")) return "hub";
  return "other";
}

const gz = (buf) => zlib.gzipSync(buf, { level: 6 }).length;

/** Parses "U+0-FF, U+131, U+1F??" (also Lightning CSS minified forms) into [lo, hi] pairs. */
export function parseRange(value) {
  const out = [];
  for (const tok of value.split(",")) {
    const t = tok.trim().replace(/^u\+/i, "");
    if (!t) continue;
    if (t.includes("?")) out.push([parseInt(t.replace(/\?/g, "0"), 16), parseInt(t.replace(/\?/g, "F"), 16)]);
    else if (t.includes("-")) {
      const [a, b] = t.split("-");
      out.push([parseInt(a, 16), parseInt(b, 16)]);
    } else out.push([parseInt(t, 16), parseInt(t, 16)]);
  }
  return out;
}

/** @font-face rules of a stylesheet, in declaration order: { family, ranges, file }. */
export function fontFaces(css, cssDir) {
  const faces = [];
  for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const body = m[1];
    const url = body.match(/url\(\s*["']?([^)"']+?)["']?\s*\)/);
    const range = body.match(/unicode-range\s*:\s*([^;}]+)/);
    if (!url || /^local\(/.test(url[1])) continue;
    faces.push({ ranges: range ? parseRange(range[1]) : [[0, 0x10ffff]], file: path.resolve(cssDir, url[1]) });
  }
  return faces;
}

/** Visible text characters of a page (scripts, styles and tags removed, numeric entities decoded), as a code point set. */
function textCodePoints(html) {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
  return new Set([...text].map((c) => c.codePointAt(0)));
}

/** Font files the browser downloads for `html`: preloaded ones, plus each face that wins (last declared) for some character. */
function fontsFor(html, faces, preloaded) {
  const used = new Set(preloaded);
  for (const cp of textCodePoints(html)) {
    if (cp < 0x20) continue;
    for (let i = faces.length - 1; i >= 0; i--) {
      if (faces[i].ranges.some(([lo, hi]) => cp >= lo && cp <= hi)) {
        used.add(faces[i].file);
        break;
      }
    }
  }
  return used;
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "_next" && e.name !== "og") walk(p, acc);
    } else if (e.name === "index.html") acc.push(p);
  }
  return acc;
}

/** Measures every page; returns { rows, errors }. */
export function checkBuildBudget(outDir) {
  const cache = new Map();
  const asset = (file, fn) => {
    if (!cache.has(file)) cache.set(file, fn(file));
    return cache.get(file);
  };
  const rows = [];
  const errors = [];
  for (const file of walk(outDir)) {
    const route = "/" + path.relative(outDir, path.dirname(file)).split(path.sep).join("/");
    const raw = fs.readFileSync(file);
    const html = raw.toString("utf8");
    const type = pageType(route);
    const budget = BUDGETS[type];
    const root = (href) => path.join(outDir, href.split("?")[0]);

    const tags = [...html.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
    const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
    const cssHrefs = tags.filter((t) => attr(t, "rel") === "stylesheet").map((t) => attr(t, "href"));
    const jsHrefs = new Set([
      ...tags.filter((t) => attr(t, "rel") === "preload" && attr(t, "as") === "script").map((t) => attr(t, "href")),
      ...[...html.matchAll(/<script\b[^>]*\ssrc="([^"]+\.js)"/g)].map((m) => m[1]),
    ]);
    const preloaded = tags.filter((t) => attr(t, "rel") === "preload" && attr(t, "as") === "font").map((t) => root(attr(t, "href")));
    const faces = cssHrefs.flatMap((h) => asset(root(h) + "#faces", () => fontFaces(fs.readFileSync(root(h), "utf8"), path.dirname(root(h)))));

    const htmlGz = gz(raw);
    const cssGz = cssHrefs.reduce((n, h) => n + asset(root(h) + "#gz", () => gz(fs.readFileSync(root(h)))), 0);
    const jsGz = [...jsHrefs].reduce((n, h) => n + asset(root(h) + "#gz", () => gz(fs.readFileSync(root(h)))), 0);
    const fonts = [...fontsFor(html, faces, preloaded)];
    const fontBytes = fonts.reduce((n, f) => n + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0);
    const load = htmlGz + cssGz + jsGz + fontBytes;
    rows.push({ route, type, htmlGz, fontBytes, load, fonts: fonts.map((f) => path.basename(f)) });

    const over = (what, value, limit) => {
      if (value > limit * KB) errors.push(`${route} (${type}): ${what} ${(value / KB).toFixed(0)} KB > ${limit} KB budget`);
    };
    over("gzipped HTML", htmlGz, budget.html);
    over("font bytes", fontBytes, budget.fonts);
    over("estimated first load (HTML+CSS+JS+fonts)", load, budget.load);
  }
  return { rows, errors };
}

function report(rows) {
  for (const type of Object.keys(BUDGETS)) {
    const of = rows.filter((r) => r.type === type);
    if (!of.length) continue;
    console.log(`${type} (${of.length} pages, budget html ${BUDGETS[type].html} / fonts ${BUDGETS[type].fonts} / load ${BUDGETS[type].load} KB)`);
    for (const r of [...of].sort((a, b) => b.load - a.load).slice(0, 3)) {
      console.log(`  ${r.route}  html ${(r.htmlGz / KB).toFixed(0)}  fonts ${(r.fontBytes / KB).toFixed(0)}  load ${(r.load / KB).toFixed(0)} KB`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outDir = path.resolve(args.find((a) => !a.startsWith("--")) ?? "out");
  if (!fs.existsSync(outDir)) {
    console.error(`check-budget: ${outDir} does not exist; run \`npm run build\` first`);
    process.exit(1);
  }
  const { rows, errors } = checkBuildBudget(outDir);
  if (args.includes("--report")) report(rows);
  for (const e of errors) console.error(`ERROR ${e}`);
  console.log(`check-budget: ${rows.length} page(s), ${errors.length} error(s)`);
  process.exit(errors.length ? 1 : 0);
}
