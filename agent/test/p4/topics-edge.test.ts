/**
 * P4 (task 4.T1), area 2: topic queue and scoring edge cases on the in-memory store: scout
 * dedupe and follow-ups, near-duplicates across sources and days, clock skew, covered topics,
 * legacy and invalid details, score ties, below-threshold queues and the once-a-day hub
 * refresh rule (unit level; the pipeline level is in topics-pipeline.test.ts).
 * Tests titled P4-nn and marked `it.fails` document a known defect.
 */
import { describe, expect, it } from "vitest";
import { bucketOf, queueCandidate, type QueueAction } from "../../src/scout/dedupe.js";
import type { QueueCandidate, VerifiedFact } from "../../src/scout/ingest.js";
import { sourceStateFor } from "../../src/sources/state.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { Store, TopicRecord } from "../../src/store/types.js";
import type { ContentIndex, IndexedPost } from "../../src/topics/content-index.js";
import { mergeTopicDetails, parseTopicDetails, type TopicDetails } from "../../src/topics/details.js";
import { selectHubRefresh } from "../../src/topics/hubs.js";
import { DEFAULT_SCORING, decide, selectTopic, signalsOf } from "../../src/topics/scoring.js";
import { detailsFromSpec, type Spec } from "../topic-spec.js";

const NOW = new Date("2026-12-22T08:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PRICING = "https://developers.openai.com/api/docs/pricing";
const CHANGELOG = "https://developers.openai.com/api/docs/changelog";

// ------------------------------------------------------------------ scout dedupe ----

function fact(quote: string, sourceUrl = PRICING, statement = quote): VerifiedFact {
  return { statement, quote, sourceUrl, sourceId: 1, itemIds: [], effectiveDate: null, factHash: `${sourceUrl}|${quote}` };
}

function cand(over: Partial<QueueCandidate> = {}): QueueCandidate {
  return {
    title: "OpenAI lowers GPT-6 Luna input price to $0.08",
    summary: "Lower input price.",
    score: 80,
    company: "openai",
    changeKind: "price_change",
    models: [{ entityId: "gpt-6-luna", name: "GPT-6 Luna", isNew: false }],
    facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", PRICING, "Input price is now $0.08 per 1M tokens (was $0.10).")],
    importance: { level: "high", reasons: ["price cut"] },
    entityUpdate: { needed: true, entityIds: ["gpt-6-luna"], note: "" },
    sourceItemIds: [],
    ...over,
  };
}

function queue() {
  const store = new MemoryStore();
  const state = sourceStateFor(store as Store);
  const q = (c: QueueCandidate, now: Date): Promise<QueueAction> => queueCandidate({ store, state }, c, { now, dryRun: false });
  return { store, state, q };
}

describe("P4 topics: duplicates and follow-ups from the scout", () => {
  it("the same fact seen again a day later from the same source merges (no new topic)", async () => {
    const { store, q } = queue();
    expect((await q(cand(), NOW)).action).toBe("created");
    expect((await q(cand({ title: "GPT-6 Luna gets cheaper" }), new Date(NOW.getTime() + DAY))).action).toBe("unchanged");
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("the same event 15 days later (beyond the previous window) is a new topic: documented window limit", async () => {
    const { store, q } = queue();
    await q(cand(), NOW);
    const later = await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens (updated).")] }), new Date(NOW.getTime() + 15 * DAY));
    expect(later.action).toBe("created");
    expect(await store.listTopics()).toHaveLength(2);
  });

  it("P4-01 a second source repeating an already-published fact does not create a follow-up topic", async () => {
    // hasNewFigure() compares the new facts' quote AND model-written statement against the
    // earlier evidence's QUOTES only: the statement's "(was $0.10)" is a "new figure", although
    // the earlier evidence's statement carried it too (dedupe.ts doc: "a figure or date that no
    // earlier evidence for that topic had").
    const { store, q } = queue();
    const first = await q(cand(), NOW);
    await store.setTopicStatus(first.topicId!, "published");
    const again = await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", CHANGELOG, "Input price is now $0.08 per 1M tokens (was $0.10).")] }), new Date(NOW.getTime() + 6 * HOUR));
    expect(again.action).toBe("evidence_only");
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("P4-04 the same figure written differently by a second source ('0.08 USD' vs '$0.08') is not a new figure", async () => {
    const { store, q } = queue();
    const first = await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", PRICING, "Input is $0.08 per 1M tokens.")] }), NOW);
    await store.setTopicStatus(first.topicId!, "published");
    const again = await q(cand({ facts: [fact("GPT-6 Luna input: 0.08 USD per million tokens", CHANGELOG, "Input is 0.08 USD per million tokens.")] }), new Date(NOW.getTime() + 6 * HOUR));
    expect(again.action).toBe("evidence_only");
  });

  it("a genuinely new figure on a published topic makes exactly one follow-up, and repeating it does not make another", async () => {
    const { store, q } = queue();
    const first = await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", PRICING, "Input is $0.08.")] }), NOW);
    await store.setTopicStatus(first.topicId!, "published");
    const cut = cand({ facts: [fact("gpt-6-luna input costs $0.05 per 1M tokens.", PRICING, "Input is $0.05.")] });
    expect((await q(cut, new Date(NOW.getTime() + HOUR))).action).toBe("followup");
    expect((await q(cut, new Date(NOW.getTime() + 2 * HOUR))).action).toBe("followup"); // merged into the open follow-up
    expect((await store.listTopics()).map((t) => t.dedupeKey)).toEqual([expect.not.stringContaining("#u"), expect.stringMatching(/#u1$/)]);
  });

  it("near-duplicates from two sources that word the title differently but name the same tracked model are one topic", async () => {
    const { store, q } = queue();
    await q(cand(), NOW);
    const r = await q(cand({ title: "Price cut for GPT-6 Luna input tokens", facts: [fact("GPT-6 Luna: input now $0.08 / 1M", CHANGELOG, "Input is $0.08.")] }), new Date(NOW.getTime() + HOUR));
    expect(r.action).toBe("merged");
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("untracked model names that differ only in spacing, case or dash style meet in one topic", async () => {
    const { store, q } = queue();
    const mk = (name: string, quote: string) => cand({ changeKind: "new_model", models: [{ entityId: null, name, isNew: true }], facts: [fact(quote)] });
    await q(mk("GPT-9 Mini", "GPT-9 Mini is available today."), NOW);
    expect((await q(mk("gpt 9 mini", "Introducing gpt 9 mini."), new Date(NOW.getTime() + HOUR))).action).toBe("merged");
    expect((await q(mk("GPT‑9 Mini", "GPT‑9 Mini, our fastest."), new Date(NOW.getTime() + 2 * HOUR))).action).toBe("merged");
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("P4-05 two phrasings of one model-less event that differ only by inflection ('policy' / 'policies') meet in one topic", async () => {
    // dedupe.ts: with no model the subject is the sorted content words of the title, "so two
    // phrasings of one event meet"; inflected forms produce different keys.
    const { store, q } = queue();
    const mk = (title: string, quote: string, url: string) => cand({ title, changeKind: "policy_terms", models: [], facts: [fact(quote, url)], entityUpdate: { needed: false, entityIds: [], note: "" } });
    await q(mk("OpenAI updates usage policy", "We have updated our usage policy.", "https://openai.com/policies/usage-policies"), NOW);
    await q(mk("OpenAI usage policies updated", "Usage policies updated on December 22.", "https://openai.com/blog"), new Date(NOW.getTime() + HOUR));
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("P4-03 the same event queued by a run whose clock is a few seconds behind, across a window boundary, is one topic", async () => {
    // Windows start on Thursdays 00:00 UTC (epoch-aligned). dedupeKeys() checks the current and
    // the PREVIOUS window only, so a later run with a clock slightly behind misses the topic.
    const { store, q } = queue();
    const a = new Date("2026-12-24T00:00:05Z");
    const b = new Date("2026-12-23T23:59:58Z");
    expect(bucketOf(a)).not.toBe(bucketOf(b));
    await q(cand(), a);
    await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", CHANGELOG, "Input is $0.08.")] }), b);
    expect(await store.listTopics()).toHaveLength(1);
  });

  it("a merge into a legacy queued topic (no details) gives it the structured details", async () => {
    const { store, state, q } = queue();
    const c = cand();
    const first = await q(c, NOW);
    // Make it legacy: drop its details as an old row would have none.
    await store.updateTopicContent(first.topicId!, { details: null });
    expect((await store.getTopic(first.topicId!))!.details).toBeNull();
    await q(cand({ facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.", CHANGELOG, "Input is $0.08.")] }), new Date(NOW.getTime() + HOUR));
    expect((await store.getTopic(first.topicId!))!.details).toMatchObject({ origin: "scout", company: "openai", changeKind: "price_change" });
    expect(await state.evidenceFor(first.topicId!)).toHaveLength(2);
  });
});

// ----------------------------------------------------------------- scoring ----

const INDEX: ContentIndex = {
  companies: [
    { path: "content/entities/companies/openai.json", id: "openai", name: "OpenAI", aliases: [], officialDomains: ["openai.com"] },
    { path: "content/entities/companies/anthropic.json", id: "anthropic", name: "Anthropic", aliases: [], officialDomains: ["anthropic.com"] },
  ],
  models: [
    { path: "content/entities/models/gpt-6-luna.json", id: "gpt-6-luna", name: "GPT-6 Luna", aliases: [], companyId: "openai", status: "current", pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, asOf: "2026-12-01", sourceUrl: PRICING } },
    { path: "content/entities/models/gpt-6-3-astra.json", id: "gpt-6-3-astra", name: "GPT-6.3 Astra", aliases: [], companyId: "openai", status: "current", pricing: null },
  ],
  posts: [],
  topics: [],
  problems: [],
};
const TRACKED = INDEX.models.map((m) => m.id);

const post = (over: Partial<IndexedPost> & { slug: string }): IndexedPost => ({
  path: `content/posts/en/${over.slug}.mdx`,
  lang: "en",
  translationKey: over.slug,
  title: over.slug,
  type: "analysis",
  companies: ["openai"],
  models: [],
  topics: [],
  publishedAt: "2026-12-20",
  updatedAt: "2026-12-20",
  sourceUrls: [],
  ...over,
});

let nextId = 1;
function topic(title: string, spec: Spec | null, opts: { createdAt?: Date; id?: number; details?: TopicDetails | null; status?: TopicRecord["status"] } = {}): TopicRecord {
  const createdAt = opts.createdAt ?? new Date(NOW.getTime() - 2 * HOUR);
  return {
    id: opts.id ?? nextId++,
    title,
    summary: null,
    score: 0,
    status: opts.status ?? "queued",
    dedupeKey: `${title}|${Math.random()}`,
    sourceItemIds: [],
    claimedBy: null,
    claimedAt: null,
    attempts: 0,
    createdAt,
    statusReason: null,
    details: opts.details !== undefined ? opts.details : spec ? detailsFromSpec(spec, createdAt, TRACKED) : null,
  };
}

describe("P4 topics: covered topics", () => {
  it("a price change on a model covered by a recent post is an update of that post (both languages), not a new post", () => {
    const idx = { ...INDEX, posts: [post({ slug: "gpt-6-luna-pricing", title: "GPT-6 Luna pricing explained", models: ["gpt-6-luna"], translationKey: "luna" }), post({ slug: "gpt-6-luna-fiyat", lang: "tr", path: "content/posts/tr/gpt-6-luna-fiyat.mdx", models: ["gpt-6-luna"], translationKey: "luna" })] };
    const d = decide(topic("GPT-6 Luna input price cut", { kind: "price_change", company: "openai", models: ["gpt-6-luna"], novelty: 0.9 }), idx, NOW);
    expect(d.action).toBe("update");
    expect(d.target).toEqual({ translationKey: "luna", paths: ["content/posts/en/gpt-6-luna-pricing.mdx", "content/posts/tr/gpt-6-luna-fiyat.mdx"] });
    expect(d.breakdown.gap).toBe(0);
  });

  it("a covering post older than cannibalDays no longer blocks a new post (gap 0.5, still listed as related)", () => {
    const old = new Date(NOW.getTime() - (DEFAULT_SCORING.cannibalDays + 1) * DAY).toISOString().slice(0, 10);
    const idx = { ...INDEX, posts: [post({ slug: "luna-old", models: ["gpt-6-luna"], publishedAt: old, updatedAt: old })] };
    const d = decide(topic("GPT-6 Luna input price cut", { kind: "price_change", company: "openai", models: ["gpt-6-luna"], novelty: 0.9 }), idx, NOW);
    expect(d.action).toBe("new");
    expect(d.breakdown.gap).toBe(0.5);
    expect(d.related).toEqual(["content/posts/en/luna-old.mdx"]);
  });

  it("QUESTION: a near-duplicate model-less topic published earlier today ('usage policy' vs 'usage policies') is still a NEW post (title Jaccard 0.33 < 0.5)", () => {
    // Documents current behaviour: selection does not see the earlier post as the same subject;
    // only the web gate's body near-duplicate rule would stop a reworded second post.
    const idx = { ...INDEX, posts: [post({ slug: "openai-updates-usage-policy", title: "OpenAI updates usage policy", publishedAt: "2026-12-22", updatedAt: "2026-12-22" })] };
    const d = decide(topic("OpenAI usage policies updated", { kind: "policy", company: "openai", novelty: 0.9 }), idx, NOW);
    expect(d.action).toBe("new");
    expect(d.breakdown.gap).toBe(0.5);
  });
});

describe("P4 topics: legacy and invalid details", () => {
  it("legacy topics (no details) are scored by heuristics, Turkish keywords included, and rank with structured ones", () => {
    const legacyTr = topic("OpenAI GPT-6 Luna fiyat indirimi", null);
    expect(signalsOf(legacyTr, INDEX)).toMatchObject({ kind: "price_change", company: "openai", models: ["gpt-6-luna"], structured: false, novelty: 0.5 });
    const structured = topic("x", { kind: "new_model", company: "openai", novelty: 0.9 });
    const sel = selectTopic([legacyTr, structured], INDEX, { now: NOW, postsPublishedToday: 0 });
    expect(sel.ranked.map((d) => d.signals.structured)).toEqual([true, false]);
  });

  it.each<[string, (d: Record<string, unknown>) => void]>([
    ["an upper-case company", (d) => (d.company = "OpenAI")],
    ["an unknown change kind", (d) => (d.changeKind = "launch")],
    ["a non-date detectedAt", (d) => (d.detectedAt = "yesterday")],
    ["13 models", (d) => (d.models = Array.from({ length: 13 }, (_, i) => ({ entityId: null, name: `m${i}`, isNew: true })))],
    ["31 source URLs", (d) => (d.sourceUrls = Array.from({ length: 31 }, (_, i) => `https://e.com/${i}`))],
    ["a missing importance", (d) => delete d.importance],
    ["a string instead of an object", () => undefined],
  ])("details with %s are refused (null) on the way in, and the topic is scored as legacy without throwing", async (what, spoil) => {
    const raw = JSON.parse(JSON.stringify(detailsFromSpec({ kind: "price_change", company: "openai", models: ["gpt-6-luna"] }, NOW, TRACKED))) as Record<string, unknown>;
    spoil(raw);
    const input = what === "a string instead of an object" ? "{not json" : raw;
    expect(parseTopicDetails(input)).toBeNull();
    const store = new MemoryStore();
    const t = await store.enqueueTopic({ title: "GPT-6 Luna price cut", summary: null, score: 1, dedupeKey: "k", sourceItemIds: [], now: NOW, details: input as never });
    expect(t!.details).toBeNull();
    expect(decide(t!, INDEX, NOW).signals.structured).toBe(false);
  });

  it("merging two maximal details documents stays within the schema (lists are capped, not rejected)", () => {
    const big = (p: string): TopicDetails => ({
      ...detailsFromSpec({ kind: "price_change", company: "openai" }, NOW, TRACKED),
      models: Array.from({ length: 12 }, (_, i) => ({ entityId: null, name: `${p}${i}`, isNew: true })),
      sourceUrls: Array.from({ length: 30 }, (_, i) => `https://e.com/${p}${i}`),
      entityUpdate: { needed: true, entityIds: Array.from({ length: 12 }, (_, i) => `${p}${i}`), note: "" },
    });
    const merged = mergeTopicDetails(big("a"), big("b"));
    expect(parseTopicDetails(JSON.parse(JSON.stringify(merged)))).not.toBeNull();
  });

  it("future and far-past detection times are clamped: freshness 1 for the future, ~0 for 1970", () => {
    const future = topic("f", null, { details: { ...detailsFromSpec({ kind: "new_model", company: "openai" }, NOW, TRACKED), detectedAt: "2030-01-01T00:00:00Z" } });
    const past = topic("p", null, { details: { ...detailsFromSpec({ kind: "new_model", company: "openai" }, NOW, TRACKED), detectedAt: "1970-01-01T00:00:00Z" } });
    expect(decide(future, INDEX, NOW).breakdown.freshness).toBe(1);
    expect(decide(past, INDEX, NOW).breakdown.freshness).toBe(0);
  });
});

describe("P4 topics: score ties and determinism", () => {
  it("identical topics tie on score; the lowest id wins whatever the input order", () => {
    const a = topic("A", { kind: "new_model", company: "openai", novelty: 0.9 }, { id: 501 });
    const b = topic("B", { kind: "new_model", company: "openai", novelty: 0.9 }, { id: 502, createdAt: a.createdAt });
    const c = topic("C", { kind: "new_model", company: "openai", novelty: 0.9 }, { id: 500, createdAt: a.createdAt });
    for (const order of [[a, b, c], [c, b, a], [b, a, c]]) {
      const sel = selectTopic(order, INDEX, { now: NOW, postsPublishedToday: 0 });
      expect(sel.ranked.map((d) => d.score)).toEqual([sel.ranked[0]!.score, sel.ranked[0]!.score, sel.ranked[0]!.score]);
      expect(sel.chosen!.topic.id).toBe(500);
      expect(sel.ranked.map((d) => d.topic.id)).toEqual([500, 501, 502]);
    }
  });

  it("two stale hubs with the same date: the company name breaks the tie, whatever the index order", () => {
    const h = (company: string) => ({ path: `content/hubs/en/${company}.mdx`, lang: "en" as const, company, updatedAt: "2026-10-01", sourceUrls: [] });
    const start = new Date("2026-12-22T00:00:00Z");
    for (const hubs of [[h("moonshot"), h("anthropic")], [h("anthropic"), h("moonshot")]]) {
      expect(selectHubRefresh({ ...INDEX, hubs }, [], "2026-12-22", start).candidate!.company).toBe("anthropic");
    }
  });
});

describe("P4 topics: a queue of only below-threshold topics", () => {
  it("nothing is chosen, the reason names the best score; old ones are expired, young ones kept", () => {
    const low = (id: number, ageDays: number) => topic(`low ${id}`, { kind: "other", company: "somebody", novelty: 0.1 }, { id, createdAt: new Date(NOW.getTime() - ageDays * DAY) });
    const sel = selectTopic([low(901, 1), low(902, DEFAULT_SCORING.maxAgeDays + 1)], INDEX, { now: NOW, postsPublishedToday: 0 });
    expect(sel.chosen).toBeNull();
    expect(sel.reason).toMatch(/no topic qualifies \(best: #901 scored [\d.]+, minimum 45\)/);
    expect(sel.ranked.every((d) => d.score < DEFAULT_SCORING.minScore)).toBe(true);
    expect(sel.expire).toEqual([902]);
  });

  it("an evergreen topic without a stated value or with a covering post does not rescue a quiet day", () => {
    const idx = { ...INDEX, posts: [post({ slug: "how-to-pick", title: "How to pick an OpenAI model", publishedAt: "2026-12-01", updatedAt: "2026-12-01" })] };
    const noValue = topic("How to pick an OpenAI model", { kind: "evergreen", company: "openai", novelty: 0.9 });
    const covered = topic("How to pick an OpenAI model", { kind: "evergreen", company: "openai", novelty: 0.9, value: "a table" });
    expect(selectTopic([noValue, covered], idx, { now: NOW, postsPublishedToday: 0 }).chosen).toBeNull();
  });
});

describe("P4 topics: hub refresh at most once a day (selection)", () => {
  const hubs = [
    { path: "content/hubs/en/openai.mdx", lang: "en" as const, company: "openai", updatedAt: "2026-10-01", sourceUrls: [] },
    { path: "content/hubs/en/anthropic.mdx", lang: "en" as const, company: "anthropic", updatedAt: "2026-10-01", sourceUrls: [] },
  ];
  const hubTopic = (createdAt: string, status: TopicRecord["status"]) =>
    topic("Hub refresh: openai", null, {
      createdAt: new Date(createdAt),
      status,
      details: { ...detailsFromSpec({}, new Date(createdAt), []), origin: "hub_refresh", changeKind: "hub_refresh", company: "openai", hub: { company: "openai", reason: "stale", updatedAt: "2026-10-01", changedSources: [] } },
    });

  it.each<TopicRecord["status"]>(["published", "discarded", "rejected", "claimed", "drafted"])("a hub refresh created today in status %s blocks a second one today", (status) => {
    const sel = selectHubRefresh({ ...INDEX, hubs }, [hubTopic("2026-12-22T01:00:00Z", status)], "2026-12-22", new Date("2026-12-22T00:00:00Z"));
    expect(sel.candidate).toBeNull();
    expect(sel.resume).toBeNull();
  });

  it("a queued (released) hub refresh is resumed instead of starting another", () => {
    const t = hubTopic("2026-12-22T01:00:00Z", "queued");
    expect(selectHubRefresh({ ...INDEX, hubs }, [t], "2026-12-22", new Date("2026-12-22T00:00:00Z"))).toMatchObject({ resume: { id: t.id }, candidate: null });
  });

  it("'today' is the configured time zone's day: a refresh at 23:30 UTC on the 21st is already the 22nd in Istanbul", () => {
    const t = hubTopic("2026-12-21T23:30:00Z", "published");
    // Istanbul (UTC+3): the 22nd starts at 21:00 UTC on the 21st.
    expect(selectHubRefresh({ ...INDEX, hubs }, [t], "2026-12-22", new Date("2026-12-21T21:00:00Z")).candidate).toBeNull();
    // UTC: the 22nd starts at midnight, so that refresh was yesterday.
    expect(selectHubRefresh({ ...INDEX, hubs }, [t], "2026-12-22", new Date("2026-12-22T00:00:00Z")).candidate).not.toBeNull();
  });

  it("topics of other kinds or without details never count as today's hub refresh", () => {
    const sel = selectHubRefresh({ ...INDEX, hubs }, [topic("Hub refresh: openai", null, { createdAt: new Date("2026-12-22T01:00:00Z"), status: "published" })], "2026-12-22", new Date("2026-12-22T00:00:00Z"));
    expect(sel.candidate).not.toBeNull();
  });
});
