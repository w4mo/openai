/**
 * Dedupe key and queueing. The orchestrator (never the model) writes topics_queue.
 *
 *   key = company | change kind | subject | date bucket
 *
 *   subject      sorted tracked-model entity ids, or the slug of the model name exactly as
 *                written when the model is not tracked; with no model, the sorted content
 *                words of the title (stop words removed), so two phrasings of one event meet.
 *   date bucket  start date (YYYY-MM-DD) of the 7-day window containing the DETECTION time;
 *                the previous window's key is checked too, so an event seen on both sides
 *                of a window boundary is still one topic.
 *
 * Same key (or previous-window key): evidence is merged into the existing topic. A topic
 * that is already published, rejected or discarded is never re-queued by repeated
 * evidence; it is re-queued as a follow-up topic (`key#uN`) only when a new fact carries a
 * figure or date that no earlier evidence for that topic had.
 */
import type { Store, TopicRecord } from "../store/types.js";
import type { Evidence, SourceStateStore } from "../sources/state.js";
import type { QueueCandidate, VerifiedFact } from "./ingest.js";
import { hasUnseenFigure } from "./figures.js";
import { mergeTopicDetails, type TopicDetails } from "../topics/details.js";

/** The structured details persisted with a scout topic (topics/details.ts). */
export function candidateDetails(c: QueueCandidate, now: Date): TopicDetails {
  return {
    origin: "scout",
    company: c.company && c.company !== "industry" ? c.company : null,
    changeKind: c.changeKind,
    brief: c.summary,
    models: c.models.map((m) => ({ ...m })),
    importance: { level: c.importance.level, reasons: [...c.importance.reasons] },
    entityUpdate: { needed: c.entityUpdate.needed, entityIds: [...c.entityUpdate.entityIds], note: c.entityUpdate.note },
    sourceUrls: [...new Set(c.facts.map((f) => f.sourceUrl))],
    detectedAt: now.toISOString(),
  };
}

export const slug = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * Light stemming so inflected forms of one word meet ("policy" / "policies", "updates" /
 * "updated" / "updating"). Deliberately crude: it only has to map two phrasings of one event
 * to the same key, never to give a dictionary form.
 */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

const STOP = new Set(["the", "a", "an", "of", "for", "to", "in", "on", "and", "or", "is", "are", "its", "new", "now", "with", "by", "at", "from", "as", "per", "announces", "announced", "introduces", "launches", "launch", "release", "releases", "released", "update", "updates", "updated"].map(stem));

export function subjectOf(c: Pick<QueueCandidate, "models" | "title">): string {
  const keys = [...new Set(c.models.map((m) => (m.entityId ? m.entityId : slug(m.name))).filter(Boolean))].sort().slice(0, 4);
  if (keys.length > 0) return keys.join("+");
  // Stemmed, de-duplicated and SORTED: neither inflection nor word order changes the subject.
  const words = [...new Set(slug(c.title).split("-").filter((w) => w.length > 1).map(stem).filter((w) => w.length > 1 && !STOP.has(w)))].sort().slice(0, 6);
  return words.join("-") || "general";
}

const DAY = 86_400_000;
/** Start (UTC date) of the 7-day window containing `at`; windows are aligned to the Unix epoch. */
export function bucketOf(at: Date, windowsBack = 0): string {
  const w = Math.floor(at.getTime() / DAY / 7) - windowsBack;
  return new Date(w * 7 * DAY).toISOString().slice(0, 10);
}

/**
 * The subject as keys were built before the stemming change (4.R2): unstemmed words, the old
 * stop list. Topics queued before that change keep their stored keys; the lookup also tries
 * this form so a rerun after the deploy merges into them instead of queueing a duplicate.
 * (Chosen over recomputing stored keys in a migration: SQL cannot run the stemmer, and keys
 * expire with their two-week window anyway.)
 */
const LEGACY_STOP = new Set(["the", "a", "an", "of", "for", "to", "in", "on", "and", "or", "is", "are", "its", "new", "now", "with", "by", "at", "from", "as", "per", "announces", "announced", "introduces", "launches", "launch", "release", "releases", "released", "update", "updates", "updated"]);
export function legacySubjectOf(c: Pick<QueueCandidate, "models" | "title">): string {
  const keys = [...new Set(c.models.map((m) => (m.entityId ? m.entityId : slug(m.name))).filter(Boolean))].sort().slice(0, 4);
  if (keys.length > 0) return keys.join("+");
  const words = [...new Set(slug(c.title).split("-").filter((w) => w.length > 1 && !LEGACY_STOP.has(w)))].sort().slice(0, 6);
  return words.join("-") || "general";
}

/** Clocks of two scheduler processes may differ by this much; a key near a window edge looks across it. */
export const CLOCK_SKEW_MS = 10 * 60_000;

export function dedupeKeys(c: Pick<QueueCandidate, "company" | "changeKind" | "models" | "title">, now: Date): { key: string; previousKey: string; nearbyKeys: string[]; legacyKeys: string[] } {
  const prefix = `${slug(c.company) || "industry"}|${c.changeKind}|`;
  const windows = (base: string) => {
    const key = `${base}|${bucketOf(now)}`;
    const previousKey = `${base}|${bucketOf(now, 1)}`;
    const skewed = [CLOCK_SKEW_MS, -CLOCK_SKEW_MS].map((d) => `${base}|${bucketOf(new Date(now.getTime() + d))}`);
    return { key, previousKey, all: [...new Set([key, previousKey, ...skewed])] };
  };
  const cur = windows(prefix + subjectOf(c));
  const legacySubject = legacySubjectOf(c);
  const legacyKeys = legacySubject === subjectOf(c) ? [] : windows(prefix + legacySubject).all;
  return { key: cur.key, previousKey: cur.previousKey, nearbyKeys: cur.all, legacyKeys };
}

const EVIDENCE_MARK = "\n\nEvidence (";

export function renderTopicSummary(c: QueueCandidate, evidence: ReadonlyArray<Pick<VerifiedFact, "statement" | "quote" | "sourceUrl" | "effectiveDate">>): string {
  const models = c.models.length > 0 ? c.models.map((m) => (m.entityId ? `${m.entityId} (tracked)` : `${m.name} (not tracked, name as written on the page)`)).join("; ") : "none named";
  const update = c.entityUpdate.needed ? `yes${c.entityUpdate.entityIds.length ? ` (${c.entityUpdate.entityIds.join(", ")})` : ""}${c.entityUpdate.note ? `: ${c.entityUpdate.note}` : ""}` : "no";
  const head = [
    c.summary,
    "",
    `Company: ${c.company}. Change: ${c.changeKind}. Models: ${models}.`,
    `Suggested importance: ${c.importance.level}${c.importance.reasons.length ? ` (${c.importance.reasons.join("; ")})` : ""}.`,
    `Tracked entity data needs updating: ${update}.`,
  ].join("\n");
  return `${head}${renderEvidence(evidence)}`;
}

export function renderEvidence(evidence: ReadonlyArray<Pick<VerifiedFact, "statement" | "quote" | "sourceUrl" | "effectiveDate">>): string {
  const lines = evidence.map((e, i) => `${i + 1}. ${e.statement}\n   "${e.quote}"\n   source: ${e.sourceUrl}${e.effectiveDate ? ` (date on source: ${e.effectiveDate})` : ""}`);
  return `${EVIDENCE_MARK}verbatim quotes from the sources; check them against the live page before publishing):\n${lines.join("\n")}`;
}

function headerOf(summary: string | null): string {
  if (!summary) return "";
  const i = summary.indexOf(EVIDENCE_MARK);
  return i < 0 ? summary : summary.slice(0, i);
}

/**
 * A new fact is material for a closed topic when it carries a figure or date that nothing
 * already known had. Known: every stored evidence row (its quote AND the statement written
 * about it) plus `knownText` (the topic's own title and summary, which is what the published
 * post was written from). Figures are compared normalised (scout/figures.ts).
 */
export function hasNewFigure(newFacts: readonly VerifiedFact[], old: ReadonlyArray<Pick<Evidence, "quote"> & { statement?: string }>, knownText: readonly string[] = []): boolean {
  const known = [...old.flatMap((e) => [e.quote, e.statement ?? ""]), ...knownText];
  return newFacts.some((f) => hasUnseenFigure(`${f.quote} ${f.statement}`, known));
}

export type QueueAction =
  | { action: "created"; topicId: number | null; key: string; newFacts: number }
  | { action: "merged"; topicId: number; key: string; newFacts: number }
  | { action: "unchanged"; topicId: number; key: string; newFacts: 0 }
  | { action: "skipped_closed"; topicId: number; key: string; newFacts: 0; status: TopicRecord["status"] }
  | { action: "evidence_only"; topicId: number; key: string; newFacts: number; status: TopicRecord["status"] }
  | { action: "followup"; topicId: number | null; key: string; newFacts: number; of: number };

const CLOSED = new Set<TopicRecord["status"]>(["published", "rejected", "discarded"]);

export async function queueCandidate(
  deps: { store: Store; state: SourceStateStore },
  c: QueueCandidate,
  ctx: { now: Date; dryRun: boolean },
): Promise<QueueAction> {
  const { store, state } = deps;
  const { key, nearbyKeys, legacyKeys } = dedupeKeys(c, ctx.now);
  // Current window, then the previous one, then across the window edge (clock skew between runs),
  // then the same windows under the pre-stemming key form (topics queued before that change).
  let existing: TopicRecord | null = null;
  for (const k of [...nearbyKeys, ...legacyKeys]) {
    existing = await store.topicByDedupeKey(k);
    if (existing) break;
  }

  const addAll = async (topicId: number, facts: readonly VerifiedFact[]): Promise<number> => {
    let n = 0;
    for (const f of facts) {
      if (await state.addEvidence({ topicId, factHash: f.factHash, statement: f.statement, quote: f.quote, sourceUrl: f.sourceUrl, sourceId: f.sourceId, observedAt: ctx.now, effectiveDate: f.effectiveDate })) n += 1;
    }
    return n;
  };

  const create = async (k: string, title: string): Promise<QueueAction> => {
    if (ctx.dryRun) return { action: "created", topicId: null, key: k, newFacts: c.facts.length };
    const t = await store.enqueueTopic({ title, summary: renderTopicSummary(c, c.facts), score: c.score, dedupeKey: k, sourceItemIds: c.sourceItemIds, now: ctx.now, details: candidateDetails(c, ctx.now) });
    if (!t) {
      // Lost a race with another writer: merge into theirs.
      const other = await store.topicByDedupeKey(k);
      if (other) return mergeInto(other);
      throw new Error(`could not queue topic ${k}`);
    }
    await addAll(t.id, c.facts);
    return { action: "created", topicId: t.id, key: k, newFacts: c.facts.length };
  };

  const mergeInto = async (t: TopicRecord): Promise<QueueAction> => {
    const old = await state.evidenceFor(t.id);
    const have = new Set(old.map((e) => e.factHash));
    const fresh = c.facts.filter((f) => !have.has(f.factHash));
    if (fresh.length === 0) return { action: "unchanged", topicId: t.id, key: t.dedupeKey, newFacts: 0 };
    if (ctx.dryRun) return { action: "merged", topicId: t.id, key: t.dedupeKey, newFacts: fresh.length };
    await addAll(t.id, fresh);
    if (t.status === "queued") {
      const all = [...old, ...fresh.map((f) => ({ ...f }))];
      const merged = `${headerOf(t.summary)}${renderEvidence(all.map((e) => ({ statement: e.statement, quote: e.quote, sourceUrl: e.sourceUrl, effectiveDate: e.effectiveDate ?? null })))}`;
      const next = candidateDetails(c, ctx.now);
      await store.updateTopicContent(t.id, {
        summary: merged,
        score: Math.max(t.score, c.score),
        sourceItemIds: [...new Set([...t.sourceItemIds, ...c.sourceItemIds])],
        details: t.details ? mergeTopicDetails(t.details, next) : next,
      });
    }
    return { action: "merged", topicId: t.id, key: t.dedupeKey, newFacts: fresh.length };
  };

  if (!existing) return create(key, c.title);
  if (!CLOSED.has(existing.status)) return mergeInto(existing);

  // Already published, rejected or discarded.
  const old = await state.evidenceFor(existing.id);
  const have = new Set(old.map((e) => e.factHash));
  const fresh = c.facts.filter((f) => !have.has(f.factHash));
  if (fresh.length === 0) return { action: "skipped_closed", topicId: existing.id, key: existing.dedupeKey, newFacts: 0, status: existing.status };
  if (!hasNewFigure(fresh, old, [existing.title, existing.summary ?? ""])) {
    if (!ctx.dryRun) await addAll(existing.id, fresh);
    return { action: "evidence_only", topicId: existing.id, key: existing.dedupeKey, newFacts: fresh.length, status: existing.status };
  }
  // New figures: a follow-up topic (or the open follow-up that already exists).
  for (let n = 1; n <= 20; n += 1) {
    const k = `${existing.dedupeKey}#u${n}`;
    const t = await store.topicByDedupeKey(k);
    if (!t) {
      const res = await create(k, `Update: ${c.title}`.slice(0, 160));
      return { action: "followup", topicId: res.action === "created" || res.action === "followup" ? res.topicId : null, key: k, newFacts: fresh.length, of: existing.id };
    }
    if (!CLOSED.has(t.status)) {
      const res = await mergeInto(t);
      return { action: "followup", topicId: t.id, key: k, newFacts: res.newFacts, of: existing.id };
    }
    // A closed follow-up that already holds these facts: nothing new.
    const seen = new Set((await state.evidenceFor(t.id)).map((e) => e.factHash));
    if (fresh.every((f) => seen.has(f.factHash))) return { action: "skipped_closed", topicId: t.id, key: k, newFacts: 0, status: t.status };
  }
  return { action: "skipped_closed", topicId: existing.id, key: existing.dedupeKey, newFacts: 0, status: existing.status };
}
