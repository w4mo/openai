/**
 * The weekly audit report in Turkish (reports/audit/<date>.md): findings by priority with their
 * evidence, the proposed code change, the gate result, the deployment outcome, the three pages
 * worth sharing (spec section 4, "Raporlama") and search data availability. Deterministic:
 * the same inputs give the same text.
 *
 * Every line is Turkish. Identifiers (statuses, categories, gate steps, comparison rules) are
 * translated here; text that comes from a tool or an error is quoted as «original text». Text
 * written by the model is untrusted: it is rendered as plain text (Markdown control characters
 * escaped, links and autolinks defused) and, when it looks English (language.ts), it is marked
 * with ENGLISH_MARK instead of being mixed in silently.
 */
import { usd } from "../reports/format.js";
import { quote } from "./findings.js";
import { ENGLISH_MARK, looksEnglish } from "./language.js";
import type { SearchResult } from "./search-data.js";
import type { ShareItem } from "./share.js";
import type { DeploymentRecord, FindingRecord, GateResultRecord } from "./store.js";

export interface AuditReportInput {
  date: string;
  dryRun: boolean;
  /** AuditOutcome status (English identifier; translated here). */
  status: string;
  reason: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  findings: readonly FindingRecord[];
  gate: GateResultRecord | null;
  deployment: DeploymentRecord | null;
  changeSummary: string[];
  changedFiles: string[];
  /** The week's share list (share.ts); null when the site could not be scanned. */
  share: { items: ShareItem[]; ignored: number; minWords: number } | null;
  siteOrigin: string;
  injectionAttempts: string[];
  search: SearchResult;
  costUsd: number;
  notes: string[];
}

/** Escapes Markdown control characters and defuses autolinks: the text renders as plain, inert text. */
export const esc = (s: string): string =>
  s
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\`*_[\]<>#|!~])/g, "\\$1")
    .replace(/\b([a-z][a-z0-9+.-]*):\/\//gi, "$1\\://")
    .replace(/\bwww\./gi, "www\\.")
    .replace(/@/g, "\\@")
    .slice(0, 400);
const sha = (s: string | null) => (s ? `\`${s.slice(0, 12)}\`` : "-");
const code = (s: string) => `\`${s.replace(/[`\r\n]/g, "").slice(0, 300)}\``;

const OUTCOME_TR: Record<string, string> = {
  refused: "reddedildi",
  busy: "başka bir denetim sürüyordu",
  failed: "başarısız",
  no_changes: "tamamlandı, kod değişikliği yok",
  gate_failed: "değişiklik kod kapısından geçemedi",
  dry_run: "deneme modu: değişiklik kapıdan geçti, birleştirilmedi",
  merged_healthy: "birleştirildi; site yayında ve sağlıklı",
  reverted: "birleştirildi, sağlık kontrolünden sonra geri alındı",
  revert_failed: "geri alma BAŞARISIZ (elle müdahale gerekli)",
  not_merged: "kapıdan geçti ama birleştirilmedi",
};

const STATUS_TR: Record<string, string> = {
  open: "açık",
  proposed: "düzeltme önerildi",
  suggested: "öneri (değişiklik yapılmadı)",
  gate_failed: "düzeltme kapıdan geçemedi",
  merged: "düzeltme yayında",
  reverted: "düzeltme geri alındı",
  reported: "yalnızca rapor",
  routed_to_content: "içerik hattına",
};

const SOURCE_TR: Record<string, string> = {
  checker: "denetleyici",
  content_gate: "içerik kapısı",
  site_scan: "site taraması",
  search: "arama verisi",
  model: "model incelemesi",
  gate: "kod kapısı",
};

export const CATEGORY_TR: Record<string, string> = {
  build: "derleme",
  "content-gate": "içerik kapısı",
  "html-checks": "HTML denetimleri",
  "thin-content": "ince içerik",
  titles: "başlıklar",
  descriptions: "meta açıklamalar",
  headings: "başlık etiketleri",
  "structured-data": "yapılandırılmış veri",
  disclosures: "beyanlar",
  "internal-linking": "iç bağlantılar",
  indexing: "dizine eklenme",
  sitemap: "site haritası",
  feeds: "RSS akışları",
  "hub-freshness": "merkez sayfa güncelliği",
  "stale-content": "eskimiş içerik",
  "search-ctr": "arama tıklama oranı",
  "target-query": "hedef sorgu",
  injection: "talimat enjeksiyonu",
  design: "tasarım",
  performance: "performans",
  accessibility: "erişilebilirlik",
  content: "içerik",
  links: "bağlantılar",
  canonical: "canonical",
  hreflang: "hreflang",
  metadata: "üst veri",
  other: "diğer",
};

const STEP_TR: Record<string, string> = {
  baseline: "taban derlemesi",
  "diff policy": "fark politikası",
  install: "kurulum (npm ci)",
  lint: "lint",
  typecheck: "tür denetimi",
  "unit tests": "birim testleri",
  "content gate tests": "içerik kapısı testleri",
  "content:check": "içerik denetimi (content:check)",
  build: "derleme (build)",
  "check:html": "HTML denetimi (check:html)",
  "test:smoke": "duman testleri (test:smoke)",
  "test:edge": "uç durum testleri (test:edge)",
  "test:seo": "SEO testleri (test:seo)",
  "test:perf": "performans testleri (test:perf)",
  "before/after comparison": "önce/sonra karşılaştırması",
};

const RULE_TR: Record<string, string> = {
  page_removed: "sayfa kaldırıldı",
  page_added: "yeni sayfa",
  independence_removed: "bağımsızlık beyanı kalktı",
  ai_disclosure_removed: "yapay zekâ bildirimi kalktı",
  new_external_link_host: "yeni dış bağlantı alan adı",
  external_resource: "dış kaynak yüklemesi",
  inline_script: "satır içi betik",
  script_vector: "betik çalıştırma yolu",
  robots_txt_changed: "robots.txt değişti",
  sitemap_url_removed: "site haritasından URL çıktı",
  feed_broken: "RSS akışı bozuk",
  became_noindex: "noindex oldu",
  became_indexable: "dizine açıldı",
  canonical_changed: "canonical değişti",
  hreflang_changed: "hreflang değişti",
  jsonld_removed: "JSON-LD azaldı",
  title_changed: "başlık değişti",
  h1_changed: "h1 değişti",
  description_changed: "meta açıklama değişti",
  words_drop: "kelime sayısı düştü",
  internal_links_drop: "iç bağlantılar azaldı",
};

const PHASE_TR: Record<string, string> = {
  pre_check: "ön kontrol",
  merged: "birleştirildi, dağıtım bekleniyor",
  healthy: "yayında ve sağlıklı",
  reverting: "geri alınıyor",
  revert_pushed: "geri alma gönderildi",
  revert_live_ok: "geri alındı; site yeniden sağlıklı",
  revert_live_unhealthy: "geri alındı; site hâlâ sağlıksız (elle bakılmalı)",
  revert_failed: "geri alma BAŞARISIZ (elle müdahale gerekli)",
  aborted_unhealthy_before: "birleştirilmedi: site değişiklikten önce de sağlıksızdı",
  aborted_no_marker: "birleştirilmedi: canlı sitede sürüm işareti (/version.txt) yok",
  push_failed: "birleştirilmedi: gönderim başarısız ya da main ilerledi",
};

const RETRIED = " (timed out, retried)";

export function stepLabel(name: string): string {
  const retried = name.endsWith(RETRIED);
  const base = retried ? name.slice(0, -RETRIED.length) : name;
  return `${STEP_TR[base] ?? base}${retried ? " (zaman aşımı; yeniden denendi)" : ""}`;
}

export function categoryLabel(c: string): string {
  return CATEGORY_TR[c] ?? `diğer (${quote(c)})`;
}

export const outcomeLabel = (s: string): string => OUTCOME_TR[s] ?? quote(s);

export function auditReportPath(date: string): string {
  return `reports/audit/${date}.md`;
}

export interface LanguageWarning {
  where: string;
  text: string;
}

/** Model-written texts of the report that look English (each is marked in the report). */
export function languageWarnings(r: Pick<AuditReportInput, "findings" | "changeSummary" | "share" | "injectionAttempts">): LanguageWarning[] {
  const out: LanguageWarning[] = [];
  for (const f of r.findings) {
    if (f.source !== "model") continue;
    if (looksEnglish(f.title)) out.push({ where: `bulgu #${f.id} başlığı`, text: f.title });
    if (looksEnglish(f.detail)) out.push({ where: `bulgu #${f.id} açıklaması`, text: f.detail });
    f.evidence.forEach((e, i) => {
      if (looksEnglish(e)) out.push({ where: `bulgu #${f.id} kanıt ${i + 1}`, text: e });
    });
  }
  r.changeSummary.forEach((s, i) => {
    if (looksEnglish(s)) out.push({ where: `değişiklik özeti ${i + 1}`, text: s });
  });
  for (const s of r.share?.items ?? []) if (!s.screened && looksEnglish(s.sentence)) out.push({ where: `paylaşım cümlesi ${s.page}`, text: s.sentence ?? "" });
  r.injectionAttempts.forEach((s, i) => {
    if (looksEnglish(s)) out.push({ where: `enjeksiyon notu ${i + 1}`, text: s });
  });
  return out;
}

/** Model text, escaped, with the English mark when it looks English. */
const modelText = (s: string): string => (looksEnglish(s) ? `${esc(s)} ${ENGLISH_MARK}` : esc(s));

export function renderAuditReport(r: AuditReportInput): string {
  const L: string[] = [];
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 } as Record<string, number>;
  for (const f of r.findings) counts[f.priority] = (counts[f.priority] ?? 0) + 1;
  const warnings = languageWarnings(r);
  L.push(`# Haftalık denetim raporu: ${r.date}`, "");
  L.push(`Mod: ${r.dryRun ? "deneme (kuru çalıştırma; main'e hiçbir şey gönderilmez)" : "gerçek"}. Durum: ${outcomeLabel(r.status)}.`);
  if (r.reason) L.push(`Neden (sistem iletisi, özgün metin): ${esc(quote(r.reason.slice(0, 300)))}`);
  L.push(`Taban commit: ${sha(r.baseCommit)}. Önerilen commit: ${sha(r.headCommit)}. Model maliyeti: ${usd(Math.round(r.costUsd * 1_000_000))}.`, "");
  L.push("## Özet", "");
  L.push(`- Bulgular: ${r.findings.length} (P0: ${counts.P0}, P1: ${counts.P1}, P2: ${counts.P2}, P3: ${counts.P3})`);
  L.push(`- Kod değişikliği: ${r.changedFiles.length ? `${r.changedFiles.length} dosya` : "yok"}`);
  L.push(`- Kod kapısı: ${r.gate ? (r.gate.status === "passed" ? "geçti" : `kaldı (${esc(stepLabel(r.gate.failedStep ?? "?"))})`) : "çalışmadı"}`);
  L.push(`- Dağıtım: ${r.deployment ? PHASE_TR[r.deployment.phase] ?? esc(quote(r.deployment.phase)) : r.dryRun && r.gate?.status === "passed" ? "deneme modu: birleştirilmedi, arşivlendi" : "yok"}`);
  L.push(`- Arama verisi: ${searchLine(r.search)}`);
  if (warnings.length) L.push(`- Dil uyarısı: modelin yazdığı ${warnings.length} metin İngilizce görünüyor; raporda ${ENGLISH_MARK} diye işaretlendi`);
  for (const n of r.notes) L.push(`- ${esc(n)}`);
  L.push("");

  L.push("## Bulgular (önceliğe göre)", "");
  if (r.findings.length === 0) L.push("Bulgu yok.", "");
  const ordered = [...r.findings].sort((a, b) => a.priority.localeCompare(b.priority) || a.id - b.id);
  for (const f of ordered) {
    const fromModel = f.source === "model";
    const text = (s: string) => (fromModel ? modelText(s) : esc(s));
    L.push(`### [${f.priority}] ${text(f.title)}`, "");
    L.push(`Kaynak: ${SOURCE_TR[f.source] ?? esc(quote(f.source))}. Kategori: ${esc(categoryLabel(f.category))}. Durum: ${STATUS_TR[f.status] ?? esc(quote(f.status))}.${f.fixable ? " Kodla düzeltilebilir." : ""}`);
    if (f.detail) L.push("", text(f.detail));
    if (f.evidence.length) {
      L.push("", "Kanıt:");
      for (const e of f.evidence.slice(0, 8)) L.push(`- ${text(e)}`);
    }
    if (f.pages.length) L.push("", `Sayfalar: ${f.pages.slice(0, 12).map(esc).join(", ")}${f.pages.length > 12 ? ` (+${f.pages.length - 12})` : ""}`);
    L.push("");
  }

  L.push("## Kod değişikliği", "");
  if (r.changedFiles.length === 0) L.push("Bu hafta kod değişikliği önerilmedi.", "");
  else {
    for (const s of r.changeSummary) L.push(`- ${modelText(s)}`);
    L.push("", `Dosyalar: ${r.changedFiles.map((f) => code(f)).join(", ")}`, "");
  }
  if (r.gate) {
    L.push("### Kod kapısı", "", "| Adım | Sonuç | Süre |", "|---|---|---|");
    for (const s of r.gate.steps) L.push(`| ${esc(stepLabel(s.name))} | ${s.status === "passed" ? "geçti" : s.status === "skipped" ? "atlandı" : s.status === "timeout" ? "zaman aşımı" : "kaldı"} | ${(s.durationMs / 1000).toFixed(0)} sn |`);
    L.push("");
    const cmp = r.gate.comparison as { blocking?: Array<{ rule: string; page: string | null; detail: string }>; report?: Array<{ rule: string; page: string | null; detail: string }> } | null;
    const item = (b: { rule: string; page: string | null; detail: string }) => `- ${RULE_TR[b.rule] ?? "kural"} (${esc(b.rule)})${b.page ? ` ${esc(b.page)}` : ""}: ${esc(b.detail)}`;
    if (cmp?.blocking?.length) {
      L.push("Önce/sonra karşılaştırmasında engelleyen farklar:");
      for (const b of cmp.blocking.slice(0, 20)) L.push(item(b));
      L.push("");
    }
    if (cmp?.report?.length) {
      L.push("Önce/sonra karşılaştırmasında raporlanan farklar (engellemez):");
      for (const b of cmp.report.slice(0, 30)) L.push(item(b));
      L.push("");
    }
    if (r.gate.status !== "passed") {
      const failed = r.gate.steps.find((s) => s.status !== "passed");
      if (failed?.tail) L.push("Kapı çıktısının sonu (aracın özgün çıktısı):", "", "```", failed.tail.slice(-1500).replace(/```/g, "'''"), "```", "");
    }
  }

  if (r.deployment) {
    L.push("## Dağıtım ve sağlık kontrolü", "");
    L.push(`- Durum: ${PHASE_TR[r.deployment.phase] ?? esc(quote(r.deployment.phase))}`);
    L.push(`- Canlı sürüm (önce): ${sha(r.deployment.liveBefore)}; geri alma commit'i: ${sha(r.deployment.revertCommit)}`);
    if (r.deployment.error) L.push(`- Ayrıntı (sistem iletisi, özgün metin): ${esc(quote(r.deployment.error))}`);
    L.push("");
  }

  renderShare(L, r);

  if (r.injectionAttempts.length) {
    L.push("## Talimat enjeksiyonu denemeleri", "", "Verilerde modele talimat vermeye çalışan metinler bulundu (uygulanmadı):");
    for (const i of r.injectionAttempts.slice(0, 10)) L.push(`- ${modelText(i)}`);
    L.push("");
  }

  if (warnings.length) {
    L.push("## Dil uyarısı", "", "Rapor Türkçe olmalı; modelin yazdığı şu metinler İngilizce göründüğü için yukarıda işaretlendi:");
    for (const w of warnings.slice(0, 20)) L.push(`- ${esc(w.where)}`);
    L.push("");
  }
  return `${L.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

function searchLine(s: SearchResult): string {
  if (!s.available) return `yok (${esc(s.reason || "sağlayıcı yok")})`;
  const window = s.from && s.to ? `${s.from} – ${s.to}, ${s.days} günlük kayıt` : "yalnızca dizin durumu";
  return `kayıtlı Search Console anlık görüntüleri (${window}; ${s.pages.length} sayfa, ${s.topQueries.length} sorgu, ${s.target.length} hedef sorgu satırı, ${s.index.length} URL dizin durumu). Toplamlar günlük ilk N listelerinin toplamıdır, alt sınır olarak okunmalı`;
}

function renderShare(L: string[], r: AuditReportInput): void {
  L.push("## Paylaşmaya değer 3 sayfa", "");
  if (!r.share) {
    L.push("Site taranamadığı için (taban derlenemedi) bu hafta liste çıkarılamadı.", "");
    return;
  }
  const { items, ignored, minWords } = r.share;
  if (items.length === 0) {
    L.push(`Bu hafta paylaşmaya uygun sayfa bulunamadı (dizine açık, en az ${minWords} kelimelik bir içerik sayfası yok).`, "");
    return;
  }
  L.push(
    "Bağlantı kurma işini elle yürüttüğün için bu liste bu haftanın yapılacak işi: her sayfayı uygun bir toplulukta, bültende ya da sosyal medyada önerilen cümleyle paylaşabilirsin.",
    "Sayfaları sistem kayıtlı verilerden kurala göre seçti (yenilik, özgünlük işaretleri, varsa arama verisi); paylaşım cümlelerini model yazdı, paylaşmadan önce oku.",
    "",
  );
  if (items.length < 3) L.push(`Sitede bu hafta yalnızca ${items.length} uygun sayfa var.`, "");
  items.forEach((s, i) => {
    L.push(`### ${i + 1}. ${s.title ? esc(quote(s.title)) : esc(s.page)}`, "");
    L.push(`- Sayfa: ${code(`${r.siteOrigin.replace(/\/$/, "")}${s.page}`)}`);
    L.push(`- Neden bu sayfa: ${esc(s.reasons.join("; "))}`);
    if (s.screened && s.sentence) L.push(`- Önerilen paylaşım cümlesi: ${esc(s.sentence)} (modelin cümlesi elendi: ${esc(s.screened)}; bu cümleyi sistem sayfa başlığından kurdu)`);
    else L.push(`- Önerilen paylaşım cümlesi: ${s.sentence ? modelText(s.sentence) : "model bu sayfa için cümle önermedi; nedenlerden yola çıkarak kendin yaz."}`);
    L.push("");
  });
  if (ignored > 0) L.push(`Model, seçilen sayfalar dışındaki ${ignored} öneri yazdı; bunlar dikkate alınmadı.`, "");
}
