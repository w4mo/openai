/**
 * Pure report builders: ReportInputs in, DailyReport / MonthlyReport out.
 * No clock, no I/O, no randomness; every list has an explicit sort order so the
 * same inputs always give the same output.
 */
import { ROLE_IDS, type RoleId } from "../roles/ids.js";
import type { AgentEvent, RunRecord, RunStatus } from "../store/types.js";
import { redact } from "../util/redact.js";
import { oneLine, percentOf, STATUS_NAMES, trNum, usd } from "./format.js";
import { addDays, dayKeyOf } from "./time.js";
import { codedReason, haltReasonText, reasonOrModel } from "./reasons.js";
import { buildSearchReport } from "./search.js";
import { pipelineEventRows, wouldPublishRows } from "./pipeline-events.js";
import type {
  Availability,
  AttentionItem,
  DailyReport,
  FailingSource,
  MonthlyReport,
  ReportInputs,
  RoleSpend,
  RunRow,
  SecurityCategory,
  SecurityEntry,
} from "./types.js";

const STATUS_ORDER: RunStatus[] = ["succeeded", "failed", "budget_exceeded", "violation", "crashed", "refused", "running"];
const ATTENTION_CAP_PERCENT = 80;
const BROKEN_SOURCE_DAYS = 3;
const MAX_ENTRY_CHARS = 400;

const byTime = <T extends { startedAt?: Date; createdAt?: Date; id: string | number }>(a: T, b: T): number => {
  const ta = (a.startedAt ?? a.createdAt)!.getTime();
  const tb = (b.startedAt ?? b.createdAt)!.getTime();
  return ta - tb || String(a.id).localeCompare(String(b.id), "en");
};

const inWindow = (t: Date, from: Date, to: Date): boolean => t >= from && t < to;
const isoOf = (d: Date): string => d.toISOString();

function countByStatus(runs: RunRecord[]): Array<{ status: RunStatus; count: number }> {
  const counts = new Map<RunStatus, number>();
  for (const r of runs) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  return STATUS_ORDER.filter((s) => counts.has(s)).map((status) => ({ status, count: counts.get(status)! }));
}

function roleSpend(runs: RunRecord[]): RoleSpend[] {
  return ROLE_IDS.map((role) => {
    const mine = runs.filter((r) => r.role === role);
    return {
      role,
      runs: mine.length,
      inputTokens: mine.reduce((s, r) => s + r.usage.inputTokens, 0),
      outputTokens: mine.reduce((s, r) => s + r.usage.outputTokens, 0),
      cacheReadTokens: mine.reduce((s, r) => s + r.usage.cacheReadTokens, 0),
      cacheCreationTokens: mine.reduce((s, r) => s + r.usage.cacheCreationTokens, 0),
      costMicros: mine.reduce((s, r) => s + r.costMicros, 0),
    };
  });
}

function eventDetails(e: AgentEvent): Record<string, unknown> {
  return e.details && typeof e.details === "object" && !Array.isArray(e.details) ? (e.details as Record<string, unknown>) : {};
}

const REFUSAL_TEXT: Record<string, string> = {
  daily_cap: "günlük bütçe tavanı aşılacağı için reddedildi",
  monthly_cap: "aylık bütçe tavanı aşılacağı için reddedildi; sistem durduruldu",
  halted: "sistem durdurulmuş olduğu için reddedildi",
  workspace_busy: "çalışma kopyası başka bir işte olduğu için reddedildi (yeniden denenir)",
};

/** Why a refused run was refused: a coded refusal in the audit log, else the run row's reason, else the log's event types. */
function refusalReason(run: RunRecord, events: AgentEvent[]): string {
  const mine = events.filter((e) => e.runId === run.id);
  const coded = mine.find((e) => e.type === "budget_refused" && eventDetails(e).code === "budget/unit-does-not-fit");
  if (coded) return codedReason(coded.message) ?? REFUSAL_TEXT[run.refusalReason ?? "daily_cap"] ?? "reddedildi";
  if (run.refusalReason && REFUSAL_TEXT[run.refusalReason]) return REFUSAL_TEXT[run.refusalReason]!;
  if (mine.some((e) => e.type === "budget_refused")) return "günlük bütçe tavanı aşılacağı için reddedildi";
  if (mine.some((e) => e.type === "system_halted")) return "aylık bütçe tavanı aşılacağı için reddedildi; sistem durduruldu";
  return "reddedildi (neden kayıtlı değil)";
}

function runSummary(run: RunRecord, events: AgentEvent[]): string {
  if (run.status === "refused") return oneLine(refusalReason(run, events));
  if (run.status === "running") return "bitiş kaydı yok (çalışıyor ya da süreç ölmüş olabilir)";
  const o = run.outcome && typeof run.outcome === "object" ? (run.outcome as Record<string, unknown>) : {};
  const rolledBack = o.rolledBack === true ? "; değişiklikler geri alındı" : "";
  if (run.status !== "succeeded") return oneLine(`${run.error ?? STATUS_NAMES[run.status] ?? run.status}${rolledBack}`);
  const changed = Array.isArray(o.changedPaths) ? o.changedPaths.length : null;
  const denials = typeof o.denials === "number" ? o.denials : null;
  const parts = ["tamamlandı"];
  if (changed !== null) parts.push(`${trNum(changed)} dosya değişikliği`);
  if (denials !== null) parts.push(`${trNum(denials)} reddedilen araç çağrısı`);
  return parts.join("; ");
}

const CATEGORY_OF: Record<string, SecurityCategory> = {
  permission_denied: "permission_denied",
  tree_violation: "tree_violation",
  budget_refused: "budget_stop",
  run_budget_exceeded: "budget_stop",
  budget_overrun: "budget_stop",
  system_halted: "halt",
  code_changes_paused: "code_pause",
};

export function securityCategoryOf(type: string): SecurityCategory | null {
  if (type in CATEGORY_OF) return CATEGORY_OF[type]!;
  if (/revert/i.test(type)) return "revert";
  return null;
}

function describeEvent(e: AgentEvent): string {
  const d = eventDetails(e);
  const str = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));
  switch (e.type) {
    case "permission_denied": {
      const input = d.input && typeof d.input === "object" ? Object.entries(d.input as Record<string, unknown>).map(([k, v]) => `${k}=${str(v)}`).join(", ") : "";
      return `${str(d.tool ?? "araç")} çağrısı reddedildi (${str(d.code ?? "?")}): ${str(d.reason ?? e.message)}${input ? `; denenen: ${input}` : ""}`;
    }
    case "tree_violation": {
      const v = Array.isArray(d.violations) ? d.violations.map(str) : [];
      const un = Array.isArray(d.unrestorable) ? d.unrestorable.map(str) : [];
      return `izinli yolların dışında değişiklik: ${v.length ? v.join(", ") : "(yol yok)"}; geri alındı: ${d.rolledBack === true ? "evet" : "hayır"}${un.length ? `; geri alınamayan: ${un.join(", ")}` : ""}${d.treeError ? `; ağaç kontrolü hatası: ${str(d.treeError)}` : ""}`;
    }
    case "budget_refused":
      return (d.code === "budget/unit-does-not-fit" ? codedReason(e.message) : null) ?? "günlük bütçe tavanı nedeniyle çalıştırma reddedildi";
    case "run_budget_exceeded":
      return "çalıştırma, çalıştırma başına tavana ulaştığı için durduruldu";
    case "system_halted":
      return `sistem durduruldu: ${haltReasonText(e.message)}`;
    default:
      return e.message;
  }
}

function securityEntries(inputs: ReportInputs, roleOf: Map<string, RoleId>): SecurityEntry[] {
  const out: SecurityEntry[] = [];
  for (const e of [...inputs.events].sort(byTime)) {
    const category = securityCategoryOf(e.type);
    if (!category) continue;
    out.push({
      at: isoOf(e.createdAt),
      category,
      role: e.runId ? (roleOf.get(e.runId) ?? null) : null,
      runId: e.runId,
      severity: e.severity,
      what: oneLine(describeEvent(e), MAX_ENTRY_CHARS),
    });
  }
  return out;
}

function failingSources(inputs: ReportInputs): FailingSource[] {
  const reportDay = inputs.kind === "day" ? inputs.key : dayKeyOf(new Date(inputs.to.getTime() - 1), inputs.timeZone);
  const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
  const streakOf = new Map(inputs.sourceStreaks.map((s) => [s.sourceId, s]));
  // "Now" for a past report is the end of its window, so the text never depends on when it ran.
  const asOf = Math.min(inputs.to.getTime(), inputs.now.getTime());
  const out: FailingSource[] = [];
  for (const s of inputs.sources) {
    if (!s.enabled || s.consecutiveFailures === 0) continue;
    const days = s.lastSuccessAt ? Math.round(dayNumber(reportDay) - dayNumber(dayKeyOf(s.lastSuccessAt, inputs.timeZone))) : null;
    const streak = streakOf.get(s.id);
    const daysFailing = streak ? Math.floor((Math.max(asOf, streak.failingSince.getTime()) - streak.failingSince.getTime()) / 86_400_000) : null;
    // Exact from the check log when there is one; otherwise the calendar estimate.
    const broken = daysFailing !== null ? daysFailing >= BROKEN_SOURCE_DAYS : days !== null ? days >= BROKEN_SOURCE_DAYS : s.consecutiveFailures >= BROKEN_SOURCE_DAYS;
    if (!broken) continue;
    out.push({
      name: oneLine(s.name, 120),
      url: oneLine(s.url, 200),
      consecutiveFailures: s.consecutiveFailures,
      daysSinceSuccess: days,
      daysFailing,
      failingSince: streak ? isoOf(streak.failingSince) : null,
      lastError: s.lastError === null ? null : oneLine(s.lastError, 200),
    });
  }
  return out.sort((a, b) => (b.daysSinceSuccess ?? Infinity) - (a.daysSinceSuccess ?? Infinity) || a.name.localeCompare(b.name, "en") || a.url.localeCompare(b.url, "en"));
}

export function buildDailyReport(inputs: ReportInputs): DailyReport {
  const { timeZone, from, to, caps } = inputs;
  const dayRuns = inputs.runs.filter((r) => inWindow(r.startedAt, from, to)).sort(byTime);
  const monthRuns = inputs.runs.filter((r) => r.startedAt >= inputs.monthFrom && r.startedAt < to);
  const roleOf = new Map<string, RoleId>(inputs.runs.map((r) => [r.id, r.role]));

  const daySpent = dayRuns.reduce((s, r) => s + r.costMicros, 0);
  const monthSpent = monthRuns.reduce((s, r) => s + r.costMicros, 0);
  const spend = {
    day: { spentMicros: daySpent, capMicros: caps.dailyMicros, percent: percentOf(daySpent, caps.dailyMicros) },
    month: { spentMicros: monthSpent, capMicros: caps.monthlyMicros, percent: percentOf(monthSpent, caps.monthlyMicros) },
    byRole: roleSpend(dayRuns),
  };

  const runs: RunRow[] = dayRuns.map((r) => ({
    id: r.id,
    startedAt: isoOf(r.startedAt),
    role: r.role,
    model: r.model,
    status: r.status,
    durationMs: r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null,
    costMicros: r.costMicros,
    dryRun: r.dryRun,
    summary: runSummary(r, inputs.events),
    spansMidnight: r.finishedAt !== null && r.finishedAt >= to,
  }));

  const posts: Availability<DailyReport["content"]["posts"] extends Availability<infer P> ? P : never> = mapAvail(inputs.posts, (list) =>
    list
      .filter((p) => inWindow(p.at, from, to))
      .sort((a, b) => a.at.getTime() - b.at.getTime() || a.slug.localeCompare(b.slug, "en") || a.language.localeCompare(b.language))
      .map((p) => ({ slug: oneLine(p.slug, 160), language: p.language, type: oneLine(p.type, 60), status: p.status, at: isoOf(p.at) })),
  );

  const rejectedAll = mapAvail(inputs.verifications, (list) =>
    list
      .filter((v) => v.verdict === "rejected" && inWindow(v.createdAt, from, to))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.draftPath.localeCompare(b.draftPath, "en") || a.attempt - b.attempt),
  );
  const rejections = mapAvail(rejectedAll, (list) =>
    list.map((v) => ({
      at: isoOf(v.createdAt),
      topic: oneLine(v.topicTitle ?? (v.topicId !== null ? `konu #${v.topicId}` : "(konu bilinmiyor)"), 160),
      draftPath: oneLine(v.draftPath, 200),
      attempt: v.attempt,
      reasons: v.reasons.map((r) => oneLine(reasonOrModel(r), 400)),
    })),
  );

  const topics = mapAvail(inputs.topics, (list) =>
    list
      .filter((t) => inWindow(t.createdAt, from, to))
      .sort((a, b) => b.score - a.score || a.id - b.id)
      .map((t) => ({ id: t.id, title: oneLine(t.title, 160), score: t.score, status: t.status })),
  );

  const failing = failingSources(inputs);
  const entries = securityEntries(inputs, roleOf);
  const counts: Record<SecurityCategory, number> = { permission_denied: 0, tree_violation: 0, budget_stop: 0, halt: 0, code_pause: 0, revert: 0 };
  for (const e of entries) counts[e.category] += 1;

  const state = inputs.state;
  const status = {
    halted: state.halted ? { reason: state.haltedReason === null ? null : oneLine(haltReasonText(state.haltedReason), 300), since: state.haltedAt ? isoOf(state.haltedAt) : null } : null,
    codeChangesPaused: state.codeChangesPaused ? { reason: state.codeChangesPausedReason === null ? null : oneLine(state.codeChangesPausedReason, 300) } : null,
  };

  // Needs attention: only things the owner must act on.
  const attention: AttentionItem[] = [];
  if (status.halted) attention.push({ code: "halted", text: `Sistem durdurulmuş durumda (neden: ${status.halted.reason ?? "belirtilmemiş"}). Yeniden başlatmak için neden giderildikten sonra \`agent resume\` çalıştırın.` });
  if (status.codeChangesPaused) attention.push({ code: "code_paused", text: `Kod değişiklikleri durduruldu (neden: ${status.codeChangesPaused.reason ?? "belirtilmemiş"}). Sorunu inceleyip elle açmanız gerekir.` });
  if (spend.month.percent > ATTENTION_CAP_PERCENT) {
    attention.push({ code: "monthly_cap", text: `Aylık bütçenin ${pctText(spend.month.percent)} kadarı harcandı (${usd(monthSpent)} / ${usd(caps.monthlyMicros)}). Tavan dolarsa sistem durur.` });
  }
  for (const s of failing) {
    const since =
      s.daysFailing !== null
        ? `${s.daysFailing} gündür hata veriyor`
        : s.daysSinceSuccess === null
          ? "hiç başarılı tarama yok"
          : `${s.daysSinceSuccess} gündür başarılı tarama yok`;
    attention.push({ code: "source_broken", text: `Kaynak bozuk: ${s.name} (${s.url}); ${since}, ardışık ${s.consecutiveFailures} başarısız deneme${s.lastError ? `; son hata: ${s.lastError}` : ""}.` });
  }
  if (rejectedAll.available) {
    // Count rejection ROUNDS (one verifier run and attempt covers every file of the draft),
    // not per-file verdicts.
    const groups = new Map<string, { label: string; rounds: Set<string> }>();
    for (const v of rejectedAll.value) {
      const key = v.topicId !== null ? `t${v.topicId}` : `d${v.draftPath}`;
      const g = groups.get(key) ?? { label: v.topicTitle ?? (v.topicId !== null ? `konu #${v.topicId}` : v.draftPath), rounds: new Set<string>() };
      g.rounds.add(`${v.runId ?? `t${v.createdAt.getTime()}`}|${v.attempt}`);
      groups.set(key, g);
    }
    for (const g of [...groups.values()].map((x) => ({ label: x.label, n: x.rounds.size })).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "en"))) {
      attention.push({ code: "repeated_rejection", text: `Doğrulayıcı aynı konuyu bu gün ${g.n} kez reddetti: ${oneLine(g.label, 160)}.` });
    }
  }
  const injected = inputs.events.filter((e) => inWindow(e.createdAt, from, to) && e.type === "injection_screen_failed");
  if (injected.length > 0) {
    attention.push({ code: "injection_suspected", text: `Enjeksiyon taraması bu gün ${injected.length} taslağı reddetti (yazar dışarıdan gelen bir talimata uymuş olabilir). Kaynakları ve olay kaydını inceleyin.` });
  }

  for (const e of inputs.events.filter((x) => inWindow(x.createdAt, from, to) && x.type === "dry_run_broken_draft_check")) {
    const d = eventDetails(e);
    if (d.verdict === "rejected") continue;
    attention.push({ code: "broken_draft_not_rejected", text: `Deneme modu: bozuk taslak kontrolü başarısız, doğrulayıcı kasıtlı olarak bozulmuş taslağı reddetmedi (${typeof d.topicId === "number" ? `konu #${d.topicId}` : "konu"}${typeof d.mutation === "string" ? `, değişiklik: ${oneLine(d.mutation, 200)}` : ""}). Doğrulayıcı yanlış rakamı yakalayamıyor; canlıya geçmeden önce giderilmeli.` });
  }

  const warnings: string[] = [];
  if (inputs.runsTruncated) warnings.push("Depo çok sayıda çalıştırma döndürdü; en eski kayıtlar eksik olabilir, harcama toplamları düşük çıkabilir.");
  if (inputs.eventsTruncated) warnings.push("Depo çok sayıda olay döndürdü; en eski olaylar eksik olabilir.");

  return {
    date: inputs.key,
    timeZone,
    windowStart: isoOf(from),
    windowEnd: isoOf(to),
    dayLengthHours: (to.getTime() - from.getTime()) / 3_600_000,
    status,
    attention,
    spend,
    runs,
    runCountsByStatus: countByStatus(dayRuns),
    content: { posts, rejections, topics, queueLength: inputs.queueLength, pipeline: pipelineEventRows(inputs.events, from, to), wouldPublish: wouldPublishRows(inputs.events, from, to), dryRun: inputs.dryRun === true },
    sources: {
      registered: inputs.sources.length,
      enabled: inputs.sources.filter((s) => s.enabled).length,
      scans: inputs.sourceScans,
      newItems: inputs.newSourceItems,
      failing,
    },
    security: {
      counts,
      entries,
      refusedWhileHalted: dayRuns.filter((r) => r.status === "refused" && r.refusalReason === "halted").length,
    },
    warnings,
  };
}

function mapAvail<T, U>(a: Availability<T>, f: (v: T) => U): Availability<U> {
  return a.available ? { available: true, value: f(a.value) } : a;
}

const pctText = (p: number): string => `yüzde ${trNum(p, 1)}`;

/** Normalises an error so repeated failures group together (ids and numbers masked). */
export function failureKey(text: string): string {
  const masked = redact(text)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return oneLine(masked, 160);
}

/** Days (local, in the month) during which the system was halted, from the state history. */
export function haltedDaysOf(inputs: ReportInputs): string[] {
  const events = inputs.stateHistory.filter((h) => h.kind === "halted" || h.kind === "resumed").sort((a, b) => a.at.getTime() - b.at.getTime());
  const before = events.filter((e) => e.at < inputs.from).at(-1);
  let since: Date | null = before?.kind === "halted" ? inputs.from : null;
  const intervals: Array<[Date, Date]> = [];
  for (const e of events.filter((x) => inWindow(x.at, inputs.from, inputs.to))) {
    if (e.kind === "halted" && since === null) since = e.at;
    else if (e.kind === "resumed" && since !== null) {
      intervals.push([since, e.at]);
      since = null;
    }
  }
  if (since !== null) {
    const end = inputs.state.halted ? new Date(Math.min(inputs.to.getTime(), inputs.now.getTime())) : since;
    intervals.push([since, end]);
  }
  const days = new Set<string>();
  for (const [a, b] of intervals) {
    const first = dayKeyOf(a, inputs.timeZone);
    const last = dayKeyOf(new Date(Math.max(a.getTime(), b.getTime() - 1)), inputs.timeZone);
    for (let d = first; d <= last; d = addDays(d, 1)) days.add(d);
  }
  return [...days].sort();
}

export function buildMonthlyReport(inputs: ReportInputs): MonthlyReport {
  const runs = inputs.runs.filter((r) => inWindow(r.startedAt, inputs.from, inputs.to)).sort(byTime);
  const spent = runs.reduce((s, r) => s + r.costMicros, 0);

  const posts = mapAvail(inputs.posts, (list) => {
    const inMonth = list.filter((p) => inWindow(p.at, inputs.from, inputs.to));
    const published = inMonth.filter((p) => p.status === "published");
    return {
      published: (["en", "tr"] as const).map((language) => ({ language, count: published.filter((p) => p.language === language).length })),
      drafted: inMonth.filter((p) => p.status === "drafted").length,
    };
  });

  const verification = mapAvail(inputs.verifications, (list) => {
    const inMonth = list.filter((v) => inWindow(v.createdAt, inputs.from, inputs.to));
    const rejected = inMonth.filter((v) => v.verdict === "rejected").length;
    const approved = inMonth.length - rejected;
    return { approved, rejected, rejectionRatePercent: inMonth.length ? percentOf(rejected, inMonth.length) : null };
  });

  const reasons = new Map<string, number>();
  for (const r of runs) {
    let reason: string | null = null;
    if (r.status === "refused") reason = failureKey(refusalReason(r, inputs.events));
    else if (r.status !== "succeeded" && r.status !== "running") reason = failureKey(r.error ?? STATUS_NAMES[r.status] ?? r.status);
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const failureReasons = [...reasons.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, "en"))
    .slice(0, 5);

  const warnings: string[] = [];
  if (inputs.runsTruncated) warnings.push("Depo çok sayıda çalıştırma döndürdü; en eski kayıtlar eksik olabilir, harcama toplamı düşük çıkabilir.");
  if (inputs.eventsTruncated) warnings.push("Depo çok sayıda olay döndürdü; en eski olaylar eksik olabilir.");

  return {
    month: inputs.key,
    timeZone: inputs.timeZone,
    windowStart: isoOf(inputs.from),
    windowEnd: isoOf(inputs.to),
    spend: { spentMicros: spent, capMicros: inputs.caps.monthlyMicros, percent: percentOf(spent, inputs.caps.monthlyMicros), byRole: roleSpend(runs) },
    posts,
    verification,
    runsByStatus: countByStatus(runs),
    totalRuns: runs.length,
    failureReasons,
    haltedDays: haltedDaysOf(inputs),
    currentlyHalted: inputs.state.halted,
    search: inputs.search.available ? buildSearchReport(inputs.search.value) : inputs.search,
    warnings,
  };
}
