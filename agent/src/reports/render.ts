/** Markdown (Turkish) renderers. Pure functions of the report structures. */
import { cell, duration, LANGUAGE_NAMES, pct, ROLE_NAMES, STATUS_NAMES, trNum, usd } from "./format.js";
import { TOPIC_STATUS } from "./reasons.js";
import { renderSearchSection } from "./search.js";
import { clock, dateTime } from "./time.js";
import type { Availability, DailyReport, MonthlyReport, RoleSpend, SecurityCategory } from "./types.js";

const MAX_LIST = 50;

const CATEGORY_LABELS: Record<SecurityCategory, string> = {
  permission_denied: "Yetki reddi (reddedilen araç çağrısı)",
  tree_violation: "Dosya ağacı ihlali (izinli yolların dışında değişiklik)",
  budget_stop: "Bütçe durdurması",
  halt: "Sistemin durdurulması",
  code_pause: "Kod değişikliklerinin durdurulması",
  revert: "Geri alma (revert)",
};

const unavailable = (what: string): string =>
  `Bu veri henüz kaydedilmiyor: ${what}. Depo bu bilgiyi vermediği için burada sayı gösterilmiyor; sıfır anlamına gelmez.`;

function roleTable(rows: RoleSpend[]): string[] {
  const out = ["| Rol | Çalıştırma | Girdi token | Çıktı token | Önbellek (okuma / yazma) token | Maliyet (tahmini) |", "|---|---:|---:|---:|---:|---:|"];
  for (const r of rows) {
    out.push(`| ${ROLE_NAMES[r.role] ?? r.role} | ${trNum(r.runs)} | ${trNum(r.inputTokens)} | ${trNum(r.outputTokens)} | ${trNum(r.cacheReadTokens)} / ${trNum(r.cacheCreationTokens)} | ${usd(r.costMicros)} |`);
  }
  const sum = (f: (r: RoleSpend) => number) => rows.reduce((s, r) => s + f(r), 0);
  out.push(`| **Toplam** | ${trNum(sum((r) => r.runs))} | ${trNum(sum((r) => r.inputTokens))} | ${trNum(sum((r) => r.outputTokens))} | ${trNum(sum((r) => r.cacheReadTokens))} / ${trNum(sum((r) => r.cacheCreationTokens))} | ${usd(sum((r) => r.costMicros))} |`);
  return out;
}

function capped<T>(list: T[], render: (t: T) => string): string[] {
  const out = list.slice(0, MAX_LIST).map(render);
  if (list.length > MAX_LIST) out.push(`- ... ve ${trNum(list.length - MAX_LIST)} kayıt daha (ilk ${MAX_LIST} gösterildi)`);
  return out;
}

function avail<T>(a: Availability<T>, what: string, render: (v: T) => string[]): string[] {
  return a.available ? render(a.value) : [unavailable(what)];
}

export function renderDaily(r: DailyReport): string {
  const tz = r.timeZone;
  const dst = r.dayLengthHours !== 24;
  const t = (iso: string) => clock(new Date(iso), tz, dst);
  const L: string[] = [];

  L.push(`# Model Ledger günlük rapor: ${r.date}`, "");
  L.push(
    `Saat dilimi: ${tz}. Kapsam: ${dateTime(new Date(r.windowStart), tz, dst)} (dahil) ile ${dateTime(new Date(r.windowEnd), tz, dst)} (hariç) arası, ${trNum(r.dayLengthHours, r.dayLengthHours % 1 === 0 ? 0 : 1)} saat.`,
  );
  if (dst) L.push("", `Bu gün yaz saati geçişi nedeniyle ${trNum(r.dayLengthHours, 0)} saat sürdü; saatlerin yanında UTC farkı yazıldı.`);
  L.push("Bu rapor yapay zeka çağrısı yapılmadan, yalnızca depodaki kayıtlardan üretilmiştir.", "");

  L.push("## Durum", "");
  if (r.status.halted) L.push(`- **Sistem durduruldu.** Neden: ${r.status.halted.reason ?? "belirtilmemiş"}${r.status.halted.since ? `; durdurulma zamanı: ${dateTime(new Date(r.status.halted.since), tz, true)}` : ""}.`);
  else L.push("- Sistem çalışıyor.");
  if (r.status.codeChangesPaused) L.push(`- **Kod değişiklikleri durduruldu.** Neden: ${r.status.codeChangesPaused.reason ?? "belirtilmemiş"}.`);
  else L.push("- Kod değişiklikleri açık.");
  L.push("- Durum, raporun üretildiği andaki durumdur; gün içindeki durdurma olayları aşağıda \"Güvenlik ve sınırlar\" bölümündedir.", "");

  L.push("## Dikkatinizi gerektirenler", "");
  if (r.attention.length === 0) L.push("Şu an sizden bir işlem gerektiren bir durum yok.");
  else for (const a of r.attention) L.push(`- ${a.text}`);
  L.push("");

  L.push("## Harcama", "");
  L.push("Maliyetler Claude Agent SDK'nın tahminidir; Anthropic faturasıyla birebir aynı olmayabilir. Hatalı ya da çöken çalıştırmalar, gerçek maliyet bilinmediğinde ayrılan tavan tutarı üzerinden yazılır.", "");
  L.push("| Dönem | Harcanan (tahmini) | Tavan | Doluluk |", "|---|---:|---:|---:|");
  L.push(`| Bugün (${r.date}) | ${usd(r.spend.day.spentMicros)} | ${usd(r.spend.day.capMicros)} | ${pct(r.spend.day.percent)} |`);
  L.push(`| Ay başından bu günün sonuna (${r.date.slice(0, 7)}) | ${usd(r.spend.month.spentMicros)} | ${usd(r.spend.month.capMicros)} | ${pct(r.spend.month.percent)} |`);
  L.push("", "Role göre dağılım (bu gün):", "", ...roleTable(r.spend.byRole), "");

  L.push("## Çalıştırmalar", "");
  L.push("Her çalıştırma başladığı günün raporuna yazılır. Gece yarısını aşan çalıştırma başlangıç gününde sayılır ve satırında belirtilir.", "");
  if (r.runs.length === 0) L.push("Bu gün hiç çalıştırma kaydı yok.");
  else {
    L.push(`Durumlara göre: ${r.runCountsByStatus.map((c) => `${STATUS_NAMES[c.status] ?? c.status} ${trNum(c.count)}`).join(", ")}.`, "");
    L.push("| Başlangıç | Rol | Model | Durum | Süre | Maliyet (tahmini) | Deneme (dry-run) | Sonuç |", "|---|---|---|---|---:|---:|---|---|");
    for (const run of r.runs) {
      const span = run.spansMidnight ? " (gece yarısını aştı)" : "";
      L.push(
        `| ${t(run.startedAt)} | ${run.role} | ${cell(run.model)} | ${STATUS_NAMES[run.status] ?? run.status} | ${duration(run.durationMs)}${span} | ${usd(run.costMicros)} | ${run.dryRun ? "evet" : "hayır"} | ${cell(run.summary)} |`,
      );
    }
    if (r.runs.every((x) => x.status === "refused")) L.push("", "Bu günün tüm çalıştırmaları reddedildi; hiçbir rol çalışmadı.");
  }
  L.push("");

  L.push("## İçerik", "");
  L.push("### Yayımlanan ve taslak yazılar", "");
  L.push(
    ...avail(r.content.posts, "yayımlanan ve taslak yazılar", (posts) => {
      if (posts.length === 0) return ["Bu gün yayımlanan ya da taslak olarak yazılan yazı yok."];
      return [
        "| Saat | Durum | Slug | Dil | Tür |",
        "|---|---|---|---|---|",
        ...posts.map((p) => `| ${t(p.at)} | ${p.status === "published" ? "yayımlandı" : "taslak"} | ${cell(p.slug)} | ${LANGUAGE_NAMES[p.language]} | ${cell(p.type)} |`),
      ];
    }),
  );
  L.push("", "### Doğrulayıcının reddettiği taslaklar", "");
  L.push(
    ...avail(r.content.rejections, "doğrulayıcı kararları", (list) => {
      if (list.length === 0) return ["Bu gün doğrulayıcı reddi yok."];
      return capped(list, (v) => `- ${t(v.at)}, ${v.topic} (${v.draftPath}), deneme ${v.attempt}. Gerekçeler: ${v.reasons.length ? v.reasons.map((x, i) => `(${i + 1}) ${x}`).join(" ") : "gerekçe kaydedilmemiş"}`);
    }),
  );
  if (r.content.dryRun || r.content.wouldPublish.length > 0) {
    L.push("", "### Deneme modu: yayımlanmış olacaktı", "");
    if (r.content.dryRun) L.push("Ajan deneme modunda (AGENT_DRY_RUN=true): hiçbir şey yayımlanmadı. Aşağıdaki taslaklar doğrulayıcıdan geçti ve yayımlanmış olacaktı.", "");
    if (r.content.wouldPublish.length === 0) L.push("Bu gün yayımlanacak onaylı taslak yok.");
    else {
      const money = (n: number | null) => (n === null ? "bilinmiyor" : usd(Math.round(n * 1_000_000)));
      L.push(...capped(r.content.wouldPublish, (w) => `- ${t(w.at)}, ${w.topicId === null ? "konu" : `konu #${w.topicId}`} (${w.action}): ${w.paths.length ? w.paths.join(", ") : "dosya yok"}; maliyet ${money(w.bookedUsd)} (SDK tahmini: ${money(w.reportedUsd)})`));
    }
  }
  if (r.content.pipeline.length > 0) {
    L.push("", "### İçerik hattı kayıtları", "");
    L.push(...capped(r.content.pipeline, (e) => `- ${t(e.at)}, ${e.label}: ${e.detail}`));
  }
  L.push("", "### Taranan konular ve puanları", "");
  L.push(
    ...avail(r.content.topics, "taranan konular", (list) => {
      if (list.length === 0) return ["Bu gün sıraya yeni konu eklenmedi."];
      return capped(list, (x) => `- ${trNum(x.score, x.score % 1 === 0 ? 0 : 1)} puan: ${x.title} (durum: ${TOPIC_STATUS[x.status] ?? x.status})`);
    }),
  );
  L.push("", "### Konu sırası", "");
  L.push(...avail(r.content.queueLength, "konu sırasının uzunluğu", (n) => [`Sırada bekleyen konu sayısı: ${trNum(n)}.`]), "");

  L.push("## Kaynaklar", "");
  L.push(`Kayıtlı kaynak: ${trNum(r.sources.registered)} (etkin: ${trNum(r.sources.enabled)}). Kaynak sağlığı raporun üretildiği andaki durumdur.`, "");
  L.push(...avail(r.sources.scans, "yapılan kaynak taraması sayısı", (n) => [`Bu gün yapılan tarama: ${trNum(n)}.`]));
  L.push(...avail(r.sources.newItems, "yeni bulunan öğe sayısı", (n) => [`Bu gün bulunan yeni öğe: ${trNum(n)}.`]), "");
  if (r.sources.failing.length === 0) L.push("3 gün ya da daha uzun süredir hata veren kaynak yok.");
  else {
    L.push("3 gün ya da daha uzun süredir hata veren kaynaklar:", "");
    for (const s of r.sources.failing) {
      const span =
        s.daysFailing !== null && s.failingSince
          ? `${s.daysFailing} gündür hata veriyor (ilk hata: ${dateTime(new Date(s.failingSince), tz, true)})`
          : s.daysSinceSuccess === null
            ? "hiç başarılı tarama yok"
            : `${s.daysSinceSuccess} gündür başarılı tarama yok`;
      L.push(`- ${s.name} (${s.url}): ${span}, ardışık ${s.consecutiveFailures} hata${s.lastError ? `; son hata: ${s.lastError}` : ""}`);
    }
  }
  L.push("");

  L.push("## Güvenlik ve sınırlar", "");
  for (const cat of Object.keys(CATEGORY_LABELS) as SecurityCategory[]) {
    L.push(`- ${CATEGORY_LABELS[cat]}: ${trNum(r.security.counts[cat])}`);
  }
  L.push(`- Sistem durdurulmuşken reddedilen çalıştırma isteği: ${trNum(r.security.refusedWhileHalted)}`, "");
  if (r.security.entries.length === 0) L.push("Bu gün güvenlik ya da sınır olayı kaydedilmedi: yetki reddi, ağaç ihlali, bütçe durdurması, durdurma ve geri alma sayısı 0.");
  else {
    L.push("| Saat | Rol | Olay | Ne denendi / ne oldu |", "|---|---|---|---|");
    for (const e of r.security.entries) {
      L.push(`| ${t(e.at)} | ${e.role ?? "-"} | ${CATEGORY_LABELS[e.category]} | ${cell(e.what)} |`);
    }
  }
  L.push("");

  if (r.warnings.length) {
    L.push("## Veri uyarıları", "");
    for (const w of r.warnings) L.push(`- ${w}`);
    L.push("");
  }
  return `${L.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

export function renderMonthly(r: MonthlyReport): string {
  const tz = r.timeZone;
  const L: string[] = [];
  L.push(`# Model Ledger aylık rapor: ${r.month}`, "");
  L.push(`Saat dilimi: ${tz}. Kapsam: ${dateTime(new Date(r.windowStart), tz, true)} (dahil) ile ${dateTime(new Date(r.windowEnd), tz, true)} (hariç) arası.`);
  L.push("Bu rapor yapay zeka çağrısı yapılmadan, yalnızca depodaki kayıtlardan üretilmiştir.", "");

  L.push("## Harcama", "");
  L.push("Maliyetler Claude Agent SDK'nın tahminidir; Anthropic faturasıyla birebir aynı olmayabilir.", "");
  L.push(`Ay boyunca harcanan: ${usd(r.spend.spentMicros)} / aylık tavan ${usd(r.spend.capMicros)} (${pct(r.spend.percent)}).`, "");
  L.push(...roleTable(r.spend.byRole), "");

  L.push("## Yazılar", "");
  L.push(
    ...avail(r.posts, "yayımlanan ve taslak yazılar", (p) => [
      ...p.published.map((x) => `- ${LANGUAGE_NAMES[x.language]} yayımlanan yazı: ${trNum(x.count)}`),
      `- Taslak olarak kalan: ${trNum(p.drafted)}`,
    ]),
    "",
  );

  L.push(...renderSearchSection(r.search));

  L.push("## Doğrulama", "");
  L.push(
    ...avail(r.verification, "doğrulayıcı kararları", (v) => [
      `- Onaylanan: ${trNum(v.approved)}`,
      `- Reddedilen: ${trNum(v.rejected)}`,
      v.rejectionRatePercent === null ? "- Ret oranı: hesaplanamadı (bu ay doğrulama kararı yok)" : `- Ret oranı: ${pct(v.rejectionRatePercent)}`,
    ]),
    "",
  );

  L.push("## Çalıştırmalar", "");
  if (r.totalRuns === 0) L.push("Bu ay hiç çalıştırma kaydı yok.");
  else {
    L.push(`Toplam ${trNum(r.totalRuns)} çalıştırma. Durumlara göre:`, "");
    for (const c of r.runsByStatus) L.push(`- ${STATUS_NAMES[c.status] ?? c.status}: ${trNum(c.count)}`);
  }
  L.push("", "## En sık görülen başarısızlık nedenleri", "");
  if (r.failureReasons.length === 0) L.push("Bu ay başarısız ya da reddedilen çalıştırma yok.");
  else for (const f of r.failureReasons) L.push(`- ${trNum(f.count)} kez: ${f.reason}`);

  L.push("", "## Sistemin durdurulduğu günler", "");
  if (r.haltedDays.length === 0) L.push("Bu ay sistem hiç durdurulmadı.");
  else L.push(`${trNum(r.haltedDays.length)} gün: ${r.haltedDays.join(", ")}.`);
  if (r.currentlyHalted) L.push("", "**Sistem şu anda durdurulmuş durumda.**");
  L.push("");

  if (r.warnings.length) {
    L.push("## Veri uyarıları", "");
    for (const w of r.warnings) L.push(`- ${w}`);
    L.push("");
  }
  return `${L.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
