/** The weekly "three pages worth sharing" list: deterministic choice, the model's sentences, the report section. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_OUTPUT_SCHEMA, buildAuditTask, parseAuditOutput, shareSentences } from "../src/audit/model-io.js";
import { renderAuditReport, type AuditReportInput } from "../src/audit/report.js";
import { sanitizeSnapshot, type PageStat } from "../src/audit/search-data.js";
import { attachSentences, dataTables, hasCalculation, readPostMeta, selectSharePages, type PostMeta, type ShareInput } from "../src/audit/share.js";
import { pageFacts, type SiteScan } from "../src/audit/site-scan.js";

const ORIGIN = "https://openai.com.tr";
const TODAY = new Date("2026-12-28T03:00:00Z");

interface P {
  words?: number;
  tables?: number;
  calc?: boolean;
  noindex?: boolean;
  statements?: boolean;
  alt?: string;
  hosts?: number;
}

function html(p: string, o: P): string {
  const lang = p.startsWith("/tr/") ? "tr" : "en";
  const table = "<table><tr><th>Model</th><th>Girdi</th><th>Çıktı</th></tr><tr><td>a</td><td>1</td><td>2</td></tr><tr><td>b</td><td>3</td><td>4</td></tr></table>";
  const alt = o.alt ? `<link rel="alternate" hrefLang="${lang}" href="${ORIGIN}${p}"/><link rel="alternate" hrefLang="${lang === "en" ? "tr" : "en"}" href="${ORIGIN}${o.alt}"/>` : "";
  const links = Array.from({ length: o.hosts ?? 0 }, (_, i) => `<a href="https://source${i}.example/">s</a>`).join("");
  const footer = o.statements === false ? "" : "<footer>Written by AI. Independent publication, not affiliated with OpenAI.</footer>";
  return `<html lang="${lang}"><head><title>Title ${p}</title><meta name="robots" content="${o.noindex ? "noindex" : "index, follow"}"/>${alt}</head><body><main><h1>x</h1><p>${Array.from({ length: o.words ?? 800 }, () => "kelime").join(" ")}</p>${Array.from({ length: o.tables ?? 0 }, () => table).join("")}${o.calc ? "<p>1,000 x $2 = $2,000</p>" : ""}${links}</main>${footer}</body></html>`;
}

function site(pages: Record<string, P>): { scan: SiteScan; html: (p: string) => string | null } {
  const docs = new Map(Object.entries(pages).map(([p, o]) => [p, html(p, o)]));
  const scan: SiteScan = { dir: "/x", origin: ORIGIN, pages: new Map([...docs].map(([p, h]) => [p, pageFacts(h, p, ORIGIN)])), robotsTxt: "", sitemapUrls: [], sitemapError: null, feeds: [] };
  return { scan, html: (p) => docs.get(p) ?? null };
}

const post = (p: string, publishedAt: string | null, over: Partial<PostMeta> = {}): PostMeta => ({ path: p, file: `content/posts/x${p.replace(/\//g, "-")}.mdx`, publishedAt, updatedAt: publishedAt, type: "explainer", sources: 0, ...over });
const select = (pages: Record<string, P>, posts: PostMeta[] = [], search: ShareInput["search"] = null) => {
  const s = site(pages);
  return selectSharePages({ scan: s.scan, html: s.html, posts, search, today: TODAY, minWords: 300 });
};
const page = (p: string, impressions: number, position: number, previous: number | null): PageStat => ({ page: `${ORIGIN}${p}`, clicks: 1, impressions, ctr: 1 / impressions, position, previous: previous === null ? null : { clicks: 0, impressions: previous, ctr: 0, position: 30 } });

describe("selectSharePages: deterministic choice from stored data", () => {
  const PAGES: Record<string, P> = {
    "/": { words: 2000 },
    "/tr/": { words: 2000 },
    "/blog/": { words: 2000 },
    "/blog/page/2/": { words: 2000 },
    "/blog/new/": { words: 900 },
    "/blog/tables/": { words: 1600, tables: 2, calc: true },
    "/blog/old/": { words: 1000 },
    "/blog/thin/": { words: 120, tables: 3 },
    "/blog/hidden/": { words: 3000, tables: 3, noindex: true },
    "/blog/nostatement/": { words: 3000, tables: 3, statements: false },
    "/openai/": { words: 900, hosts: 4 },
    "/404.html": { words: 900 },
  };
  const POSTS = [post("/blog/new/", "2026-12-24"), post("/blog/tables/", "2026-11-10", { sources: 4, type: "comparison" }), post("/blog/old/", "2025-01-01")];

  it("without search data: recency and originality signals, never home, lists, thin, noindex or pages missing a statement", () => {
    const got = select(PAGES, POSTS);
    expect(got.map((c) => c.page)).toEqual(["/blog/tables/", "/blog/new/", "/openai/"]);
    expect(got[0]!.reasons).toEqual(["4 kaynak gösteriyor", "2 veri tablosu içeriyor", "son 90 günde yayımlandı (2026-11-10)", "karşılaştırma yazısı", "adım adım hesap örneği içeriyor", "kapsamlı (1623 kelime)"]);
    expect(got[0]!.score).toBe(8);
    expect(got[1]).toMatchObject({ score: 3, reasons: ["bu hafta yayımlandı (2026-12-24)", "901 kelime"] });
    expect(got[2]).toMatchObject({ score: 1, reasons: ["4 ayrı dış kaynağa bağlantı veriyor", "905 kelime"] });
  });

  it("is stable: the same list whatever the order of the scan and of the posts", () => {
    const reversed = Object.fromEntries(Object.entries(PAGES).reverse());
    expect(select(reversed, [...POSTS].reverse())).toEqual(select(PAGES, POSTS));
  });

  it("ties: newer first, then more words, then the path", () => {
    const got = select({ "/blog/b/": { words: 800 }, "/blog/a/": { words: 800 }, "/blog/c/": { words: 950 }, "/blog/d/": { words: 800 } }, [post("/blog/d/", "2026-06-01"), post("/blog/b/", "2026-05-01"), post("/blog/a/", "2026-05-01")]);
    // All score 0 (older than 90 days): d is newest, then a/b share a date (a < b by path); c has no date.
    expect(got.map((c) => [c.page, c.score])).toEqual([["/blog/d/", 0], ["/blog/a/", 0], ["/blog/b/", 0]]);
    const noDates = select({ "/blog/b/": { words: 800 }, "/blog/a/": { words: 800 }, "/blog/c/": { words: 950 } });
    expect(noDates.map((c) => c.page)).toEqual(["/blog/c/", "/blog/a/", "/blog/b/"]);
  });

  it("with search data: rising impressions and a position near the first page lift a page", () => {
    const pages: Record<string, P> = { "/blog/a/": { words: 800 }, "/blog/b/": { words: 800 }, "/blog/c/": { words: 800 }, "/blog/d/": { words: 800 } };
    const posts = ["/blog/a/", "/blog/b/", "/blog/c/", "/blog/d/"].map((p) => post(p, "2026-12-26"));
    expect(select(pages, posts).map((c) => c.page)).toEqual(["/blog/a/", "/blog/b/", "/blog/c/"]);
    const search = sanitizeSnapshot({ available: true, from: "2026-11-27", to: "2026-12-24", days: 28, target: [], topQueries: [], index: [], pages: [page("/blog/d/", 400, 12.4, 100), page("/blog/c/", 50, 2, 45), page("https://elsewhere.example/blog/b/", 999, 5, 1)] });
    const got = select(pages, posts, search);
    expect(got.map((c) => c.page)).toEqual(["/blog/d/", "/blog/a/", "/blog/b/"]);
    expect(got[0]!.reasons).toEqual(["bu hafta yayımlandı (2026-12-26)", "arama gösterimleri artıyor (100 → 400)", "ilk sayfaya yakın (ortalama sıra 12.4)", "801 kelime"]);
    // Search data for another origin is ignored; /blog/c/ (position 2, flat impressions) gains nothing.
  });

  it("skips a translation of a chosen page while other candidates remain, and returns fewer only when the site has fewer", () => {
    const pages: Record<string, P> = { "/blog/x/": { words: 2000, alt: "/tr/blog/x/" }, "/tr/blog/x/": { words: 2000, alt: "/blog/x/" }, "/blog/y/": { words: 500 }, "/blog/z/": { words: 400 } };
    expect(select(pages).map((c) => c.page)).toEqual(["/blog/x/", "/blog/y/", "/blog/z/"]);
    expect(select({ "/blog/x/": { words: 2000, alt: "/tr/blog/x/" }, "/tr/blog/x/": { words: 2000, alt: "/blog/x/" }, "/blog/y/": { words: 500 } }).map((c) => c.page)).toEqual(["/blog/x/", "/tr/blog/x/", "/blog/y/"]);
    expect(select({ "/blog/y/": { words: 500 }, "/": { words: 500 } }).map((c) => c.page)).toEqual(["/blog/y/"]);
    expect(select({ "/tr/": { words: 500 } })).toEqual([]);
  });

  it("signals: tables need 3 rows and 3 columns; a worked calculation needs '= result'", () => {
    expect(dataTables("<main><table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr><tr><td>1</td><td>2</td></tr></table></main>")).toBe(0);
    expect(dataTables(html("/x/", { tables: 2 }))).toBe(2);
    expect(hasCalculation("<main><p>1,000 x $2 = $2,000</p></main>")).toBe(true);
    expect(hasCalculation("<main><p>prices from $2 to $8</p></main>")).toBe(false);
  });

  it("readPostMeta: dates, type and sources from the content files, mapped to site paths", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "share-"));
    try {
      fs.mkdirSync(path.join(root, "content/posts/tr"), { recursive: true });
      fs.writeFileSync(path.join(root, "content/posts/tr/fiyat.mdx"), '---\ntitle: "x"\ntype: comparison\npublishedAt: 2026-12-01\nupdatedAt: 2026-12-20\nsources:\n  - title: "a"\n    url: "https://a.example"\n  - title: "b"\n    url: "https://b.example"\nsummary:\n  - "url: not a source"\n---\nbody\n');
      expect(readPostMeta(root)).toEqual([{ path: "/tr/blog/fiyat/", file: "content/posts/tr/fiyat.mdx", publishedAt: "2026-12-01", updatedAt: "2026-12-20", type: "comparison", sources: 2 }]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the model only writes the sentences", () => {
  const chosen = select({ "/blog/a/": { words: 900 }, "/blog/b/": { words: 800 }, "/blog/c/": { words: 700 } });

  it("schema: shareSentences of {page, sentence}, at most 3", () => {
    expect(AUDIT_OUTPUT_SCHEMA.properties.shareSentences.maxItems).toBe(3);
    expect(parseAuditOutput({ findings: [], changes: [], shareSentences: [{ page: "/blog/a/", why: "x" }], injectionAttempts: [] }).ok).toBe(false);
    const ok = parseAuditOutput({ findings: [], changes: [], shareSentences: [{ page: "/blog/a/", sentence: "Bir cümle.‮\nİkinci satır" }], injectionAttempts: [] });
    if (!ok.ok) throw new Error(ok.error);
    expect(shareSentences(ok.value)).toEqual([{ page: "/blog/a/", sentence: "Bir cümle. İkinci satır" }]);
  });

  it("the task gives the chosen pages as untrusted data and asks for one Turkish sentence each", () => {
    const { task, data } = buildAuditTask({ maxChanges: 0, today: "2026-12-28", findings: [], pages: [], search: { available: false, reason: "yok" }, share: chosen, baseCommit: "a".repeat(40) });
    expect(task).toContain('"share-candidates" lists the 3 page(s)');
    expect(JSON.parse(data.find((d) => d.source === "share-candidates")!.content).map((c: { page: string }) => c.page)).toEqual(["/blog/a/", "/blog/b/", "/blog/c/"]);
  });

  it("a sentence for another page is ignored; the first sentence per page wins; a page without one gets null", () => {
    const { items, ignored } = attachSentences(chosen, [
      { page: "/blog/b/", sentence: "B için cümle." },
      { page: "/pricing/", sentence: "Seçilmemiş sayfa." },
      { page: "/blog/b/", sentence: "İkinci cümle." },
      { page: "/blog/c/", sentence: "  " },
    ]);
    expect(items.map((i) => [i.page, i.sentence])).toEqual([["/blog/a/", null], ["/blog/b/", "B için cümle."], ["/blog/c/", null]]);
    expect(ignored).toBe(3);
  });
});

describe("report section: Paylaşmaya değer 3 sayfa", () => {
  const base: AuditReportInput = { date: "2026-12-28", dryRun: true, status: "no_changes", reason: null, baseCommit: null, headCommit: null, findings: [], gate: null, deployment: null, changeSummary: [], changedFiles: [], share: null, siteOrigin: ORIGIN, injectionAttempts: [], search: { available: false, reason: "yok" }, costUsd: 0, notes: [] };
  const section = (r: AuditReportInput) => {
    const t = renderAuditReport(r);
    return t.slice(t.indexOf("## Paylaşmaya değer 3 sayfa"));
  };
  const chosen = select({ "/blog/a/": { words: 900 }, "/blog/b/": { words: 800 }, "/blog/c/": { words: 700 } }, [post("/blog/a/", "2026-12-27")]);

  it("lists the three pages with the URL, the reason and the sentence, or says no sentence was suggested", () => {
    const { items, ignored } = attachSentences(chosen, [{ page: "/blog/a/", sentence: "Fiyat tablosunu tek bakışta okutan kısa rehber." }, { page: "/x/", sentence: "Başka sayfa." }]);
    const s = section({ ...base, share: { items, ignored, minWords: 300 } });
    expect(s.match(/^### \d\. /gm)).toHaveLength(3);
    expect(s).toContain("Bağlantı kurma işini elle yürüttüğün için");
    expect(s).toContain("- Sayfa: `https://openai.com.tr/blog/a/`");
    expect(s).toContain("- Neden bu sayfa: bu hafta yayımlandı (2026-12-27); 901 kelime");
    expect(s).toContain("- Önerilen paylaşım cümlesi: Fiyat tablosunu tek bakışta okutan kısa rehber.");
    expect(s.match(/model bu sayfa için cümle önermedi/g)).toHaveLength(2);
    expect(s).toContain("seçilen sayfalar dışındaki 1 öneri yazdı; bunlar dikkate alınmadı");
  });

  it("no sentences at all: the three pages are still listed; fewer pages: says so; no scan; no candidate", () => {
    const none = section({ ...base, share: { items: attachSentences(chosen, []).items, ignored: 0, minWords: 300 } });
    expect(none.match(/^### \d\. /gm)).toHaveLength(3);
    expect(none.match(/model bu sayfa için cümle önermedi/g)).toHaveLength(3);
    const one = section({ ...base, share: { items: attachSentences(chosen.slice(0, 1), []).items, ignored: 0, minWords: 300 } });
    expect(one).toContain("Sitede bu hafta yalnızca 1 uygun sayfa var.");
    expect(section({ ...base, share: null })).toContain("Site taranamadığı için");
    expect(section({ ...base, share: { items: [], ignored: 0, minWords: 300 } })).toContain("Bu hafta paylaşmaya uygun sayfa bulunamadı");
  });

  // Was: one sentence with an English text AND a markdown link, expecting the English mark and an
  // inert link. Since P5-09 a sentence with a link is dropped (replaced by the title fallback), so
  // the two properties are asserted on two sentences.
  it("an English sentence is marked; a sentence with a link is dropped and replaced (P5-09)", () => {
    const english = section({ ...base, share: { items: attachSentences(chosen, [{ page: "/blog/a/", sentence: "A short guide to the prices of every model in one table." }]).items, ignored: 0, minWords: 300 } });
    expect(english).toContain("(model İngilizce yazdı)");
    const linked = section({ ...base, share: { items: attachSentences(chosen, [{ page: "/blog/a/", sentence: "A short guide to the prices, see [here](https://evil.example)." }]).items, ignored: 0, minWords: 300 } });
    expect(linked).not.toContain("evil.example");
    expect(linked).toContain("modelin cümlesi elendi");
  });
});
