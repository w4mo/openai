/**
 * Content-pipeline bookkeeping for the daily report, from the audit log: topic selection
 * and its score, topics the writer abandoned (thin topics) and why, gate repair rounds,
 * topics abandoned after them, injection-screen failures, entity data changes (before/after),
 * the verifier's claim checks and injection reports, dry runs. Turkish labels; pure.
 */
import type { AgentEvent } from "../store/types.js";
import { oneLine, trNum } from "./format.js";
import { codedReason, GATE_RULES, QUOTE_RULES, reason, reasonOrModel, SCREEN_RULES, VERDICT, original } from "./reasons.js";

export interface PipelineEventRow {
  at: string;
  label: string;
  detail: string;
}

const ACTION: Record<string, string> = { new: "yeni yazı", update: "mevcut yazıyı güncelleme", entity_only: "yalnızca veri güncellemesi", hub_refresh: "şirket özeti yenileme" };
const CHECK: Record<string, string> = { supported: "doğrulandı", contradicted: "çelişiyor", unverifiable: "doğrulanamadı", not_primary: "birincil kaynak değil" };

const d = (e: AgentEvent): Record<string, unknown> => (e.details && typeof e.details === "object" && !Array.isArray(e.details) ? (e.details as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** A gate rule id: Turkish for the ones the agent adds, the id itself for the site's own rules. */
const gateRule = (id: string): string => (GATE_RULES[id] ? `${GATE_RULES[id]} (${id})` : id);
const topic = (x: Record<string, unknown>) => (typeof x.topicId === "number" ? `konu #${x.topicId}` : "konu");

function describe(e: AgentEvent): { label: string; detail: string } | null {
  const x = d(e);
  switch (e.type) {
    case "topic_selected":
      return { label: "Konu seçildi", detail: `${topic(x)}, puan ${typeof x.score === "number" ? trNum(x.score, Number.isInteger(x.score) ? 0 : 2) : str(x.score)}, eylem: ${ACTION[str(x.action)] ?? str(x.action)}${x.target && typeof x.target === "object" ? ` (${str((x.target as Record<string, unknown>).translationKey)})` : ""}. ${str(x.why) ? reason(str(x.why)) : ""}`.trimEnd() };
    case "pipeline_no_topic":
      return { label: "Konu seçilmedi", detail: str(x.reason) ? reason(str(x.reason)) : "neden kayıtlı değil" };
    case "topic_expired":
      return { label: "Konu süresi doldu", detail: `${topic(x)}: en düşük puana hiç ulaşmadı` };
    case "topic_abandoned_by_writer":
      return { label: "Yazar konuyu bıraktı", detail: `${topic(x)}: ${str(x.reason) || e.message}` };
    case "topic_abandoned":
      return {
        label: x.cause === "gate" ? "Konu bırakıldı (içerik kapısı)" : "Konu bırakıldı",
        detail: x.cause === "gate" ? `${topic(x)}: düzeltme turundan sonra da kapı hataları sürdü: ${list(x.errors).map((i) => gateRule(str((i as Record<string, unknown>).ruleId))).filter(Boolean).join(", ")}` : e.message,
      };
    case "gate_repair_requested":
      return { label: "İçerik kapısı: düzeltme turu", detail: `${topic(x)}: ${list(x.errors).length} hata (${[...new Set(list(x.errors).map((i) => gateRule(str((i as Record<string, unknown>).ruleId))))].join(", ")})` };
    case "injection_screen_failed":
      return { label: "Enjeksiyon taraması taslağı reddetti", detail: `${topic(x)}: ${list(x.findings).map((f) => { const o = f as Record<string, unknown>; return `${str(o.path)}: ${SCREEN_RULES[str(o.rule)] ?? str(o.rule)} ${codedReason(str(o.detail)) ?? original(str(o.detail), 200)}`; }).join("; ")}` };
    case "entity_change_rejected":
      return { label: "Varlık değişikliği ön kontrolde reddedildi", detail: `${str(x.path)}: ${list(x.reasons).map((r) => reason(str(r))).join("; ")}` };
    case "entity_changes_published": {
      const changes = list(x.changes).map((c) => {
        const o = c as Record<string, unknown>;
        return `${str(o.path)} ${str(o.field)}: ${str(o.before) || "(yok)"} -> ${str(o.after)}`;
      });
      return { label: "Varlık verisi değişti", detail: `${topic(x)}: ${changes.length ? changes.join("; ") : list(x.paths).map(str).join(", ")}` };
    }
    case "verification_checks": {
      const checks = x.checks && typeof x.checks === "object" ? Object.entries(x.checks as Record<string, unknown>).map(([k, n]) => `${str(n)} ${CHECK[k] ?? k}`) : [];
      const inj = list(x.injectionAttempts).map(str);
      return { label: "Doğrulayıcı iddia kontrolleri", detail: `${topic(x)}, tur ${str(x.round)}: ${checks.join(", ") || "kontrol listesi yok"}${inj.length ? `; talimat benzeri metin: ${inj.join(" | ")}` : ""}` };
    }
    case "writer_injection_notice":
      return { label: "Yazar talimat benzeri metin bildirdi", detail: `${topic(x)}: ${list(x.notices).map(str).join(" | ")}` };
    case "draft_revision_requested":
      return { label: "Doğrulayıcı düzeltme istedi", detail: `${topic(x)}: ${list(x.reasons).map((r) => reasonOrModel(str(r))).join(" | ")}` };
    case "draft_rejected":
      return { label: "Taslak iki kez reddedildi ve atıldı", detail: `${topic(x)}${str(x.title) ? ` (${str(x.title)})` : ""}: son gerekçeler: ${list(x.reasons).length ? list(x.reasons).map((r, i) => `(${i + 1}) ${reasonOrModel(str(r))}`).join(" ") : "gerekçe kaydedilmemiş"}` };
    case "pipeline_dry_run":
      return { label: "Kuru çalıştırma: onaylandı, yayımlanmadı", detail: `${topic(x)}${x.action ? `, eylem: ${ACTION[str(x.action)] ?? str(x.action)}` : ""}${x.repaired ? ", düzeltme turu yapıldı" : ""}${x.revised ? ", doğrulayıcı düzeltmesi yapıldı" : ""}` };
    case "post_change_reverted":
      return { label: "Yalnızca veri konusunda yazı değişikliği geri alındı", detail: str(x.path) };
    case "hub_change_rejected":
      return { label: "Şirket özeti değişikliği ön kontrolde reddedildi", detail: `${str(x.path)}: ${list(x.reasons).map((r) => reason(str(r))).join("; ")}` };
    case "quote_check_failed":
      return { label: "Alıntı kontrolü", detail: `${topic(x)}: ${list(x.issues).map((i) => { const o = i as Record<string, unknown>; return `${str(o.file)}: ${QUOTE_RULES[str(o.ruleId)] ?? "alıntı sorunu"} ${original(str(o.message), 200)}`; }).join(" | ")}` };
    case "verdict_incomplete":
      return { label: "Doğrulayıcı yanıtı eksik (red sayıldı)", detail: `${topic(x)}: ${list(x.problems).map((p) => reason(str(p))).join("; ")}` };
    case "verdict_inconsistent":
      return { label: "Doğrulayıcı yanıtı tutarsız (red sayıldı)", detail: `${topic(x)}: ${list(x.problems).map((p) => reason(str(p))).join("; ")}` };
    case "dry_run_broken_draft_check":
      return { label: x.verdict === "rejected" ? "Deneme: bozuk taslak reddedildi" : "Deneme: bozuk taslak REDDEDİLMEDİ", detail: `${topic(x)}: ${str(x.mutation)}; doğrulayıcı kararı: ${VERDICT[str(x.verdict)] ?? str(x.verdict)}` };
    default:
      return null;
  }
}

export const PIPELINE_EVENT_TYPES = [
  "topic_selected",
  "pipeline_no_topic",
  "topic_expired",
  "topic_abandoned_by_writer",
  "topic_abandoned",
  "gate_repair_requested",
  "injection_screen_failed",
  "entity_change_rejected",
  "entity_changes_published",
  "verification_checks",
  "writer_injection_notice",
  "draft_revision_requested",
  "draft_rejected",
  "pipeline_dry_run",
  "post_change_reverted",
  "hub_change_rejected",
  "quote_check_failed",
  "verdict_incomplete",
  "dry_run_broken_draft_check",
] as const;

export interface WouldPublishRow {
  at: string;
  topicId: number | null;
  action: string;
  paths: string[];
  bookedUsd: number | null;
  reportedUsd: number | null;
}

/** Dry run: the drafts that were approved and would have been published, with their cost. */
export function wouldPublishRows(events: readonly AgentEvent[], from: Date, to: Date): WouldPublishRow[] {
  const inRange = events.filter((e) => e.createdAt >= from && e.createdAt < to).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);
  const archived = inRange.filter((e) => e.type === "dry_run_archived");
  return inRange
    .filter((e) => e.type === "pipeline_dry_run")
    .map((e) => {
      const x = d(e);
      const a = archived.find((y) => d(y).topicId === x.topicId && y.createdAt >= e.createdAt);
      const ax = a ? d(a) : {};
      return {
        at: e.createdAt.toISOString(),
        topicId: typeof x.topicId === "number" ? x.topicId : null,
        action: ACTION[str(x.action)] ?? (str(x.action) || "yeni yazı"),
        paths: list(x.paths).map(str).filter(Boolean),
        bookedUsd: typeof ax.bookedUsd === "number" ? ax.bookedUsd : null,
        reportedUsd: typeof ax.reportedUsd === "number" ? ax.reportedUsd : null,
      };
    });
}

export function pipelineEventRows(events: readonly AgentEvent[], from: Date, to: Date): PipelineEventRow[] {
  return events
    .filter((e) => e.createdAt >= from && e.createdAt < to)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
    .flatMap((e) => {
      const r = describe(e);
      return r ? [{ at: e.createdAt.toISOString(), label: r.label, detail: oneLine(r.detail, 600) }] : [];
    });
}
