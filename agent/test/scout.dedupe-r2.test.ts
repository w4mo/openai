/**
 * 4.R2: scout dedupe hardening: normalised figures (P4-04), stemmed word-order-insensitive
 * subjects that still keep different events apart (P4-05), figures judged against all stored
 * evidence and the topic's own summary (P4-01), skew across the weekly window edge (P4-03).
 */
import { describe, expect, it } from "vitest";
import { bucketOf, dedupeKeys, hasNewFigure, legacySubjectOf, queueCandidate, stem, subjectOf } from "../src/scout/dedupe.js";
import { figuresOf } from "../src/scout/figures.js";
import type { QueueCandidate, VerifiedFact } from "../src/scout/ingest.js";
import { sourceStateFor } from "../src/sources/state.js";
import { MemoryStore } from "../src/store/memory.js";
import type { Store } from "../src/store/types.js";

const NOW = new Date("2026-12-22T08:00:00Z");
const keys = (t: string) => figuresOf(t).map((f) => f.full);
const fact = (quote: string, statement = quote): VerifiedFact => ({ statement, quote, sourceUrl: "https://x.example/a", sourceId: 1, itemIds: [], effectiveDate: null, factHash: `h|${quote}|${statement}` });

describe("figure keys (P4-04)", () => {
  it.each(["$0.08", "0.08 USD", "0,08 $", "US$0.08", "0.08 usd", "$ 0.08", "0,08 USD", "0.08 dollars"])("%s is usd:0.08", (t) => {
    expect(keys(`input is ${t}.`)).toEqual(["usd:0.08"]);
  });

  it("keeps currency and unit: euro differs from dollar, per 1M differs from per 1K", () => {
    expect(keys("€0.08")).toEqual(["eur:0.08"]);
    expect(keys("$0.08 per 1M tokens")).toEqual(["usd:0.08/mtok"]);
    expect(keys("0.08 USD per million tokens")).toEqual(["usd:0.08/mtok"]);
    expect(keys("$0.08 / 1K tokens")).toEqual(["usd:0.08/ktok"]);
  });

  it("thousand separators and decimal commas are not confused", () => {
    expect(keys("$1,000")).toEqual(["usd:1000"]);
    expect(keys("1.000,50 $")).toEqual(["usd:1000.5"]);
    expect(keys("$1,234.5")).toEqual(["usd:1234.5"]);
    expect(keys("%12")).toEqual(["pct:12"]);
    expect(keys("12%")).toEqual(["pct:12"]);
  });

  it("a different unit is a new figure; the same figure with or without a unit is not", () => {
    const old = [{ quote: "input costs $0.08 per 1M tokens", statement: "" }];
    expect(hasNewFigure([fact("input is 0,08 USD")], old)).toBe(false);
    expect(hasNewFigure([fact("input is 0.08 USD per million tokens")], old)).toBe(false);
    expect(hasNewFigure([fact("input is $0.08 per 1K tokens")], old)).toBe(true);
    expect(hasNewFigure([fact("input is €0.08")], old)).toBe(true);
  });
});

describe("evidence comparison (P4-01)", () => {
  it("old evidence's statement and the topic's summary count as already known", () => {
    expect(hasNewFigure([fact("quote", "was $0.10, now $0.08")], [{ quote: "now $0.08", statement: "was $0.10" }])).toBe(false);
    expect(hasNewFigure([fact("it is $0.10 now")], [{ quote: "$0.08" }], ["Price was $0.10 before"])).toBe(false);
    expect(hasNewFigure([fact("it is $0.05 now")], [{ quote: "$0.08" }], ["Price was $0.10 before"])).toBe(true);
  });
});

describe("subjects without a model (P4-05)", () => {
  const subj = (title: string) => subjectOf({ title, models: [] });

  it("stems inflections and ignores word order", () => {
    expect(stem("policies")).toBe(stem("policy"));
    expect(stem("updating")).toBe(stem("update"));
    expect(subj("OpenAI updates usage policy")).toBe(subj("OpenAI usage policies updated"));
    expect(subj("Usage policy: OpenAI updating its rules")).toBe(subj("OpenAI rules usage policies"));
  });

  it("different events of one company on the same day stay separate", () => {
    const events = ["OpenAI updates usage policy", "OpenAI updates privacy policy", "OpenAI raises API rate limits", "OpenAI retires Assistants API", "OpenAI opens Tokyo office"];
    expect(new Set(events.map(subj)).size).toBe(events.length);
  });

  it("queued end to end: policy wording merges, a different policy and a different event do not", async () => {
    const store = new MemoryStore();
    const state = sourceStateFor(store as Store);
    const q = (title: string, quote: string) => {
      const c: QueueCandidate = {
        title,
        summary: "s",
        score: 50,
        company: "openai",
        changeKind: "policy_terms",
        models: [],
        facts: [fact(quote)],
        importance: { level: "medium", reasons: [] },
        entityUpdate: { needed: false, entityIds: [], note: "" },
        sourceItemIds: [],
      };
      return queueCandidate({ store, state }, c, { now: NOW, dryRun: false });
    };
    await q("OpenAI updates usage policy", "usage policy changed");
    expect((await q("OpenAI usage policies updated", "policies updated")).action).toBe("merged");
    expect((await q("OpenAI updates privacy policy", "privacy policy changed")).action).toBe("created");
    expect((await q("OpenAI raises API rate limits", "limits raised")).action).toBe("created");
    expect(await store.listTopics()).toHaveLength(3);
  });
});

describe("window edge and clock skew (P4-03)", () => {
  const c = { company: "openai", changeKind: "price_change" as const, models: [{ entityId: "m", name: "M", isNew: false }], title: "t" };

  it("keys near the edge include the neighbouring window; keys far from it do not", () => {
    const edge = new Date("2026-12-23T23:59:58Z");
    expect(bucketOf(edge)).not.toBe(bucketOf(new Date(edge.getTime() + 10_000)));
    expect(dedupeKeys(c, edge).nearbyKeys.some((k) => k.endsWith(bucketOf(new Date(edge.getTime() + 10_000))))).toBe(true);
    expect(dedupeKeys(c, new Date("2026-12-26T12:00:00Z")).nearbyKeys).toHaveLength(2);
  });

  it("a topic created just after the edge is found by a run whose clock is behind, and the other way round", async () => {
    const store = new MemoryStore();
    const state = sourceStateFor(store as Store);
    const cand: QueueCandidate = { title: "t", summary: "s", score: 50, company: "openai", changeKind: "price_change", models: [{ entityId: "m", name: "M", isNew: false }], facts: [fact("a $1")], importance: { level: "low", reasons: [] }, entityUpdate: { needed: false, entityIds: [], note: "" }, sourceItemIds: [] };
    await queueCandidate({ store, state }, cand, { now: new Date("2026-12-23T23:59:58Z"), dryRun: false });
    const r = await queueCandidate({ store, state }, { ...cand, facts: [fact("a $1 again")] }, { now: new Date("2026-12-24T00:00:05Z"), dryRun: false });
    expect(r.action).toBe("merged");
    expect(await store.listTopics()).toHaveLength(1);
  });
});

describe("topics queued before the stemming change (pre-4.R2 key form)", () => {
  const cand = (title: string, quote: string): QueueCandidate => ({ title, summary: "s", score: 50, company: "openai", changeKind: "policy_terms", models: [], facts: [fact(quote)], importance: { level: "medium", reasons: [] }, entityUpdate: { needed: false, entityIds: [], note: "" }, sourceItemIds: [] });

  it("the old and new subject differ for inflected titles, and the old form is offered as a legacy key", () => {
    const c = cand("OpenAI updates usage policies", "x");
    expect(legacySubjectOf(c)).toBe("openai-policies-usage");
    expect(subjectOf(c)).not.toBe(legacySubjectOf(c));
    expect(dedupeKeys(c, NOW).legacyKeys).toContain(`openai|policy_terms|openai-policies-usage|${bucketOf(NOW)}`);
    // Model-keyed subjects did not change: no legacy keys.
    expect(dedupeKeys({ ...c, models: [{ entityId: "gpt-6", name: "GPT-6", isNew: false }] }, NOW).legacyKeys).toEqual([]);
  });

  it("a rerun after the deploy merges into a topic stored under the old key instead of queueing a duplicate", async () => {
    const store = new MemoryStore();
    const state = sourceStateFor(store as Store);
    const c = cand("OpenAI updates usage policies", "usage policies changed");
    const oldKey = `openai|policy_terms|${legacySubjectOf(c)}|${bucketOf(NOW)}`;
    const old = await store.enqueueTopic({ title: c.title, summary: "s", score: 50, dedupeKey: oldKey, sourceItemIds: [], now: NOW });
    const r = await queueCandidate({ store, state }, { ...c, facts: [fact("usage policies changed again")] }, { now: new Date(NOW.getTime() + 3_600_000), dryRun: false });
    expect(r).toMatchObject({ action: "merged", topicId: old!.id, key: oldKey });
    expect(await store.listTopics()).toHaveLength(1);
  });
});
