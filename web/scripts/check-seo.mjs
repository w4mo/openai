// SEO file checks over the exported site (no dependencies); run by check-html.mjs.
//
//   sitemap.xml  exists, well-formed, every <loc> maps to out/**/index.html,
//                every exported indexable HTML page is listed exactly once,
//                hreflang alternates are reciprocal and self-consistent, and
//                agree with the HTML: across the whole export, each page's
//                robots noindex, canonical and hreflang set must match its
//                sitemap entry (listed iff indexable, <loc> = canonical,
//                alternates = the page's hreflang links)
//   robots.txt   exists, has an absolute Sitemap: line
//   feed.xml, tr/feed.xml   RSS exists, well-formed, item links exist in out/
//   llms.txt, tr/llms.txt   exist, every link resolves to a file in out/
import fs from "node:fs";
import path from "node:path";

/** Minimal XML well-formedness check: balanced tags, legal entities, one root. Returns an error string or null. */
export function wellFormedError(xml) {
  const src = xml.replace(/^﻿/, "").replace(/<\?xml[\s\S]*?\?>/, "").replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  let roots = 0;
  let last = 0;
  const check = (text) => {
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text)) return "bad entity";
    if (text.includes("<")) return "stray <";
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) return "illegal control character";
    return null;
  };
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(src))) {
    const between = src.slice(last, m.index);
    const bad = check(between);
    if (bad) return `${bad} near offset ${m.index}`;
    if (stack.length === 0 && between.trim()) return "text outside the root element";
    last = re.lastIndex;
    const [, close, name, attrs, selfClose] = m;
    if (attrs.includes("&") && check(attrs.replace(/"[^"]*"|'[^']*'/g, (v) => v.replace(/<[^>]*>/g, "")))?.includes("entity"))
      return `bad entity in attributes of <${name}>`;
    if (close) {
      if (stack.pop() !== name) return `mismatched </${name}>`;
    } else {
      if (stack.length === 0 && ++roots > 1) return "more than one root element";
      if (!selfClose) stack.push(name);
    }
  }
  if (src.slice(last).trim()) return "trailing content after the last tag";
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  return roots === 1 ? null : "no root element";
}

const decode = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");

export function checkSeoFiles(outDir, htmlFiles) {
  const errs = [];
  let pagesCompared = 0;
  const err = (file, msg) => errs.push(`${file}: ${msg}`);
  const read = (rel) => {
    const abs = path.join(outDir, rel);
    if (!fs.existsSync(abs)) {
      err(rel, "missing");
      return null;
    }
    return fs.readFileSync(abs, "utf8");
  };
  const fileFor = (urlPath) => {
    const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
    const cands = urlPath.endsWith("/") || rel === "" ? [path.join(rel, "index.html")] : [rel, path.join(rel, "index.html")];
    return cands.find((c) => fs.existsSync(path.join(outDir, c)) && fs.statSync(path.join(outDir, c)).isFile());
  };

  // robots.txt
  const robots = read("robots.txt");
  let origin = null;
  if (robots !== null) {
    const m = robots.match(/^Sitemap:\s*(https?:\/\/\S+?)\/sitemap\.xml\s*$/m);
    if (!m) err("robots.txt", "no absolute `Sitemap: https://.../sitemap.xml` line");
    else origin = m[1];
    if (!/^User-agent:\s*\*\s*$/m.test(robots)) err("robots.txt", "no `User-agent: *` group");
  }
  const toPath = (url, file) => {
    if (origin && url.startsWith(origin + "/")) return url.slice(origin.length);
    if (!origin && /^https?:\/\//.test(url)) return new URL(url).pathname;
    err(file, `URL is not on the site origin: ${url}`);
    return null;
  };

  // sitemap.xml
  // /sitemap.xml is a <urlset>, or a <sitemapindex> once the site passes 50,000 URLs; with an index
  // every chunk is validated on its own and the entries of all chunks are checked together
  // (hreflang reciprocity and HTML parity hold across chunks).
  let sitemap = read("sitemap.xml");
  let sitemapBad = sitemap === null ? null : wellFormedError(sitemap);
  if (sitemap !== null && !sitemapBad && /<sitemapindex[\s>]/.test(sitemap)) {
    const parts = [];
    for (const m of sitemap.matchAll(/<sitemap>[\s\S]*?<loc>([\s\S]*?)<\/loc>[\s\S]*?<\/sitemap>/g)) {
      const loc = decode(m[1].trim());
      const rel = origin && loc.startsWith(origin + "/") ? loc.slice(origin.length + 1) : null;
      if (!rel) {
        err("sitemap.xml", `index entry is not on the site origin: ${loc}`);
        continue;
      }
      const chunk = read(rel);
      if (chunk === null) continue;
      const why = wellFormedError(chunk);
      if (why) err(rel, `not well-formed: ${why}`);
      else if (!/<urlset[\s>]/.test(chunk)) err(rel, "a sitemap index entry must point at a <urlset>");
      else if ((chunk.match(/<url>/g) ?? []).length > 50_000) err(rel, "more than 50,000 URLs in one sitemap file");
      else if (Buffer.byteLength(chunk) > 50 * 1024 * 1024) err(rel, "sitemap file over 50 MB");
      parts.push(chunk);
    }
    if (parts.length === 0) err("sitemap.xml", "sitemap index lists no readable sitemap");
    sitemap = parts.join("\n");
    sitemapBad = null;
  }
  if (sitemap !== null) {
    const bad = sitemapBad;
    if (bad) err("sitemap.xml", `not well-formed: ${bad}`);
    else {
      const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => {
        const body = m[1];
        const loc = decode(body.match(/<loc>([\s\S]*?)<\/loc>/)?.[1] ?? "");
        const alts = [...body.matchAll(/<xhtml:link\b([^>]*)\/>/g)].map((a) => ({
          hreflang: a[1].match(/hreflang="([^"]*)"/)?.[1],
          href: decode(a[1].match(/href="([^"]*)"/)?.[1] ?? ""),
        }));
        return { loc, alts };
      });
      const byLoc = new Map();
      for (const e of entries) {
        if (byLoc.has(e.loc)) err("sitemap.xml", `duplicate <loc> ${e.loc}`);
        byLoc.set(e.loc, e);
        const p = toPath(e.loc, "sitemap.xml");
        if (p === null) continue;
        if (!p.endsWith("/")) err("sitemap.xml", `<loc> without trailing slash: ${e.loc}`);
        if (!fileFor(p)) err("sitemap.xml", `<loc> has no exported page: ${e.loc}`);
        if (/404/.test(p)) err("sitemap.xml", `must not list ${e.loc}`);
      }
      // reciprocity
      for (const e of entries) {
        if (e.alts.length === 0) continue;
        const self = e.alts.find((a) => a.href === e.loc);
        if (!self) err("sitemap.xml", `${e.loc}: alternates do not include the page itself`);
        for (const a of e.alts) {
          const target = byLoc.get(a.href);
          if (!target) err("sitemap.xml", `${e.loc}: alternate ${a.hreflang} ${a.href} is not a sitemap entry`);
          else if (!target.alts.some((b) => b.hreflang === a.hreflang && b.href === a.href))
            err("sitemap.xml", `${e.loc}: alternate ${a.hreflang} ${a.href} is not reciprocated`);
        }
        // Same rule as the HTML (views/shared/metadata.ts `hreflangs`): x-default
        // exactly when an English version is listed, and equal to it.
        const en = e.alts.find((a) => a.hreflang === "en");
        const xd = e.alts.find((a) => a.hreflang === "x-default");
        if (Boolean(en) !== Boolean(xd) || (en && en.href !== xd.href))
          err("sitemap.xml", `${e.loc}: x-default must be present exactly when an en alternate is, and equal it`);
      }
      // Every exported page against its sitemap entry: indexable pages are
      // listed under their canonical with exactly their HTML hreflang set;
      // noindex pages are not listed.
      const listed = new Set(entries.map((e) => toPath(e.loc, "sitemap.xml")).filter(Boolean));
      const attrOf = (tag, name) => {
        const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"));
        return m ? decode(m[1]) : null;
      };
      const fmt = (alts) => alts.map((a) => `${a.hreflang}=${a.href}`).sort().join(" ") || "(none)";
      for (const file of htmlFiles) {
        const rel = path.relative(outDir, file).split(path.sep).join("/");
        if (/^(?:tr\/)?404(?:\.html|\/index\.html)$/.test(rel) || rel.startsWith("_not-found/") || rel.startsWith("_next/")) continue;
        const html = fs.readFileSync(file, "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
        const url = "/" + rel.replace(/index\.html$/, "");
        const metas = [...html.matchAll(/<meta\s[^>]*>/g)].map((m) => m[0]);
        const links = [...html.matchAll(/<link\s[^>]*>/g)].map((m) => m[0]);
        const noindex = metas.some((t) => attrOf(t, "name") === "robots" && /\bnoindex\b/.test(attrOf(t, "content") ?? ""));
        if (noindex) {
          if (listed.has(url)) err("sitemap.xml", `${url} is noindex in its HTML but listed in the sitemap`);
          continue;
        }
        if (!listed.has(url)) {
          err("sitemap.xml", `indexable page missing from the sitemap: ${url} (add noindex or list it)`);
          continue;
        }
        const canonical = links.filter((t) => attrOf(t, "rel") === "canonical").map((t) => attrOf(t, "href"))[0];
        const entry = canonical ? byLoc.get(canonical) : undefined;
        if (!entry || toPath(entry.loc, "sitemap.xml") !== url) {
          err("sitemap.xml", `${url}: HTML canonical ${canonical ?? "(none)"} is not this page's sitemap <loc>`);
          continue;
        }
        const htmlAlts = links
          .filter((t) => attrOf(t, "rel") === "alternate" && attrOf(t, "hreflang") !== null)
          .map((t) => ({ hreflang: attrOf(t, "hreflang"), href: attrOf(t, "href") }));
        if (fmt(htmlAlts) !== fmt(entry.alts))
          err("sitemap.xml", `${url}: HTML hreflang [${fmt(htmlAlts)}] differs from the sitemap alternates [${fmt(entry.alts)}]`);
        else pagesCompared++;
      }
    }
  }

  // feeds
  for (const rel of ["feed.xml", "tr/feed.xml"]) {
    const xml = read(rel);
    if (xml === null) continue;
    const bad = wellFormedError(xml);
    if (bad) {
      err(rel, `not well-formed: ${bad}`);
      continue;
    }
    if (!/<rss\s[^>]*version="2\.0"/.test(xml)) err(rel, "not RSS 2.0");
    const lang = rel.startsWith("tr/") ? "tr" : "en";
    if (!new RegExp(`<language>${lang}</language>`).test(xml)) err(rel, `<language> is not ${lang}`);
    if (!/<atom:link\s[^>]*rel="self"/.test(xml)) err(rel, "no atom:link rel=self");
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
    if (items.length > 30) err(rel, `${items.length} items (max 30)`);
    for (const item of items) {
      const link = decode(item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "");
      const p = toPath(link, rel);
      if (p && !fileFor(p)) err(rel, `item link has no exported page: ${link}`);
      for (const tag of ["title", "guid", "pubDate", "description"])
        if (!new RegExp(`<${tag}[ >]`).test(item)) err(rel, `item without <${tag}>: ${link}`);
    }
  }

  // llms.txt
  for (const rel of ["llms.txt", "tr/llms.txt"]) {
    const txt = read(rel);
    if (txt === null) continue;
    if (!/^# \S/.test(txt)) err(rel, "must start with an H1");
    if (!/^> \S/m.test(txt)) err(rel, "no blockquote summary");
    for (const m of txt.matchAll(/\]\((\S+?)\)/g)) {
      const p = toPath(m[1], rel);
      if (p === null) continue;
      const rf = decodeURIComponent(p).replace(/^\/+/, "");
      const ok = p.endsWith("/") ? fileFor(p) : fs.existsSync(path.join(outDir, rf));
      if (!ok) err(rel, `link does not resolve to a file in out/: ${m[1]}`);
    }
  }
  return { errors: errs, pagesCompared };
}
