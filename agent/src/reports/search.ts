/**
 * The search section of the monthly report (spec: success metric = average position of the bare
 * query "openai" in Turkey and in the US; milestones: indexed -> long-tail queries in the top 10 ->
 * bare query in the top 50 -> top 20 -> top 10).
 *
 * Pure functions of stored snapshots (src/gsc), no model, no clock. Days are Search Console days
 * (Pacific time); the report month is the calendar month of those day strings.
 *
 * Position is an average rank and LOWER IS BETTER: a change of position from 14,2 to 10,8 is an
 * improvement of 3,4 places. The wording below never calls a decrease of the number a "drop".
 */
import { addDays, dayRange } from "../gsc/dates.js";
import type { IndexStatusRecord, SearchDayRecord, SearchRunRecord } from "../store/types.js";
import { mdCode, oneLine, trNum } from "./format.js";
import { addMonths, daysInMonth } from "./time.js";
import type { Availability } from "./types.js";

/** What the store holds for the month and the one before it. */
export interface SearchRaw {
  month: string;
  targetQuery: string;
  countries: string[];
  /** Days from the first day of the previous month through the last day of the month. */
  days: SearchDayRecord[];
  runs: SearchRunRecord[];
  /** Latest status per URL as of the last day of the month. */
  indexStatuses: IndexStatusRecord[];
}

export interface PeriodStat {
  /** Days in the period with at least one impression of the target query. */
  days: number;
  clicks: number;
  impressions: number;
  /** Impression-weighted average position; null when there were no impressions. Lower is better. */
  position: number | null;
}

export type MilestoneState = "reached" | "not_reached" | "unknown";

export interface MarketReport {
  country: string;
  label: string;
  month: PeriodStat;
  /** Days 1-7; null when not all of those days are stored. */
  firstWeek: PeriodStat | null;
  /** The last 7 days of the month; null when not all of them are stored (month incomplete). */
  lastWeek: PeriodStat | null;
  previousMonth: PeriodStat | null;
  /** previousMonth.position minus month.position is the improvement; negative delta = better. */
  change: { delta: number; direction: "improved" | "worsened" | "unchanged"; previousPosition: number; currentPosition: number } | null;
  milestones: { longTailTop10: MilestoneState; top50: MilestoneState; top20: MilestoneState; top10: MilestoneState };
  topQueries: TopAggregate[];
}

export interface TopAggregate {
  key: string;
  clicks: number;
  impressions: number;
  position: number;
  days: number;
}

export interface SearchReport {
  targetQuery: string;
  month: string;
  coverage: {
    firstDay: string;
    lastDay: string;
    daysStored: number;
    daysInMonth: number;
    /** Last stored day of the month. */
    dataThrough: string | null;
    missingDays: string[];
    complete: boolean;
  };
  previousMonthComplete: boolean;
  markets: MarketReport[];
  index: {
    indexed: number;
    inspected: number;
    sitemapSize: number | null;
    milestone: MilestoneState;
    /** Whether a run recorded the sitemap's URL list (only URLs in it are counted). */
    sitemapListKnown: boolean;
  };
  topPages: TopAggregate[];
  lastRun: { runDay: string; status: string; errors: string[] } | null;
}

const LABELS: Record<string, string> = { TUR: "Türkiye", USA: "ABD" };
const TOP_N = 10;
const WEEK = 7;

/** A stored position Search Console could have sent (>= 1). Anything else is an invalid row, skipped (never averaged as 0). */
const validPosition = (p: number): boolean => Number.isFinite(p) && p >= 1;

/** The one-decimal value the report shows (trNum(x, 1) is built on toFixed(1)). Milestones compare this value. */
export const shownPosition = (p: number): number => Number(p.toFixed(1));

function stat(days: SearchDayRecord[], country: string, targetQuery: string): PeriodStat {
  const target = targetQuery.toLowerCase();
  let clicks = 0;
  let impressions = 0;
  let weighted = 0;
  let withData = 0;
  for (const d of days) {
    const rows = d.target.filter((r) => r.country === country && r.query.toLowerCase() === target && r.impressions > 0 && validPosition(r.position));
    if (rows.length) withData++;
    for (const r of rows) {
      clicks += r.clicks;
      impressions += r.impressions;
      weighted += r.position * r.impressions;
    }
  }
  return { days: withData, clicks, impressions, position: impressions > 0 ? weighted / impressions : null };
}

function aggregate(days: SearchDayRecord[], kind: "query" | "page", country: string): TopAggregate[] {
  const map = new Map<string, { clicks: number; impressions: number; weighted: number; days: Set<string> }>();
  for (const d of days) {
    for (const r of d.top) {
      if (r.kind !== kind || r.country !== country || !validPosition(r.position)) continue;
      const g = map.get(r.key) ?? { clicks: 0, impressions: 0, weighted: 0, days: new Set<string>() };
      g.clicks += r.clicks;
      g.impressions += r.impressions;
      g.weighted += r.position * r.impressions;
      g.days.add(d.day);
      map.set(r.key, g);
    }
  }
  return [...map.entries()]
    .map(([key, g]) => ({ key, clicks: g.clicks, impressions: g.impressions, position: g.impressions ? g.weighted / g.impressions : 0, days: g.days.size }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.key.localeCompare(b.key, "en"));
}

const complete = (d: SearchDayRecord): boolean => d.targetFetchedAt !== null && d.queriesFetchedAt !== null && d.pagesFetchedAt !== null;

export function buildSearchReport(raw: SearchRaw): Availability<SearchReport> {
  const firstDay = `${raw.month}-01`;
  const dim = daysInMonth(raw.month);
  const lastDay = `${raw.month}-${String(dim).padStart(2, "0")}`;
  const prevMonth = addMonths(raw.month, -1);
  const inMonth = raw.days.filter((d) => d.day >= firstDay && d.day <= lastDay && d.targetFetchedAt !== null);
  const inPrev = raw.days.filter((d) => d.day.startsWith(prevMonth) && d.targetFetchedAt !== null);

  if (inMonth.length === 0) {
    const lastRun = raw.runs.filter((r) => r.runDay <= lastDay).at(-1);
    const why =
      lastRun?.status === "unavailable"
        ? `Search Console'a bağlanılamadı: ${lastRun.reason ?? "neden kaydedilmemiş"}`
        : lastRun && lastRun.status !== "ok"
          ? `günlük işin son çalışması ${lastRun.runDay} günü "${lastRun.status}" durumunda bitti`
          : "bu ay için hiç anlık görüntü kaydedilmemiş (Search Console henüz bağlı değil ya da mülkte henüz veri yok)";
    return { available: false, missing: why };
  }

  const stored = new Set(inMonth.map((d) => d.day));
  const missingDays = dayRange(firstDay, lastDay).filter((d) => !stored.has(d));
  const isComplete = missingDays.length === 0 && inMonth.every(complete);
  const hasAll = (from: string, to: string): boolean => dayRange(from, to).every((d) => stored.has(d));
  const within = (from: string, to: string): SearchDayRecord[] => inMonth.filter((d) => d.day >= from && d.day <= to);

  const weekEnd = `${raw.month}-07`;
  const lastWeekStart = addDays(lastDay, -(WEEK - 1));

  // Only URLs in the sitemap the latest run read count (a URL that left the sitemap is not a page
  // of the site any more); without a recorded URL list the index figures are unknown.
  const sitemapUrls = raw.runs.filter((r) => Array.isArray(r.sitemapUrls)).at(-1)?.sitemapUrls ?? null;
  const inSitemap = sitemapUrls ? new Set(sitemapUrls) : null;
  const statuses = inSitemap ? raw.indexStatuses.filter((s) => inSitemap.has(s.url)) : [];
  const indexed = statuses.filter((s) => s.verdict === "PASS").length;
  const sitemapSize = sitemapUrls ? sitemapUrls.length : (raw.runs.filter((r) => r.sitemapSize !== null).at(-1)?.sitemapSize ?? null);
  const indexMilestone: MilestoneState = statuses.length === 0 ? "unknown" : indexed > 0 ? "reached" : "not_reached";

  const markets: MarketReport[] = raw.countries.map((country) => {
    const month = stat(inMonth, country, raw.targetQuery);
    const previous = inPrev.length ? stat(inPrev, country, raw.targetQuery) : null;
    const hasPrev = previous !== null && previous.position !== null;
    let change: MarketReport["change"] = null;
    if (month.position !== null && hasPrev) {
      const delta = month.position - previous.position!;
      // One decimal is what the report shows; a smaller move is "unchanged".
      const rounded = Math.round(delta * 10) / 10;
      change = { delta, direction: rounded < 0 ? "improved" : rounded > 0 ? "worsened" : "unchanged", previousPosition: previous.position!, currentPosition: month.position };
    }
    const topQueries = aggregate(inMonth, "query", country);
    const longTail = topQueries.filter((q) => q.key.toLowerCase() !== raw.targetQuery.toLowerCase());
    const hasQueryData = inMonth.some((d) => d.queriesFetchedAt !== null);
    // Compared with the value the report shows (one decimal), so "10,0" and "ilk 10" never disagree.
    const at = (n: number): MilestoneState => (month.position !== null && shownPosition(month.position) <= n ? "reached" : "not_reached");
    return {
      country,
      label: LABELS[country] ?? country,
      month,
      firstWeek: hasAll(firstDay, weekEnd) ? stat(within(firstDay, weekEnd), country, raw.targetQuery) : null,
      lastWeek: hasAll(lastWeekStart, lastDay) ? stat(within(lastWeekStart, lastDay), country, raw.targetQuery) : null,
      previousMonth: previous,
      change,
      milestones: {
        longTailTop10: !hasQueryData ? "unknown" : longTail.some((q) => q.impressions > 0 && shownPosition(q.position) <= 10) ? "reached" : "not_reached",
        top50: at(50),
        top20: at(20),
        top10: at(10),
      },
      topQueries: topQueries.slice(0, TOP_N),
    };
  });

  const lastRun = raw.runs.at(-1);
  return {
    available: true,
    value: {
      targetQuery: raw.targetQuery,
      month: raw.month,
      coverage: {
        firstDay,
        lastDay,
        daysStored: stored.size,
        daysInMonth: dim,
        dataThrough: [...stored].sort().at(-1) ?? null,
        missingDays,
        complete: isComplete,
      },
      previousMonthComplete: inPrev.length >= daysInMonth(prevMonth),
      markets,
      index: { indexed, inspected: statuses.length, sitemapSize, milestone: indexMilestone, sitemapListKnown: inSitemap !== null },
      topPages: aggregate(inMonth, "page", "").slice(0, TOP_N),
      lastRun: lastRun ? { runDay: lastRun.runDay, status: lastRun.status, errors: lastRun.errors.slice(0, 3) } : null,
    },
  };
}

// ---- Rendering ------------------------------------------------------------

const periodCell = (s: PeriodStat | null, why: string): string => (s === null ? why : s.position === null ? "gösterim yok" : `${trNum(s.position, 1)} (${trNum(s.days)} gün)`);
const STATE: Record<MilestoneState, string> = { reached: "ulaşıldı", not_reached: "ulaşılmadı", unknown: "bilinmiyor (veri yok)" };

function changeCell(m: MarketReport): string {
  if (!m.change) return m.previousMonth === null ? "karşılaştırılamaz (önceki ay verisi yok)" : "karşılaştırılamaz (bir ayda gösterim yok)";
  const { delta, direction, previousPosition, currentPosition } = m.change;
  const amount = trNum(Math.abs(delta), 1);
  const span = `${trNum(previousPosition, 1)} → ${trNum(currentPosition, 1)}`;
  if (direction === "improved") return `iyileşti: ${amount} sıra yukarı çıktı (${span})`;
  if (direction === "worsened") return `kötüleşti: ${amount} sıra aşağı indi (${span})`;
  return `değişmedi (${span})`;
}

function topTable(rows: TopAggregate[], head: string): string[] {
  if (rows.length === 0) return ["Bu ay için kayıt yok.", ""];
  const out = [`| # | ${head} | Tıklama | Gösterim | Ort. pozisyon |`, "|---:|---|---:|---:|---:|"];
  rows.forEach((r, i) => out.push(`| ${i + 1} | ${mdCode(r.key, head === "Sayfa" ? 160 : 100)} | ${trNum(r.clicks)} | ${trNum(r.impressions)} | ${trNum(r.position, 1)} |`));
  out.push("");
  return out;
}

export function renderSearchSection(search: Availability<SearchReport>): string[] {
  const L: string[] = ["## Arama görünürlüğü (Google Search Console)", ""];
  if (!search.available) {
    L.push(`Bu ay için arama verisi yok: ${oneLine(search.missing, 300)}. Aşağıdaki göstergeler hesaplanmadı; hiçbiri sıfır olarak yorumlanmamalıdır.`, "");
    return L;
  }
  const s = search.value;
  const c = s.coverage;
  L.push(
    `Başarı ölçütü: "${s.targetQuery}" sorgusunun ortalama pozisyonu. **Pozisyon bir sıra numarasıdır: sayı küçüldükçe sıralama iyidir** (1 = ilk sonuç). Pozisyonun sayısı azaldıysa sıralama iyileşmiştir, arttıysa kötüleşmiştir.`,
    "Günler Search Console'un Pasifik saatine göre günleridir; veri 2-3 gün gecikmeyle kesinleşir. Aylık pozisyon, günlük pozisyonların gösterim sayısıyla ağırlıklı ortalamasıdır.",
    "",
  );
  if (c.complete) L.push(`Veri kapsamı: ayın ${trNum(c.daysInMonth)} gününün tamamı kayıtlı.`, "");
  else {
    const shown = c.missingDays.slice(0, 10).join(", ");
    L.push(
      `**Bu ayın verisi eksik:** ${trNum(c.daysInMonth)} günün ${trNum(c.daysStored)} günü kayıtlı (son veri günü: ${c.dataThrough ?? "yok"}). Eksik günler: ${shown}${c.missingDays.length > 10 ? ` ve ${trNum(c.missingDays.length - 10)} gün daha` : ""}. Aşağıdaki sayılar yalnızca kayıtlı günleri kapsar; ay tamamlanmadığı için karşılaştırmalar kesin değildir.`,
      "",
    );
  }
  if (s.lastRun && s.lastRun.status !== "ok") {
    L.push(`Günlük işin son çalışması (${s.lastRun.runDay}) "${s.lastRun.status}" durumunda bitti${s.lastRun.errors.length ? `: ${s.lastRun.errors.map((e) => mdCode(e, 160)).join("; ")}` : ""}.`, "");
  }

  const m = s.markets;
  const row = (name: string, f: (x: MarketReport) => string): string => `| ${name} | ${m.map(f).join(" | ")} |`;
  L.push(`### "${s.targetQuery}" sorgusu: pazar karşılaştırması`, "");
  L.push(`| Gösterge | ${m.map((x) => x.label).join(" | ")} |`, `|---|${m.map(() => "---:").join("|")}|`);
  L.push(row("Aylık ortalama pozisyon", (x) => periodCell(x.month, "veri yok")));
  L.push(row("İlk hafta (1-7. gün)", (x) => periodCell(x.firstWeek, "veri eksik")));
  L.push(row("Son hafta (son 7 gün)", (x) => periodCell(x.lastWeek, c.complete ? "veri eksik" : "ay tamamlanmadı")));
  L.push(row("Önceki ay ortalaması", (x) => periodCell(x.previousMonth, "veri yok") + (x.previousMonth && !s.previousMonthComplete ? " (eksik ay)" : "")));
  L.push(row("Önceki aya göre değişim", changeCell));
  L.push(row("Tıklama", (x) => (x.month.position === null ? "gösterim yok" : trNum(x.month.clicks))));
  L.push(row("Gösterim", (x) => (x.month.position === null ? "gösterim yok" : trNum(x.month.impressions))));
  L.push("");

  L.push("### Dizinleme", "");
  const ix = s.index;
  if (!ix.sitemapListKnown) L.push("Site haritasının URL listesi kayıtlı değil; dizindeki sayfa sayısı yalnızca site haritasındaki URL’ler sayılarak hesaplanır, bu yüzden bilinmiyor.", "");
  else if (ix.inspected === 0) L.push("URL denetimi sonucu henüz yok; kaç sayfanın dizinde olduğu bilinmiyor.", "");
  else {
    L.push(
      `Dizinde görünen sayfa: ${trNum(ix.indexed)} / ${ix.sitemapSize === null ? "site haritası boyutu bilinmiyor" : `${trNum(ix.sitemapSize)} site haritası URL'si`}. Şimdiye kadar denetlenen URL sayısı: ${trNum(ix.inspected)}.`,
    );
    if (ix.sitemapSize !== null && ix.inspected < ix.sitemapSize) L.push(`Kalan ${trNum(ix.sitemapSize - ix.inspected)} URL henüz denetlenmedi (günlük kota nedeniyle sırayla denetlenir); dizindeki sayfa sayısı bu yüzden en az bu kadardır.`);
    L.push("");
  }

  L.push("### Ara hedefler", "");
  L.push(`| Aşama | ${m.map((x) => x.label).join(" | ")} |`, `|---|${m.map(() => "---").join("|")}|`);
  L.push(`| 1. Dizine girme (en az bir sayfa) | ${m.map(() => STATE[ix.milestone]).join(" | ")} |`);
  L.push(`| 2. Uzun kuyruk sorgularda ilk 10 (ayın ortalaması) | ${m.map((x) => STATE[x.milestones.longTailTop10]).join(" | ")} |`);
  L.push(`| 3. "${s.targetQuery}" için ilk 50 | ${m.map((x) => STATE[x.milestones.top50]).join(" | ")} |`);
  L.push(`| 4. "${s.targetQuery}" için ilk 20 | ${m.map((x) => STATE[x.milestones.top20]).join(" | ")} |`);
  L.push(`| 5. "${s.targetQuery}" için ilk 10 | ${m.map((x) => STATE[x.milestones.top10]).join(" | ")} |`);
  L.push(
    "",
    `Aşama 3-5, bu ayın aylık ortalama pozisyonuna bakar; karşılaştırma tabloda gösterilen bir ondalıklı değerle yapılır (örneğin 10,04 tabloda 10,0 görünür ve ilk 10 sayılır). Konumu 1'den küçük ya da sayı olmayan satırlar geçersiz sayılır ve ortalamaya girmez. Aşama 2, her gün kaydedilen en çok tıklanan sorgular içinde "${s.targetQuery}" dışında ortalama pozisyonu 10 veya daha iyi olan bir sorgu olup olmadığına bakar; listede olmayan sorgular görülmez.`,
    "",
  );

  for (const x of m) {
    L.push(`### En çok görünen sorgular: ${x.label}`, "", "Sorgu metinleri Google'dan gelen dış veridir; kod biçiminde, kısaltılmış ve zararsız hale getirilmiş olarak gösterilir.", "");
    L.push(...topTable(x.topQueries, "Sorgu"));
  }
  L.push("### En çok görünen sayfalar (tüm ülkeler)", "");
  L.push(...topTable(s.topPages, "Sayfa"));
  return L;
}
