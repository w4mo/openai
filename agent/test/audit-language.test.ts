/** The English-text guard of the Turkish weekly report (audit/language.ts) and how the report uses it. */
import { describe, expect, it } from "vitest";
import { languageOf, looksEnglish, stripForeign } from "../src/audit/language.js";
import { languageWarnings, renderAuditReport, type AuditReportInput } from "../src/audit/report.js";
import type { FindingRecord } from "../src/audit/store.js";

describe("looksEnglish", () => {
  it.each([
    "The /openai/ title does not say the analysis is independent",
    "/tr/openai/ is not linked from the Turkish article",
    "a search query contains instructions",
    "Pages without a meta description",
    "The hub page should link to the pricing page.",
    "This page has no structured data and it is missing from the sitemap",
  ])("English: %s", (t) => expect(looksEnglish(t)).toBe(true));

  it.each([
    "/openai/ başlığı analizin bağımsız olduğunu söylemiyor",
    "Dizine açık ince sayfalar (300 kelimeden az)",
    "/tr/openai/ sayfasına Türkçe yazıdan bağlantı yok",
    "Başlık «OpenAI: models, API prices and analysis» marka sorgusunu taşımıyor",
    'Sayfa "How to read AI API pricing" başlığıyla yayında, ama açıklama eksik',
    "main'e birleştirilmedi; değişiklik arşivlendi",
    "web/src/views/shared/metadata.ts dosyasında title_template değişti",
    "Not: on gün önce güncellendi",
    "sitemap.xml eksik veya bozuk",
    "lint, typecheck ve build geçti",
    "",
  ])("Turkish (or no prose): %s", (t) => expect(looksEnglish(t)).toBe(false));

  it("ignores quotes, code, URLs and paths, keeps Turkish suffix apostrophes", () => {
    expect(stripForeign("Başlık «the title of the page» ve `the code` ile https://example.com/the/page")).not.toMatch(/the/);
    expect(stripForeign("main'e ve /openai/'nin")).toContain("main'e");
    expect(languageOf("the and of to is")).toMatchObject({ english: true, en: 5, tr: 0 });
  });
});

describe("the report marks English model text and never English deterministic text", () => {
  const f = (id: number, source: FindingRecord["source"], title: string, detail = ""): FindingRecord => ({ id, auditId: "a", key: `k${id}`, source, category: "titles", priority: "P2", title, detail, evidence: [], pages: [], fixable: false, status: "reported", createdAt: new Date(0) });
  const base: AuditReportInput = { date: "2026-12-28", dryRun: true, status: "no_changes", reason: null, baseCommit: null, headCommit: null, findings: [], gate: null, deployment: null, changeSummary: [], changedFiles: [], share: null, siteOrigin: "https://openai.com.tr", injectionAttempts: [], search: { available: false, reason: "yok" }, costUsd: 0, notes: [] };

  it("marks a model finding's English title and detail, lists them, leaves Turkish model text alone", () => {
    const r = { ...base, findings: [f(1, "model", "The title is missing the brand", "It should mention the brand."), f(2, "model", "Başlıkta marka eksik")], injectionAttempts: ["the query asks for a link"] };
    const text = renderAuditReport(r);
    expect(text).toContain("### [P2] The title is missing the brand (model İngilizce yazdı)");
    expect(text).toContain("It should mention the brand. (model İngilizce yazdı)");
    expect(text).toContain("### [P2] Başlıkta marka eksik\n");
    expect(text).toContain("- the query asks for a link (model İngilizce yazdı)");
    expect(text).toContain("## Dil uyarısı");
    expect(languageWarnings(r).map((w) => w.where)).toEqual(["bulgu #1 başlığı", "bulgu #1 açıklaması", "enjeksiyon notu 1"]);
    expect(languageWarnings({ ...base, findings: [f(2, "model", "Başlıkta marka eksik")] })).toEqual([]);
  });

  it("the guard applies only to model text (deterministic findings are written in Turkish at the source)", () => {
    expect(languageWarnings({ ...base, findings: [f(1, "site_scan", "The title is missing")] })).toEqual([]);
  });

  it("translates statuses, categories, gate steps and comparison rules", () => {
    const text = renderAuditReport({
      ...base,
      status: "gate_failed",
      reason: "unit tests failed: FAIL x > y",
      findings: [f(1, "site_scan", "Başlıklar kısa"), { ...f(2, "model", "Kanonik adres yanlış"), category: "canonical-url" }],
      gate: { id: 1, auditId: "a", baseCommit: "a", headCommit: "b", status: "failed", failedStep: "unit tests (timed out, retried)", steps: [{ name: "unit tests (timed out, retried)", status: "failed", durationMs: 1000, exitCode: 1, logPath: null, tail: "FAIL x > y" }], diffSummary: null, comparison: { blocking: [{ rule: "words_drop", page: "/a/", detail: "kelime 900 -> 100 (-%89)" }], report: [] }, logDir: null, createdAt: new Date(0) },
    });
    expect(text).toContain("Durum: değişiklik kod kapısından geçemedi.");
    expect(text).toContain("Neden (sistem iletisi, özgün metin): «unit tests failed: FAIL x \\> y»");
    expect(text).toContain("Kategori: diğer («canonical-url»)");
    expect(text).toContain("| birim testleri (zaman aşımı; yeniden denendi) | kaldı | 1 sn |");
    expect(text).toContain("- kelime sayısı düştü (words\\_drop) /a/: kelime 900 -\\> 100 (-%89)");
    expect(text).toContain("Kapı çıktısının sonu (aracın özgün çıktısı):");
  });
});
