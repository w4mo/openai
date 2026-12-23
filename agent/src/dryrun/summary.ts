/**
 * `agent dry-run-summary --days N`: what the dry-run week produced, and the go/no-go checklist
 * the spec requires before real publishing is switched on (a human decision; this command only
 * reports). Inputs: the dry-run archive index (dryrun/archive.ts) and the store (every run's
 * booked cost, including the scout's; source checks). Pure apart from the inputs given.
 *
 * Go/no-go (each item passes or fails with its evidence):
 *   1. every number traceable to a source: every would-publish draft was approved with no
 *      contradicted / unverifiable / not_primary claim check and no open quotation finding;
 *   2. the verifier rejects a deliberately broken draft: at least one broken-draft check ran
 *      and every one was rejected;
 *   3. both languages complete: every would-publish post or hub change has English and Turkish;
 *   4. costs within caps: no day above the daily cap, no run above its per-run cap, and the
 *      month projected from the average day within the monthly cap;
 *   and, as a precondition, at least one draft would have been published in the window.
 */
import { periodsFor, toMicros } from "../budget.js";
import type { RoleId } from "../roles/ids.js";
import type { RunRecord, SourceCheckRecord, SourceRecord } from "../store/types.js";
import type { IndexLine, IndexRead } from "./archive.js";

export interface SummaryInput {
  lines: readonly IndexLine[];
  runs: readonly RunRecord[];
  checks: readonly SourceCheckRecord[];
  sources: readonly SourceRecord[];
  caps: { dailyUsd: number; monthlyUsd: number; perRunUsd: Record<RoleId, number> };
  from: Date;
  to: Date;
  timeZone: string;
}

export interface CheckItem {
  name: string;
  pass: boolean;
  evidence: string;
}

export interface DryRunSummary {
  window: { from: string; to: string; days: string[] };
  wouldPublish: IndexLine[];
  notPublished: IndexLine[];
  costPerDay: Array<{ day: string; totalUsd: number; totalMicros: number; byRole: Partial<Record<RoleId, number>>; runs: number }>;
  costPerArticle: { count: number; totalBookedUsd: number; averageBookedUsd: number | null; averageReportedUsd: number | null; allAttemptsUsd: number };
  sourceFailures: Array<{ source: string; failures: number; lastError: string | null; lastAt: string }>;
  /** Turkish notes about index lines that were skipped (torn last line, unreadable lines). */
  indexNotes: string[];
  checklist: CheckItem[];
  go: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const BAD_CHECKS = ["contradicted", "unverifiable", "not_primary"];

export function summarizeDryRun(input: SummaryInput): DryRunSummary {
  const { from, to, timeZone } = input;
  const inWindow = (iso: string) => {
    const t = Date.parse(iso);
    return t >= from.getTime() && t < to.getTime();
  };
  const lines = input.lines.filter((l) => l !== null && typeof l === "object" && typeof l.finishedAt === "string" && inWindow(l.finishedAt));
  const wouldPublish = lines.filter((l) => l.status === "dry_run");
  const notPublished = lines.filter((l) => l.status !== "dry_run" && l.status !== "no_topic");

  const runs = input.runs.filter((r) => r.startedAt >= from && r.startedAt < to);
  const days = new Map<string, { totalUsd: number; totalMicros: number; byRole: Partial<Record<RoleId, number>>; runs: number }>();
  for (const r of runs) {
    const day = periodsFor(r.startedAt, timeZone).day;
    const d = days.get(day) ?? { totalUsd: 0, totalMicros: 0, byRole: {}, runs: 0 };
    const c = r.costMicros / 1e6;
    // Money is summed and compared in integer micro-dollars (as stored); the USD figures are for display.
    d.totalMicros += r.costMicros;
    d.totalUsd = d.totalMicros / 1e6;
    d.byRole[r.role] = (d.byRole[r.role] ?? 0) + c;
    d.runs += 1;
    days.set(day, d);
  }
  const costPerDay = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({ day, ...d }));
  const booked = wouldPublish.map((l) => l.bookedUsd);
  const reported = wouldPublish.map((l) => l.reportedUsd).filter((x): x is number => typeof x === "number");
  const costPerArticle = {
    count: wouldPublish.length,
    totalBookedUsd: booked.reduce((a, b) => a + b, 0),
    averageBookedUsd: booked.length ? booked.reduce((a, b) => a + b, 0) / booked.length : null,
    averageReportedUsd: reported.length ? reported.reduce((a, b) => a + b, 0) / reported.length : null,
    allAttemptsUsd: lines.reduce((a, l) => a + l.bookedUsd, 0),
  };

  const byId = new Map(input.sources.map((s) => [s.id, s]));
  const fails = new Map<number, { failures: number; lastError: string | null; lastAt: Date }>();
  for (const c of input.checks.filter((x) => !x.ok && x.checkedAt >= from && x.checkedAt < to)) {
    const f = fails.get(c.sourceId) ?? { failures: 0, lastError: null, lastAt: c.checkedAt };
    f.failures += 1;
    if (c.checkedAt >= f.lastAt) {
      f.lastAt = c.checkedAt;
      f.lastError = c.error;
    }
    fails.set(c.sourceId, f);
  }
  const sourceFailures = [...fails.entries()]
    .map(([id, f]) => ({ source: byId.get(id)?.name ?? `source #${id}`, failures: f.failures, lastError: f.lastError, lastAt: f.lastAt.toISOString() }))
    .sort((a, b) => b.failures - a.failures);

  // ---- go / no-go -------------------------------------------------------------------
  const checklist: CheckItem[] = [];
  checklist.push({
    name: "at least one draft would have been published",
    pass: wouldPublish.length > 0,
    evidence: `${wouldPublish.length} approved draft(s), ${notPublished.length} run(s) that ended otherwise`,
  });
  const untraceable = wouldPublish.filter((l) => (l.quoteIssues ?? 0) > 0 || BAD_CHECKS.some((k) => (l.claimChecks?.[k] ?? 0) > 0) || !l.claimChecks || Object.keys(l.claimChecks).length === 0);
  checklist.push({
    name: "every number traceable to a source",
    pass: wouldPublish.length > 0 && untraceable.length === 0,
    evidence:
      wouldPublish.length === 0
        ? "no approved draft to judge"
        : untraceable.length === 0
          ? `all ${wouldPublish.length} approved draft(s): every claim check supported, no quotation finding (${wouldPublish.reduce((a, l) => a + (l.claimChecks?.supported ?? 0), 0)} claims checked)`
          : `${untraceable.length} draft(s) with an unsupported claim check, an open quotation finding or no claim checks: ${untraceable.map((l) => `#${l.topicId}`).join(", ")}`,
  });
  const broken = lines.map((l) => l.brokenDraftCheck).filter((b): b is NonNullable<IndexLine["brokenDraftCheck"]> => Boolean(b));
  checklist.push({
    name: "the verifier rejects a deliberately broken draft",
    pass: broken.length > 0 && broken.every((b) => b.verdict === "rejected"),
    evidence: broken.length === 0 ? "no broken-draft check ran (it runs once a day after an approval)" : broken.map((b) => `${b.mutation}: ${b.verdict}`).join("; "),
  });
  const textual = wouldPublish.filter((l) => l.paths.some((p) => /^content\/(posts|hubs)\//.test(p)));
  const oneLanguage = textual.filter((l) => !(l.languages.includes("en") && l.languages.includes("tr")));
  checklist.push({
    name: "both languages complete",
    pass: textual.length > 0 && oneLanguage.length === 0,
    evidence: textual.length === 0 ? "no approved post or hub change" : oneLanguage.length === 0 ? `all ${textual.length} post/hub change(s) in English and Turkish` : `missing a language: ${oneLanguage.map((l) => `#${l.topicId} (${l.languages.join("+") || "none"})`).join(", ")}`,
  });
  const overDay = costPerDay.filter((d) => d.totalMicros > toMicros(input.caps.dailyUsd));
  const overRun = runs.filter((r) => r.costMicros > (input.caps.perRunUsd[r.role] === undefined ? Number.POSITIVE_INFINITY : toMicros(input.caps.perRunUsd[r.role])));
  // Projected month = average ACTIVE day x 30, rounded once to whole micro-dollars (no float drift at an exact cap).
  const projectedMicros = costPerDay.length ? Math.round((costPerDay.reduce((a, d) => a + d.totalMicros, 0) * 30) / costPerDay.length) : 0;
  const avgDay = projectedMicros / 30 / 1e6;
  checklist.push({
    name: "costs within caps",
    pass: overDay.length === 0 && overRun.length === 0 && projectedMicros <= toMicros(input.caps.monthlyUsd),
    evidence: `average day ${usd(avgDay)} (cap ${usd(input.caps.dailyUsd)}), highest ${usd(Math.max(0, ...costPerDay.map((d) => d.totalUsd)))}; projected month ${usd(projectedMicros / 1e6)} (cap ${usd(input.caps.monthlyUsd)}); ${overDay.length} day(s) over the daily cap, ${overRun.length} run(s) over their per-run cap`,
  });

  // The index itself: unusable as a whole is its own NO-GO condition (Turkish, for the owner);
  // single skipped or torn lines are only reported.
  const read = input.lines as Partial<IndexRead>;
  const indexNotes: string[] = (read.problems ?? []).map((p) => (p.kind === "torn" ? `indeksin son satırı yarım kalmış (bir çökme sırasında yazılıyordu), atlandı: satır ${p.line}` : `indekste okunamayan satır atlandı: satır ${p.line}${p.kind === "not_a_record" ? " (kayıt değil)" : ""}`));
  if (read.corrupt) {
    checklist.push({ name: "dry-run arşiv indeksi sağlam", pass: false, evidence: `Arşiv indeksi (index.jsonl) bozuk: ${read.corrupt}. Sonuç güvenilir değil; indeksi inceleyip onarın ya da arşivi temizleyip yeniden başlayın.` });
  }

  const dayList: string[] = [];
  for (let t = from.getTime(); t < to.getTime(); t += 86_400_000) dayList.push(periodsFor(new Date(t), timeZone).day);
  return {
    window: { from: from.toISOString(), to: to.toISOString(), days: [...new Set(dayList)] },
    wouldPublish,
    notPublished,
    costPerDay,
    costPerArticle,
    sourceFailures,
    indexNotes,
    checklist,
    go: checklist.every((c) => c.pass),
  };
}

export function renderDryRunSummary(s: DryRunSummary): string {
  const L: string[] = [];
  L.push(`Dry-run summary ${s.window.from.slice(0, 10)} to ${s.window.to.slice(0, 10)} (${s.window.days.length} day(s))`, "");
  L.push(`Would have been published (${s.wouldPublish.length}):`);
  if (s.wouldPublish.length === 0) L.push("  none");
  for (const l of s.wouldPublish) {
    L.push(`  ${l.day} #${l.topicId ?? "-"} [${l.action ?? "new"}] ${l.title ?? ""}`);
    L.push(`      ${l.paths.join(", ")}; booked ${usd(l.bookedUsd)}${l.reportedUsd !== null ? ` (SDK ${usd(l.reportedUsd)})` : ""}; archive ${l.dir}${l.pruned ? " (pruned)" : ""}`);
  }
  L.push("", `Abandoned, rejected or failed (${s.notPublished.length}):`);
  if (s.notPublished.length === 0) L.push("  none");
  for (const l of s.notPublished) L.push(`  ${l.day} #${l.topicId ?? "-"} ${l.status}: ${(l.reason ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
  L.push("", "Cost per day (all roles, booked):");
  if (s.costPerDay.length === 0) L.push("  no runs");
  for (const d of s.costPerDay) L.push(`  ${d.day}  ${usd(d.totalUsd)}  (${Object.entries(d.byRole).map(([r, v]) => `${r} ${usd(v ?? 0)}`).join(", ")}; ${d.runs} run(s))`);
  const a = s.costPerArticle;
  L.push("", `Cost per article: ${a.count} approved, average ${a.averageBookedUsd === null ? "n/a" : usd(a.averageBookedUsd)} booked${a.averageReportedUsd === null ? "" : ` (SDK ${usd(a.averageReportedUsd)})`}; all pipeline attempts ${usd(a.allAttemptsUsd)}`);
  L.push("", `Source failures (${s.sourceFailures.length} source(s)):`);
  if (s.sourceFailures.length === 0) L.push("  none");
  for (const f of s.sourceFailures) L.push(`  ${f.source}: ${f.failures} failed check(s), last ${f.lastAt.slice(0, 16)}: ${(f.lastError ?? "").slice(0, 160)}`);
  if (s.indexNotes.length) L.push("", "Arşiv indeksi uyarıları:", ...s.indexNotes.map((n) => `  ${n}`));
  L.push("", "Go / no-go checklist:");
  for (const c of s.checklist) L.push(`  [${c.pass ? "x" : " "}] ${c.name}: ${c.evidence}`);
  L.push("", s.go ? "GO: every item passed. Switching to real publishing is still a human decision (deploy/agent/README.md)." : "NO-GO: at least one item failed. Do not switch to real publishing.");
  return L.join("\n");
}
