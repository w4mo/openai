/**
 * Deterministic audit findings: made from the checker outputs of the baseline build (content
 * gate JSON, check:html, the link report), the scan of the built site, the content files'
 * dates (hub and post freshness) and, when available, the stored search data. No model is
 * involved; the model's own findings (model-io.ts) are added after its run.
 *
 * Content-class findings (thin pages, stale hubs, gate warnings in posts) are never fixed by
 * the auditor: they are marked `routed_to_content` and go to the report (and to the content
 * pipeline as hub refreshes / updates), because content changes need the verifier.
 *
 * Titles and evidence are written in Turkish: they go into the Turkish weekly report. Keys and
 * categories stay English (stable identifiers; the report translates categories). Text that
 * comes from a tool or a page (a checker message, a page title) is quoted as «original text».
 */
import fs from "node:fs";
import path from "node:path";
import { sitePathOfUrl, type SearchSnapshot } from "./search-data.js";
import { isErrorDocument, type SiteScan } from "./site-scan.js";
import type { NewFinding, Priority } from "./store.js";

export interface FindingOptions {
  thinWords: number;
  titleMax: number;
  titleMin: number;
  descriptionMin: number;
  descriptionMax: number;
  hubMaxAgeDays: number;
  postMaxAgeDays: number;
  /** Search data: a page with at least this many impressions and a CTR below lowCtr. */
  minImpressions: number;
  lowCtr: number;
}

export const DEFAULT_FINDING_OPTIONS: FindingOptions = {
  thinWords: 300,
  titleMax: 60,
  titleMin: 20,
  descriptionMin: 70,
  descriptionMax: 160,
  hubMaxAgeDays: 30,
  postMaxAgeDays: 180,
  minImpressions: 100,
  lowCtr: 0.01,
};

const ORDER: Record<Priority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export function sortFindings<T extends Pick<NewFinding, "priority" | "fixable" | "key">>(fs_: readonly T[]): T[] {
  return [...fs_].sort((a, b) => ORDER[a.priority] - ORDER[b.priority] || Number(b.fixable) - Number(a.fixable) || a.key.localeCompare(b.key));
}

const finding = (f: Omit<NewFinding, "status" | "detail"> & { detail?: string; status?: NewFinding["status"] }): NewFinding => ({
  detail: "",
  status: f.fixable ? "open" : "routed_to_content",
  ...f,
  title: f.title.slice(0, 200),
  evidence: f.evidence.map((e) => e.slice(0, 400)).slice(0, 12),
  pages: f.pages.slice(0, 30),
});

/** «text» with the guillemets of the text itself removed (a quote of original, untranslated text). */
export const quote = (s: string): string => `«${s.replace(/[«»]/g, "")}»`;

/** Content gate JSON (web/src/lib/content/quality/report.ts JsonReport). */
export function contentGateFindings(json: string | null): NewFinding[] {
  if (!json) return [];
  let report: { issues?: Array<{ ruleId?: string; severity?: string; file?: string; line?: number; message?: string; hint?: string }> };
  try {
    report = JSON.parse(json.slice(json.indexOf("{"))) as typeof report;
  } catch {
    return [finding({ key: "content_gate:unparsable", source: "content_gate", category: "content-gate", priority: "P1", title: "content:check çıktısı ayrıştırılamadı", evidence: [`özgün çıktı: ${quote(json.slice(0, 300))}`], pages: [], fixable: false })];
  }
  const byRule = new Map<string, typeof report.issues>();
  for (const i of report.issues ?? []) {
    const k = `${i.severity ?? "warning"}:${i.ruleId ?? "unknown"}`;
    byRule.set(k, [...(byRule.get(k) ?? []), i]);
  }
  return [...byRule.entries()].map(([k, issues]) => {
    const [severity, rule] = k.split(":", 2) as [string, string];
    return finding({
      key: `content_gate:${rule}`,
      source: "content_gate",
      category: "content-gate",
      priority: severity === "error" ? "P0" : "P3",
      title: `İçerik kapısı ${severity === "error" ? "hatası" : "uyarısı"}: ${rule} kuralı (${issues!.length} sorun)`,
      evidence: issues!.slice(0, 6).map((i) => `${(i.file ?? "").replace(/^(\.\.\/)+/, "")}:${i.line ?? "?"} ${quote(i.message ?? "")}`),
      pages: [],
      fixable: false,
    });
  });
}

/** check:html output: "  ERROR ..." and "  warn ..." lines under "/path (" headers. */
export function checkHtmlFindings(out: string | null): NewFinding[] {
  if (!out) return [];
  const found = new Map<string, { level: "ERROR" | "warn"; msg: string; pages: string[] }>();
  let page: string | null = null;
  for (const line of out.split("\n")) {
    const p = /^(\/\S*)\s+\(/.exec(line);
    if (p) page = p[1]!;
    const m = /^\s+(ERROR|warn)\s+(.*)$/.exec(line);
    if (!m) continue;
    const msg = m[2]!.replace(/\d+/g, "N").slice(0, 120);
    const k = `${m[1]}:${msg}`;
    const cur = found.get(k) ?? { level: m[1] as "ERROR" | "warn", msg: m[2]!, pages: [] };
    if (page) cur.pages.push(page);
    found.set(k, cur);
  }
  return [...found.entries()].map(([k, v]) =>
    finding({
      key: `check_html:${k}`,
      source: "checker",
      category: "html-checks",
      priority: v.level === "ERROR" ? "P0" : "P2",
      title: `check:html ${v.level === "ERROR" ? "hatası" : "uyarısı"} (${v.pages.length} sayfa)`,
      evidence: [`denetleyici iletisi (özgün metin): ${quote(v.msg)}`],
      pages: v.pages,
      fixable: true,
    }),
  );
}

/** List pages (blog, models, comparisons, topics indexes and their pagination): never "thin" content. */
export const isListPage = (p: string): boolean => /^\/(?:tr\/)?(?:blog|models|compare|topics)?\/?$/.test(p) || /\/page\/\d+\/$/.test(p);
/** An article: /blog/<slug>/ or /tr/blog/<slug>/. */
export const isPostPage = (p: string): boolean => /^\/(?:tr\/)?blog\/[^/]+\/$/.test(p) && !/\/page\/\d+\/$/.test(p);

/** Findings from the scan of the built site. */
export function siteScanFindings(scan: SiteScan, opts: FindingOptions = DEFAULT_FINDING_OPTIONS): NewFinding[] {
  const out: NewFinding[] = [];
  const indexable = [...scan.pages.values()].filter((p) => !p.noindex && !isErrorDocument(p.path));
  const inbound = new Map<string, number>();
  for (const p of indexable) for (const l of p.internalLinks) if (l !== p.path) inbound.set(l, (inbound.get(l) ?? 0) + 1);
  const group = (key: string, base: Omit<NewFinding, "pages" | "evidence" | "status" | "key" | "detail">, items: Array<{ page: string; evidence: string }>) => {
    if (items.length === 0) return;
    out.push(finding({ ...base, key, pages: items.map((i) => i.page), evidence: items.map((i) => `${i.page}: ${i.evidence}`) }));
  };
  const isPost = isPostPage;
  const isList = isListPage;
  const chars = (s: string | null) => `${(s ?? "").length} karakter`;

  group("site_scan:thin", { source: "site_scan", category: "thin-content", priority: "P2", title: `Dizine açık ince sayfalar (${opts.thinWords} kelimeden az)`, fixable: false }, indexable.filter((p) => p.words < opts.thinWords && !isList(p.path)).map((p) => ({ page: p.path, evidence: `${p.words} kelime` })));
  group("site_scan:title_long", { source: "site_scan", category: "titles", priority: "P2", title: `${opts.titleMax} karakterden uzun başlıklar`, fixable: true }, indexable.filter((p) => (p.title ?? "").length > opts.titleMax && !isPost(p.path)).map((p) => ({ page: p.path, evidence: `${chars(p.title)}: ${quote(p.title ?? "")}` })));
  group("site_scan:title_long_post", { source: "site_scan", category: "titles", priority: "P3", title: `${opts.titleMax} karakterden uzun yazı başlıkları (içerik)`, fixable: false }, indexable.filter((p) => (p.title ?? "").length > opts.titleMax && isPost(p.path)).map((p) => ({ page: p.path, evidence: `${chars(p.title)}: ${quote(p.title ?? "")}` })));
  group("site_scan:title_short", { source: "site_scan", category: "titles", priority: "P2", title: `${opts.titleMin} karakterden kısa başlıklar`, fixable: true }, indexable.filter((p) => (p.title ?? "").length < opts.titleMin).map((p) => ({ page: p.path, evidence: quote(p.title ?? "") })));
  group("site_scan:description", { source: "site_scan", category: "descriptions", priority: "P3", title: `${opts.descriptionMin}-${opts.descriptionMax} karakter aralığı dışındaki meta açıklamalar`, fixable: true }, indexable.filter((p) => { const n = (p.description ?? "").length; return n < opts.descriptionMin || n > opts.descriptionMax; }).map((p) => ({ page: p.path, evidence: chars(p.description) })));
  group("site_scan:h1", { source: "site_scan", category: "headings", priority: "P1", title: "Tam olarak bir h1 başlığı olmayan sayfalar", fixable: true }, indexable.filter((p) => p.h1.length !== 1).map((p) => ({ page: p.path, evidence: `${p.h1.length} adet h1` })));
  group("site_scan:jsonld", { source: "site_scan", category: "structured-data", priority: "P1", title: "Geçerli JSON-LD verisi olmayan dizine açık sayfalar", fixable: true }, indexable.filter((p) => p.jsonLdValid === 0 || p.jsonLdValid < p.jsonLdBlocks).map((p) => ({ page: p.path, evidence: `${p.jsonLdBlocks} JSON-LD bloğundan ${p.jsonLdValid} tanesi geçerli` })));
  group("site_scan:statements", { source: "site_scan", category: "disclosures", priority: "P0", title: "Bağımsızlık beyanı ya da yapay zekâ bildirimi eksik sayfalar", fixable: true }, [...scan.pages.values()].filter((p) => !isErrorDocument(p.path) && (!p.independence || !p.aiDisclosure)).map((p) => ({ page: p.path, evidence: `bağımsızlık beyanı ${p.independence ? "var" : "yok"}, yapay zekâ bildirimi ${p.aiDisclosure ? "var" : "yok"}` })));
  group("site_scan:inbound", { source: "site_scan", category: "internal-linking", priority: "P2", title: "Siteden 2'den az iç bağlantı alan dizine açık sayfalar", fixable: true }, indexable.filter((p) => (inbound.get(p.path) ?? 0) < 2 && p.path !== "/" && p.path !== "/tr/").map((p) => ({ page: p.path, evidence: `${inbound.get(p.path) ?? 0} gelen iç bağlantı` })));
  group("site_scan:noindex", { source: "site_scan", category: "indexing", priority: "P3", title: "noindex ile sunulan sayfalar (ince model sayfaları için bilinçli)", fixable: false }, [...scan.pages.values()].filter((p) => p.noindex && !isErrorDocument(p.path)).map((p) => ({ page: p.path, evidence: `robots: ${quote(p.robots ?? "")}` })));
  if (scan.sitemapError) out.push(finding({ key: "site_scan:sitemap", source: "site_scan", category: "sitemap", priority: "P0", title: "sitemap.xml eksik ya da bozuk", evidence: [`tarama iletisi (özgün metin): ${quote(scan.sitemapError)}`], pages: ["/sitemap.xml"], fixable: true }));
  for (const f of scan.feeds.filter((x) => !x.ok)) out.push(finding({ key: `site_scan:feed:${f.path}`, source: "site_scan", category: "feeds", priority: "P1", title: `${f.path} ayrıştırılamıyor`, evidence: [`tarama iletisi (özgün metin): ${quote(f.error ?? "")}`], pages: [f.path], fixable: true }));
  return out;
}

const frontmatterDate = (text: string, field: string): string | null => {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!fm) return null;
  const m = new RegExp(`^${field}:\\s*["']?(\\d{4}-\\d{2}-\\d{2})`, "m").exec(fm[1]!);
  return m ? m[1]! : null;
};

/** Hub overviews and posts not updated for too long (content freshness), from the repo files. */
export function freshnessFindings(repoRoot: string, today: Date, opts: FindingOptions = DEFAULT_FINDING_OPTIONS): NewFinding[] {
  const days = (iso: string) => Math.floor((today.getTime() - new Date(`${iso}T00:00:00Z`).getTime()) / 86_400_000);
  const scan = (dir: string, field: string, maxAge: number) => {
    const items: Array<{ page: string; evidence: string }> = [];
    for (const lang of ["en", "tr"]) {
      const d = path.join(repoRoot, dir, lang);
      let files: string[];
      try {
        files = fs.readdirSync(d).filter((f) => f.endsWith(".mdx"));
      } catch {
        continue;
      }
      for (const f of files) {
        let text: string;
        try {
          text = fs.readFileSync(path.join(d, f), "utf8");
        } catch {
          continue;
        }
        const date = frontmatterDate(text, field) ?? frontmatterDate(text, "publishedAt");
        if (date && days(date) > maxAge) items.push({ page: `${dir}/${lang}/${f}`, evidence: `${field} ${date} (${days(date)} gün önce)` });
      }
    }
    return items;
  };
  const out: NewFinding[] = [];
  const hubs = scan("content/hubs", "updatedAt", opts.hubMaxAgeDays);
  if (hubs.length) out.push(finding({ key: "freshness:hubs", source: "site_scan", category: "hub-freshness", priority: "P2", title: `${opts.hubMaxAgeDays} günden eski şirket merkez sayfası özetleri`, evidence: hubs.map((h) => `${h.page}: ${h.evidence}`), pages: hubs.map((h) => h.page), fixable: false }));
  const posts = scan("content/posts", "updatedAt", opts.postMaxAgeDays);
  if (posts.length) out.push(finding({ key: "freshness:posts", source: "site_scan", category: "stale-content", priority: "P3", title: `${opts.postMaxAgeDays} gündür güncellenmeyen yazılar`, evidence: posts.map((h) => `${h.page}: ${h.evidence}`), pages: posts.map((h) => h.page), fixable: false }));
  return out;
}

/**
 * Search data findings from the stored snapshot (already sanitised): pages with many
 * impressions and few clicks, the target query's position per country, and stored URL
 * Inspection results that are not PASS. Query strings and URLs stay data: quoted, bounded.
 */
export function searchFindings(snap: SearchSnapshot | null, opts: FindingOptions = DEFAULT_FINDING_OPTIONS, origin = "https://openai.com.tr"): NewFinding[] {
  if (!snap) return [];
  const out: NewFinding[] = [];
  const page = (url: string) => sitePathOfUrl(url, origin) ?? url;
  const window = snap.from && snap.to ? `${snap.from} – ${snap.to}` : "kayıtlı dönem";
  const low = snap.pages.filter((p) => p.impressions >= opts.minImpressions && p.ctr < opts.lowCtr);
  if (low.length) {
    out.push(
      finding({
        key: "search:low_ctr",
        source: "search",
        category: "search-ctr",
        priority: "P2",
        title: `${opts.minImpressions}+ gösterim alan ama tıklama oranı %${(opts.lowCtr * 100).toLocaleString("tr-TR")} altında kalan sayfalar`,
        evidence: low.map((p) => `${page(p.page)}: ${window} döneminde ${p.impressions} gösterim, ${p.clicks} tıklama, ortalama sıra ${p.position.toFixed(1)}`),
        pages: low.map((p) => page(p.page)),
        fixable: true,
      }),
    );
  }
  if (snap.target.length) {
    out.push(
      finding({
        key: "search:target_query",
        source: "search",
        category: "target-query",
        priority: "P3",
        title: "Hedef sorgudaki konum (ülkelere göre)",
        evidence: snap.target.map((r) => `${r.country || "?"} ${quote(r.query)}: ortalama sıra ${r.position.toFixed(1)}, ${r.impressions} gösterim, ${r.clicks} tıklama (${window})`),
        pages: [],
        fixable: false,
        status: "reported",
      }),
    );
  }
  const notIndexed = snap.index.filter((r) => r.verdict.toUpperCase() !== "PASS");
  if (notIndexed.length) {
    out.push(
      finding({
        key: "search:index_status",
        source: "search",
        category: "indexing",
        priority: "P1",
        title: `Dizine girmemiş ya da sorunlu URL'ler (URL denetimi: ${notIndexed.length}/${snap.index.length})`,
        evidence: notIndexed.map((r) => `${page(r.url)}: ${r.verdict} ${quote(r.coverageState)}${r.checkedDay ? ` (denetim ${r.checkedDay})` : ""}`),
        pages: notIndexed.map((r) => page(r.url)),
        fixable: false,
        status: "reported",
      }),
    );
  }
  return out;
}
