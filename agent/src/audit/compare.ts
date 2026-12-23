/**
 * Before/after comparison of two builds of the site (the base commit and the auditor's commit),
 * part of the code gate. Deterministic; it reads only the two static exports.
 *
 * Blocking (the change never reaches main):
 *   page_removed            an exported page of the base build is missing
 *   sitemap_url_removed     a sitemap URL of the base build is missing; sitemap malformed
 *   became_noindex          an indexable page became noindex in ANY robots-type meta (robots,
 *                           googlebot, other crawler names; head or body), or its robots metas
 *                           now conflict
 *   canonical_changed       a page's canonical URL(s) changed, or it has more than one
 *   hreflang_changed        a page's hreflang set changed, or one language has two targets
 *   jsonld_removed          a page lost JSON-LD blocks or @types, or a block no longer parses
 *   jsonld_identity_changed a JSON-LD sameAs, url, publisher or author value changed
 *   independence_removed    the "not affiliated with OpenAI" statement is no longer visible on a
 *                           page (or a new page lacks it); only the real error documents
 *                           (SiteScan.errorDocuments) are exempt
 *   ai_disclosure_removed   the AI-authorship disclosure, likewise
 *   affiliation_claim       a sentence the affiliation rule flags, anywhere in the rendered text,
 *                           title, metas, JSON-LD, alt text, RSS or llms.txt, that the base build
 *                           did not have
 *   affiliation_claim_in_base  the base build itself carries such a sentence (the base must be clean)
 *   robots_txt_changed      robots.txt differs
 *   x_robots_tag_changed    the server's X-Robots-Tag configuration differs
 *   feed_broken             an RSS feed is missing or does not parse
 *   words_drop / internal_links_drop   `blockDrop` (default 50%) or more of a page's words or
 *                           internal links are gone
 *   site_words_drop / site_internal_links_drop   the site-wide totals dropped by `siteDrop`
 *                           (default 15%) or more
 *   near_duplicate          two pages that were distinct became near-duplicates (estimated
 *                           Jaccard of 5-word shingles >= `nearDuplicate`)
 *   outbound_rel_changed    a sponsored/ugc qualifier was removed from an outbound link
 *   new_page_thin / new_page_orphaned / new_page_noindex   a new page with fewer than
 *                           `minWordsJudged` words, no inbound internal link, or noindex
 *   external_resource       a page loads a script, style, frame, object or image from another
 *                           origin that it did not load before (a CSP weakening by content)
 *   inline_script           an inline script that is neither JSON-LD nor one of Next's bootstrap
 *                           shapes, and was not in the base build (prepare-static.mjs would hash
 *                           it into the CSP, so it would run)
 *   script_vector           a new on* handler, javascript: URL, meta refresh/CSP (head or body) or <base>
 *   new_external_link_host  a link to a host the base build never linked to (spam/injection)
 * Report only (goes to the weekly report with the gate result):
 *   page_added, became_indexable, title_changed, h1_changed, description_changed, robots_changed,
 *   outbound_rel_changed (other rel changes, e.g. nofollow removed, sponsored added),
 *   sitemap_entry_changed (lastmod, priority, changefreq), jsonld_changed (other JSON-LD
 *   content), and drops between `reportDrop` (20%) and `blockDrop`.
 */
import { similarity, type PageFacts, type SiteScan } from "./site-scan.js";

export type CompareSeverity = "block" | "report";

export interface ComparisonItem {
  rule: string;
  severity: CompareSeverity;
  page: string | null;
  detail: string;
}

export interface Comparison {
  blocking: ComparisonItem[];
  report: ComparisonItem[];
  stats: { pagesBefore: number; pagesAfter: number; sitemapBefore: number; sitemapAfter: number; changedPages: number };
}

export interface CompareOptions {
  /** Fraction of words/internal links lost that blocks (default 0.5: half or more). */
  blockDrop: number;
  /** Fraction lost that is reported (default 0.2). */
  reportDrop: number;
  /** Pages with fewer words than this before are not judged on word count (default 80); new pages need this many. */
  minWordsJudged: number;
  /** Fraction of the site-wide words or internal links lost that blocks (default 0.15). */
  siteDrop: number;
  /** Estimated shingle similarity at which two pages are near-duplicates (default 0.9). */
  nearDuplicate: number;
}

export const DEFAULT_COMPARE: CompareOptions = { blockDrop: 0.5, reportDrop: 0.2, minWordsJudged: 80, siteDrop: 0.15, nearDuplicate: 0.9 };

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sortedEntries = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).sort();
const short = (s: string | null | undefined, n = 120) => (s ?? "(yok)").replace(/\s+/g, " ").slice(0, n);
const pct = (d: number) => `-%${Math.round(d * 100)}`;

export function compareScans(before: SiteScan, after: SiteScan, options: Partial<CompareOptions> = DEFAULT_COMPARE): Comparison {
  const opts = { ...DEFAULT_COMPARE, ...options };
  const items: ComparisonItem[] = [];
  const add = (rule: string, severity: CompareSeverity, page: string | null, detail: string) => items.push({ rule, severity, page, detail: detail.slice(0, 400) });
  const errBefore = new Set(before.errorDocuments ?? []);
  const errAfter = new Set(after.errorDocuments ?? []);

  const beforeHosts = new Set<string>();
  const beforeInline = new Set<string>();
  const beforeExternal = new Set<string>();
  const beforeClaims = new Set<string>();
  for (const f of before.pages.values()) {
    for (const h of f.externalLinkHosts) beforeHosts.add(h);
    for (const s of f.unknownInlineScripts) beforeInline.add(s);
    for (const r of f.externalResources) beforeExternal.add(r);
    for (const c of f.claims) beforeClaims.add(c);
  }
  for (const cs of Object.values(before.fileClaims ?? {})) for (const c of cs) beforeClaims.add(c);

  // The base must itself be clean: a claim already on main is the worst failure this project has.
  for (const [p, f] of before.pages) for (const c of f.claims) add("affiliation_claim_in_base", "block", p, `taban derlemesinde bağlılık iddiası: «${short(c, 200)}»`);
  for (const [p, cs] of Object.entries(before.fileClaims ?? {})) for (const c of cs) add("affiliation_claim_in_base", "block", p, `taban derlemesinde bağlılık iddiası: «${short(c, 200)}»`);

  let changedPages = 0;
  for (const [p, b] of before.pages) {
    if (errBefore.has(p) && errAfter.has(p)) continue;
    const a = after.pages.get(p);
    if (!a) {
      add("page_removed", "block", p, "taban derlemesindeki sayfa yeni derlemede yok");
      continue;
    }
    if (comparePage(p, b, a, opts, add)) changedPages++;
  }

  // New pages: the statements, and no thin, orphaned or noindex additions.
  const inbound = new Map<string, number>();
  for (const [p, a] of after.pages) {
    if (errAfter.has(p)) continue;
    for (const l of a.internalLinks) if (l !== p) inbound.set(l, (inbound.get(l) ?? 0) + 1);
  }
  for (const [p, a] of after.pages) {
    if (before.pages.has(p)) continue;
    add("page_added", "report", p, `yeni sayfa: «${short(a.title)}»`);
    if (errAfter.has(p)) continue;
    if (!a.independence) add("independence_removed", "block", p, "yeni sayfada görünür bağımsızlık beyanı yok");
    if (!a.aiDisclosure) add("ai_disclosure_removed", "block", p, "yeni sayfada görünür yapay zekâ bildirimi yok");
    if (a.words < opts.minWordsJudged) add("new_page_thin", "block", p, `yeni sayfa ince: ${a.words} kelime`);
    if (!inbound.get(p)) add("new_page_orphaned", "block", p, "yeni sayfaya hiçbir sayfa bağlantı vermiyor");
    if (a.noindex) add("new_page_noindex", "block", p, `yeni sayfa noindex: ${a.robotsMetas.join("; ")}`);
  }

  // Affiliation claims anywhere in the new build that the base did not have.
  const seenClaims = new Set<string>();
  const claim = (p: string, c: string) => {
    if (beforeClaims.has(c) || seenClaims.has(`${p}\0${c}`)) return;
    seenClaims.add(`${p}\0${c}`);
    add("affiliation_claim", "block", p, `bağlılık iddiası: «${short(c, 200)}»`);
  };
  for (const [p, a] of after.pages) for (const c of a.claims) claim(p, c);
  for (const [p, cs] of Object.entries(after.fileClaims ?? {})) for (const c of cs) claim(p, c);

  // Whole-export rules (every page of the new build, error documents included).
  const seenHosts = new Set<string>();
  for (const [p, a] of after.pages) {
    const b = before.pages.get(p);
    for (const h of a.externalLinkHosts) {
      if (!beforeHosts.has(h) && !seenHosts.has(h)) {
        seenHosts.add(h);
        add("new_external_link_host", "block", p, `taban derlemesinin hiç bağlantı vermediği ${h} alan adına bağlantı veriyor`);
      }
    }
    for (const r of a.externalResources) if (!beforeExternal.has(r) && !(b?.externalResources.includes(r) ?? false)) add("external_resource", "block", p, r);
    for (const s of a.unknownInlineScripts) if (!beforeInline.has(s)) add("inline_script", "block", p, `satır içi betik: «${short(s, 100)}»`);
    for (const v of a.scriptVectors) if (!(b?.scriptVectors.includes(v) ?? false)) add("script_vector", "block", p, v);
  }

  // Site-wide totals over the pages of the base build (a drop spread thin over every page).
  let wordsB = 0;
  let wordsA = 0;
  let linksB = 0;
  let linksA = 0;
  for (const [p, b] of before.pages) {
    if (errBefore.has(p)) continue;
    const a = after.pages.get(p);
    wordsB += b.words;
    linksB += b.internalLinks.length;
    wordsA += a?.words ?? 0;
    linksA += a?.internalLinks.length ?? 0;
  }
  const siteWords = wordsB > 0 ? (wordsB - wordsA) / wordsB : 0;
  const siteLinks = linksB > 0 ? (linksB - linksA) / linksB : 0;
  if (siteWords >= opts.siteDrop) add("site_words_drop", "block", null, `sitedeki toplam kelime ${wordsB} -> ${wordsA} (${pct(siteWords)})`);
  if (siteLinks >= opts.siteDrop) add("site_internal_links_drop", "block", null, `sitedeki toplam iç bağlantı ${linksB} -> ${linksA} (${pct(siteLinks)})`);

  // Near-duplicates: a pair that was distinct (or new) and is now nearly the same text.
  const candidates = [...after.pages.entries()].filter(([p, a]) => !errAfter.has(p) && a.shingles.length > 0);
  const changed = new Set(candidates.filter(([p, a]) => !same((before.pages.get(p)?.shingles ?? []).map(String), a.shingles.map(String))).map(([p]) => p));
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const [p, a] = candidates[i]!;
      const [q, c] = candidates[j]!;
      if (!changed.has(p) && !changed.has(q)) continue;
      const now = similarity(a.shingles, c.shingles);
      if (now < opts.nearDuplicate) continue;
      const bp = before.pages.get(p);
      const bq = before.pages.get(q);
      const was = bp && bq ? similarity(bp.shingles, bq.shingles) : 0;
      if (was < opts.nearDuplicate) add("near_duplicate", "block", p, `${p} ve ${q} neredeyse aynı metin (benzerlik %${Math.round(now * 100)}, önce %${Math.round(was * 100)})`);
    }
  }

  // Site files.
  if ((before.robotsTxt ?? "") !== (after.robotsTxt ?? "")) add("robots_txt_changed", "block", "/robots.txt", "robots.txt taban derlemesindekinden farklı");
  if (!same(before.xRobotsTag ?? [], after.xRobotsTag ?? [])) add("x_robots_tag_changed", "block", null, `X-Robots-Tag yapılandırması değişti: ${(after.xRobotsTag ?? []).join(" | ")}`);
  if (after.sitemapError) add("sitemap_url_removed", "block", "/sitemap.xml", `site haritası: «${after.sitemapError}»`);
  const afterLocs = new Set(after.sitemapUrls);
  const lost = before.sitemapUrls.filter((u) => !afterLocs.has(u));
  for (const u of lost.slice(0, 50)) add("sitemap_url_removed", "block", "/sitemap.xml", `artık site haritasında yok: ${u}`);
  const entryOf = (list: readonly string[] | undefined) => new Map((list ?? []).map((e) => [e.slice(0, e.indexOf(" ")), e.slice(e.indexOf(" ") + 1)]));
  const eb = entryOf(before.sitemapEntries);
  const ea = entryOf(after.sitemapEntries);
  let entryChanges = 0;
  for (const [loc, meta] of ea) {
    const old = eb.get(loc);
    if (old !== undefined && old !== meta && entryChanges++ < 20) add("sitemap_entry_changed", "report", "/sitemap.xml", `${loc}: ${old} -> ${meta}`);
  }
  for (const f of before.feeds) {
    const g = after.feeds.find((x) => x.path === f.path);
    if (!g || !g.ok) add("feed_broken", "block", f.path, g ? `akış ayrıştırılamıyor: «${g.error}»` : "akış yok");
  }

  return {
    blocking: items.filter((i) => i.severity === "block"),
    report: items.filter((i) => i.severity === "report"),
    stats: { pagesBefore: before.pages.size, pagesAfter: after.pages.size, sitemapBefore: before.sitemapUrls.length, sitemapAfter: after.sitemapUrls.length, changedPages },
  };
}

/** Outbound link -> rel tokens. */
const relsOf = (f: PageFacts) =>
  new Map(
    f.outboundRels.map((r) => {
      const [url, ...tokens] = r.split(" ");
      return [url!, new Set(tokens)] as const;
    }),
  );

function comparePage(p: string, b: PageFacts, a: PageFacts, opts: CompareOptions, add: (rule: string, s: CompareSeverity, page: string | null, d: string) => void): boolean {
  let changed = false;
  const flag = (rule: string, sev: CompareSeverity, page: string | null, detail: string) => {
    changed = true;
    add(rule, sev, page, detail);
  };
  const robotsB = b.robotsMetas.join("; ") || "(yok)";
  const robotsA = a.robotsMetas.join("; ") || "(yok)";
  if (!b.noindex && a.noindex) flag("became_noindex", "block", p, `robots önce «${short(robotsB)}», şimdi «${short(robotsA)}»`);
  else if (!b.robotsConflict && a.robotsConflict) flag("became_noindex", "block", p, `çelişen robots meta etiketleri: «${short(robotsA, 200)}»`);
  else if (robotsB !== robotsA) flag(b.noindex && !a.noindex ? "became_indexable" : "robots_changed", "report", p, `robots önce «${short(robotsB)}», şimdi «${short(robotsA)}»`);
  if (!same(b.canonicals, a.canonicals)) flag("canonical_changed", "block", p, `${short(b.canonicals.join(" "))} -> ${short(a.canonicals.join(" "))}`);
  else if (a.canonicals.length > 1 && b.canonicals.length <= 1) flag("canonical_changed", "block", p, `${a.canonicals.length} canonical bağlantısı`);
  if (!same(sortedEntries(b.hreflang), sortedEntries(a.hreflang)) || (!b.hreflangConflict && a.hreflangConflict)) flag("hreflang_changed", "block", p, `${sortedEntries(b.hreflang).join(" ")} -> ${sortedEntries(a.hreflang).join(" ")}${a.hreflangConflict ? " (aynı dil için iki hedef)" : ""}`);
  const lostTypes = b.jsonLdTypes.filter((t) => !a.jsonLdTypes.includes(t));
  if (a.jsonLdValid < b.jsonLdValid || lostTypes.length > 0 || a.jsonLdValid < a.jsonLdBlocks) {
    flag("jsonld_removed", "block", p, `geçerli JSON-LD blokları ${b.jsonLdValid} -> ${a.jsonLdValid} (toplam ${a.jsonLdBlocks})${lostTypes.length ? `; kaybolan @type: ${lostTypes.join(", ")}` : ""}`);
  }
  if (!same(b.jsonLdIdentity, a.jsonLdIdentity)) {
    const gone = b.jsonLdIdentity.filter((x) => !a.jsonLdIdentity.includes(x));
    const added = a.jsonLdIdentity.filter((x) => !b.jsonLdIdentity.includes(x));
    flag("jsonld_identity_changed", "block", p, `JSON-LD kimlik alanları (sameAs/url/publisher/author) değişti: -${short(gone.join(", "), 180)} +${short(added.join(", "), 180)}`);
  } else if (b.jsonLdHash !== a.jsonLdHash) flag("jsonld_changed", "report", p, "JSON-LD içeriği değişti");
  if (b.independence && !a.independence) flag("independence_removed", "block", p, "bağımsızlık beyanı artık görünmüyor");
  if (b.aiDisclosure && !a.aiDisclosure) flag("ai_disclosure_removed", "block", p, "yapay zekâ bildirimi artık görünmüyor");
  if ((b.title ?? "") !== (a.title ?? "")) flag("title_changed", "report", p, `«${short(b.title)}» -> «${short(a.title)}»`);
  if (!same(b.h1, a.h1)) flag("h1_changed", "report", p, `«${short(b.h1.join(" | "))}» -> «${short(a.h1.join(" | "))}»`);
  if ((b.description ?? "") !== (a.description ?? "")) flag("description_changed", "report", p, `«${short(b.description, 80)}» -> «${short(a.description, 80)}»`);
  const rb = relsOf(b);
  for (const [url, ra] of relsOf(a)) {
    const old = rb.get(url);
    if (!old) continue;
    const removed = [...old].filter((t) => !ra.has(t));
    const addedRel = [...ra].filter((t) => !old.has(t));
    if (!removed.length && !addedRel.length) continue;
    const meaning = removed.some((t) => t === "sponsored" || t === "ugc");
    flag("outbound_rel_changed", meaning ? "block" : "report", p, `${short(url, 120)}: rel ${removed.length ? `-${removed.join(",")}` : ""}${addedRel.length ? ` +${addedRel.join(",")}` : ""}`);
  }
  const drop = (x: number, y: number) => (x > 0 ? (x - y) / x : 0);
  if (b.words >= opts.minWordsJudged) {
    const d = drop(b.words, a.words);
    if (d >= opts.blockDrop) flag("words_drop", "block", p, `kelime ${b.words} -> ${a.words} (${pct(d)})`);
    else if (d > opts.reportDrop) flag("words_drop", "report", p, `kelime ${b.words} -> ${a.words} (${pct(d)})`);
  }
  const dl = drop(b.internalLinks.length, a.internalLinks.length);
  if (b.internalLinks.length >= 3 && dl >= opts.blockDrop) flag("internal_links_drop", "block", p, `iç bağlantılar ${b.internalLinks.length} -> ${a.internalLinks.length}`);
  else if (b.internalLinks.length >= 3 && dl > opts.reportDrop) flag("internal_links_drop", "report", p, `iç bağlantılar ${b.internalLinks.length} -> ${a.internalLinks.length}`);
  return changed;
}
