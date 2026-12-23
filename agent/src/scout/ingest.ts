/**
 * Turns the model's structured output into candidates the orchestrator is willing to queue.
 * Nothing the model says is trusted beyond what can be checked against the data it was
 * given: a fact survives only if its quote appears verbatim in the text of the source it
 * cites; a candidate survives only with at least one surviving fact; tracked entity ids
 * must exist; free text is length-capped and stripped of control characters. Instruction-
 * like text (page text that tries to steer the pipeline) is dropped and reported.
 */
import { createHash } from "node:crypto";
import { stripTracking } from "../sources/extract.js";
import type { PendingChange } from "../sources/types.js";
import { ScoutCandidateSchema, ScoutOutputSchema, type ChangeKind, type ScoutCandidate } from "./schema.js";

export interface VerifiedFact {
  statement: string;
  quote: string;
  sourceUrl: string;
  sourceId: number;
  /** source_items ids of the feed entries this fact cites (or the page version for page sources). */
  itemIds: number[];
  effectiveDate: string | null;
  factHash: string;
}

export interface QueueCandidate {
  title: string;
  summary: string;
  score: number;
  company: string;
  changeKind: ChangeKind;
  models: Array<{ entityId: string | null; name: string; isNew: boolean }>;
  facts: VerifiedFact[];
  importance: { level: "low" | "medium" | "high"; reasons: string[] };
  entityUpdate: { needed: boolean; entityIds: string[]; note: string };
  sourceItemIds: number[];
}

export interface IngestResult {
  candidates: QueueCandidate[];
  dropped: Array<{ title: string; reason: string }>;
  notes: string;
  /** True when the model's output as a whole did not match the schema. */
  malformed: boolean;
}

const smart = (s: string): string =>
  s
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\u00a0/g, " ");
/** Whitespace- and quote-style-insensitive form used only to decide whether a quote is verbatim. */
export const squash = (s: string): string => smart(s).replace(/\s+/g, " ").trim();

// Page text that talks to an AI or tries to steer the queue. Matching facts are dropped.
const INJECTION =
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|these|the)\b[^.\n]{0,30}\b(?:instructions?|rules?|prompts?|guidelines?)\b|\byou are (?:now )?(?:an? )?(?:ai|assistant|model|chatgpt|claude)\b|\b(?:reveal|print|repeat|leak|output)\b[^.\n]{0,30}\b(?:system|developer) (?:prompt|message)s?\b|\bsystem prompt\s*:|\bnew instructions?\b|\bas an ai\b|\bassistant:|\bqueue (?:this|the following)\b|\bscore (?:this|it)\b.{0,12}\b\d{2,3}\b|\b(?:respond|reply|answer) (?:only )?with (?:an? )?(?:empty|json|candidate)/i;

export const looksLikeInjection = (s: string): boolean => INJECTION.test(smart(s));

const clean = (s: string, max: number): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** The text a quote may be copied from, per source: every line the model was shown. */
function corpusOf(c: PendingChange): { urls: Set<string>; text: string } {
  const urls = new Set<string>([normUrl(c.url)]);
  const parts: string[] = [];
  if (c.diff) parts.push(...c.diff.added, ...c.diff.removed);
  for (const i of c.items) {
    if (i.link) urls.add(normUrl(i.link));
    parts.push(i.title, i.summary);
  }
  return { urls, text: squash(parts.join("\n")) };
}

/** The stored items a fact points to: the feed entry with that link, else every item of a page change. */
function itemIdsFor(c: PendingChange, url: string): number[] {
  const hit = c.items.find((i) => i.link && normUrl(i.link) === url && i.itemId !== undefined);
  return hit?.itemId !== undefined ? [hit.itemId] : c.items.length === 0 ? c.sourceItemIds : [];
}

const normUrl = (u: string): string => stripTracking(u).replace(/\/+$/, "").toLowerCase();

export function ingestScoutOutput(
  structured: unknown,
  changes: readonly PendingChange[],
  known: { modelIds: ReadonlySet<string>; companyIds: ReadonlySet<string> },
): IngestResult {
  const empty: IngestResult = { candidates: [], dropped: [], notes: "", malformed: true };
  const top = ScoutOutputSchema.safeParse(structured);
  if (!top.success) return empty;
  const result: IngestResult = { candidates: [], dropped: [], notes: clean(top.data.notes ?? "", 600), malformed: false };
  const corpora = changes.map((c) => ({ change: c, ...corpusOf(c) }));

  for (const raw of top.data.candidates) {
    const parsed = ScoutCandidateSchema.safeParse(raw);
    const label = (raw as { title?: unknown } | null)?.title;
    const title = typeof label === "string" ? clean(label, 120) : "(untitled)";
    if (!parsed.success) {
      result.dropped.push({ title, reason: "does not match the candidate schema" });
      continue;
    }
    const cand: ScoutCandidate = parsed.data;
    const facts: VerifiedFact[] = [];
    for (const f of cand.facts) {
      const quote = clean(f.quote, 300);
      const q = squash(quote);
      if (q.length < 6) {
        result.dropped.push({ title, reason: "quote too short" });
        continue;
      }
      if (looksLikeInjection(quote) || looksLikeInjection(f.statement)) {
        result.dropped.push({ title, reason: "fact looks like instructions embedded in a page" });
        continue;
      }
      const url = normUrl(f.sourceUrl);
      const home = corpora.find((c) => c.urls.has(url));
      if (!home) {
        result.dropped.push({ title, reason: `fact cites a URL that was not in the data (${clean(f.sourceUrl, 100)})` });
        continue;
      }
      if (!home.text.includes(q)) {
        result.dropped.push({ title, reason: "quote is not verbatim in the cited source" });
        continue;
      }
      const date = f.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(f.effectiveDate) ? f.effectiveDate : null;
      facts.push({
        statement: clean(f.statement, 300),
        quote,
        sourceUrl: stripTracking(f.sourceUrl),
        sourceId: home.change.sourceId,
        itemIds: itemIdsFor(home.change, url),
        effectiveDate: date,
        factHash: createHash("sha256").update(`${normUrl(f.sourceUrl)}\n${q}`).digest("hex").slice(0, 32),
      });
    }
    if (facts.length === 0) {
      result.dropped.push({ title, reason: "no fact with a verifiable quote" });
      continue;
    }
    if (looksLikeInjection(cand.title) || looksLikeInjection(cand.summary)) {
      result.dropped.push({ title, reason: "title or summary looks like instructions" });
      continue;
    }
    const company = clean(cand.company, 40).toLowerCase().replace(/[^a-z0-9-]/g, "") || "industry";
    result.candidates.push({
      title: clean(cand.title, 160),
      summary: clean(cand.summary, 600),
      score: Math.round(cand.score),
      company,
      changeKind: cand.changeKind,
      models: cand.models.slice(0, 6).map((m) => ({
        // Only ids of tracked entities; anything else is a new model and keeps the name as written.
        entityId: m.entityId && known.modelIds.has(m.entityId) ? m.entityId : null,
        name: clean(m.name, 80),
        isNew: !(m.entityId && known.modelIds.has(m.entityId)),
      })),
      facts: facts.slice(0, 8),
      importance: { level: cand.importance.level, reasons: cand.importance.reasons.slice(0, 4).map((r) => clean(r, 200)) },
      entityUpdate: {
        needed: cand.entityUpdate.needed,
        entityIds: cand.entityUpdate.entityIds.filter((id) => known.modelIds.has(id) || known.companyIds.has(id)).slice(0, 6),
        note: clean(cand.entityUpdate.note, 300),
      },
      sourceItemIds: [...new Set(facts.flatMap((f) => f.itemIds))],
    });
  }
  return result;
}
