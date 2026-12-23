/**
 * P4 (task 4.T1), area 2 on a real Postgres: the parts of topic dedupe and claiming that
 * depend on SQL (unique dedupe keys under races, claim exclusivity, the attempts counter,
 * jsonb details round trips). Uses TEST_DATABASE_URL (scripts/run-all.mjs starts a throwaway
 * database); each test gets a fresh schema. Skipped, with a message, without a database.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { queueCandidate } from "../../src/scout/dedupe.js";
import type { QueueCandidate, VerifiedFact } from "../../src/scout/ingest.js";
import { sourceStateFor } from "../../src/sources/state.js";
import { migrate } from "../../src/store/migrate.js";
import { PostgresStore } from "../../src/store/postgres.js";
import type { Store } from "../../src/store/types.js";
import { detailsFromSpec } from "../topic-spec.js";

const URL = process.env.TEST_DATABASE_URL ?? "postgres://agent:agent-dev-only@127.0.0.1:54329/model_ledger_agent";

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
  try {
    await client.connect();
    await client.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available) console.warn("[p4 topics.postgres] SKIPPED: no Postgres reachable (set TEST_DATABASE_URL or npm run db:up)");

const open: Array<{ store: PostgresStore; schema: string }> = [];

async function makeStore(): Promise<PostgresStore> {
  const schema = `p4_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const store = PostgresStore.connect(URL, { options: `-c search_path=${schema}`, max: 8 });
  await migrate(store.rawPool);
  open.push({ store, schema });
  return store;
}

afterEach(async () => {
  for (const { store, schema } of open.splice(0)) {
    await store.close();
    const admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  }
});

const NOW = new Date("2026-12-22T08:00:00Z");
const DAY = 86_400_000;
const PRICING = "https://developers.openai.com/api/docs/pricing";

// sourceId null: topic_evidence.source_id references sources(id).
const fact = (quote: string, sourceUrl = PRICING): VerifiedFact => ({ statement: quote, quote, sourceUrl, sourceId: null as unknown as number, itemIds: [], effectiveDate: null, factHash: `${sourceUrl}|${quote}` });
const cand = (over: Partial<QueueCandidate> = {}): QueueCandidate => ({
  title: "OpenAI lowers GPT-6 Luna input price",
  summary: "Lower input price.",
  score: 80,
  company: "openai",
  changeKind: "price_change",
  models: [{ entityId: "gpt-6-luna", name: "GPT-6 Luna", isNew: false }],
  facts: [fact("gpt-6-luna input costs $0.08 per 1M tokens.")],
  importance: { level: "high", reasons: [] },
  entityUpdate: { needed: true, entityIds: ["gpt-6-luna"], note: "" },
  sourceItemIds: [],
  ...over,
});

if (available) {
  describe("P4 postgres: topic dedupe under races", () => {
    it("six scout passes queueing the same event at once make one topic with the fact stored once", async () => {
      const store = await makeStore();
      const state = sourceStateFor(store as Store);
      const out = await Promise.all(Array.from({ length: 6 }, () => queueCandidate({ store, state }, cand(), { now: NOW, dryRun: false })));
      expect(out.filter((o) => o.action === "created")).toHaveLength(1);
      const topics = await store.listTopics();
      expect(topics).toHaveLength(1);
      expect(await state.evidenceFor(topics[0]!.id)).toHaveLength(1);
    });

    it("racing passes with different facts of one event end in one topic holding every fact", async () => {
      const store = await makeStore();
      const state = sourceStateFor(store as Store);
      const quotes = ["gpt-6-luna input costs $0.08 per 1M tokens.", "gpt-6-luna cached input costs $0.01.", "gpt-6-luna output costs $0.40 per 1M tokens.", "Batch API: 50% off for gpt-6-luna."];
      await Promise.all(quotes.map((q, i) => queueCandidate({ store, state }, cand({ facts: [fact(q, i % 2 ? PRICING : "https://openai.com/index/luna")] }), { now: NOW, dryRun: false })));
      const topics = await store.listTopics();
      expect(topics).toHaveLength(1);
      expect((await state.evidenceFor(topics[0]!.id)).map((e) => e.quote).sort()).toEqual([...quotes].sort());
    });

    it("a new figure on a published topic seen by two racing passes makes exactly one follow-up", async () => {
      const store = await makeStore();
      const state = sourceStateFor(store as Store);
      const first = await queueCandidate({ store, state }, cand(), { now: NOW, dryRun: false });
      await store.setTopicStatus(first.topicId!, "published");
      const cut = cand({ facts: [fact("gpt-6-luna input costs $0.05 per 1M tokens.")] });
      await Promise.all([1, 2, 3].map(() => queueCandidate({ store, state }, cut, { now: new Date(NOW.getTime() + 3_600_000), dryRun: false })));
      const keys = (await store.listTopics()).map((t) => t.dedupeKey);
      expect(keys).toHaveLength(2);
      expect(keys.filter((k) => k.endsWith("#u1"))).toHaveLength(1);
    });

    it("across days: merged within the current or previous window, a new topic two windows later", async () => {
      const store = await makeStore();
      const state = sourceStateFor(store as Store);
      const q = (c: QueueCandidate, at: Date) => queueCandidate({ store, state }, c, { now: at, dryRun: false });
      expect((await q(cand(), NOW)).action).toBe("created");
      expect((await q(cand({ facts: [fact("gpt-6-luna is now $0.08 per million input tokens.", "https://openai.com/blog")] }), new Date(NOW.getTime() + 3 * DAY))).action).toBe("merged");
      expect((await q(cand({ facts: [fact("gpt-6-luna input price: $0.08.", "https://openai.com/changelog")] }), new Date(NOW.getTime() + 15 * DAY))).action).toBe("created");
      expect(await store.listTopics()).toHaveLength(2);
    });

    it("the hub refresh dedupe key: a second enqueue of the same company and day is refused", async () => {
      const store = await makeStore();
      const details = { ...detailsFromSpec({}, NOW, []), origin: "hub_refresh" as const, company: "openai", changeKind: "hub_refresh" as const, hub: { company: "openai", reason: "stale" as const, updatedAt: "2026-10-01", changedSources: [] } };
      const a = await store.enqueueTopic({ title: "Hub refresh: openai", summary: null, score: 0, dedupeKey: "hub|openai|2026-12-22", sourceItemIds: [], now: NOW, details });
      const b = await store.enqueueTopic({ title: "Hub refresh: openai", summary: null, score: 0, dedupeKey: "hub|openai|2026-12-22", sourceItemIds: [], now: NOW, details });
      expect(a).not.toBeNull();
      expect(b).toBeNull();
    });
  });

  describe("P4 postgres: claims and the attempts counter", () => {
    it("eight workers claiming the same topic by id: exactly one wins and attempts is 1", async () => {
      const store = await makeStore();
      const t = (await store.enqueueTopic({ title: "t", summary: null, score: 50, dedupeKey: "t", sourceItemIds: [], now: NOW }))!;
      const res = await Promise.all(Array.from({ length: 8 }, (_, i) => store.claimTopic(t.id, `w${i}`, NOW, new Date(NOW.getTime() - 60_000))));
      expect(res.filter(Boolean)).toHaveLength(1);
      expect((await store.getTopic(t.id))!.attempts).toBe(1);
    });

    it("attempts: claim counts, requeue keeps, refund gives back and never goes below zero, a stale reclaim counts again", async () => {
      const store = await makeStore();
      const t = (await store.enqueueTopic({ title: "t", summary: null, score: 50, dedupeKey: "t", sourceItemIds: [], now: NOW }))!;
      const stale = new Date(NOW.getTime() - 60 * 60_000);
      await store.claimTopic(t.id, "a", NOW, stale);
      await store.setTopicStatus(t.id, "queued", { reason: "publish failed" });
      expect((await store.getTopic(t.id))!).toMatchObject({ attempts: 1, status: "queued", claimedBy: null, statusReason: "publish failed" });
      await store.claimTopic(t.id, "b", NOW, stale);
      await store.setTopicStatus(t.id, "queued", { refundAttempt: true });
      await store.setTopicStatus(t.id, "queued", { refundAttempt: true });
      await store.setTopicStatus(t.id, "queued", { refundAttempt: true });
      expect((await store.getTopic(t.id))!.attempts).toBe(0);
      // A claim left by a dead worker is taken over only once it is stale, and counts.
      await store.claimTopic(t.id, "c", new Date(NOW.getTime() - 2 * 3_600_000), stale);
      expect(await store.claimTopic(t.id, "d", NOW, stale)).not.toBeNull();
      expect((await store.getTopic(t.id))!).toMatchObject({ claimedBy: "d", attempts: 2 });
    });

    it("claimNextTopic never hands out a closed topic, and breaks score ties by id", async () => {
      const store = await makeStore();
      const mk = async (k: string, score: number) => (await store.enqueueTopic({ title: k, summary: null, score, dedupeKey: k, sourceItemIds: [], now: NOW }))!;
      const a = await mk("a", 70);
      const b = await mk("b", 70);
      const c = await mk("c", 90);
      for (const s of ["published", "rejected", "discarded", "drafted"] as const) {
        const x = await mk(`closed-${s}`, 99);
        await store.setTopicStatus(x.id, s);
      }
      await store.setTopicStatus(c.id, "published");
      const stale = new Date(NOW.getTime() - 60_000);
      expect((await store.claimNextTopic("w", NOW, stale))!.id).toBe(a.id);
      expect((await store.claimNextTopic("w", NOW, stale))!.id).toBe(b.id);
      expect(await store.claimNextTopic("w", NOW, stale)).toBeNull();
    });
  });

  describe("P4 postgres: details round trip", () => {
    it("invalid details are read back as null (legacy) while the row is kept; valid details survive jsonb unchanged", async () => {
      const store = await makeStore();
      const valid = detailsFromSpec({ kind: "price_change", company: "openai", models: ["gpt-6-luna"] }, NOW, ["gpt-6-luna"]);
      const bad = { ...valid, changeKind: "launch" };
      const a = await store.enqueueTopic({ title: "ok", summary: null, score: 1, dedupeKey: "ok", sourceItemIds: [], now: NOW, details: valid });
      const b = await store.enqueueTopic({ title: "bad", summary: null, score: 1, dedupeKey: "bad", sourceItemIds: [], now: NOW, details: bad as never });
      expect((await store.getTopic(a!.id))!.details).toEqual(valid);
      expect((await store.getTopic(b!.id))!.details).toBeNull();
      const raw = (await store.rawPool.query("select change_kind from topics_queue where id = $1", [b!.id])).rows[0] as { change_kind: string };
      expect(raw.change_kind).toBe("launch");
    });

    it("Turkish and emoji text in details and titles round-trips exactly", async () => {
      const store = await makeStore();
      const d = { ...detailsFromSpec({ kind: "new_model", company: "moonshot" }, NOW, []), brief: "Kimi K3.2 duyuruldu: fiyatı düşük, “özgün” ✓ 🚀" };
      const t = await store.enqueueTopic({ title: "Kimi K3.2 çıktı — İğüşöç", summary: null, score: 1, dedupeKey: "k", sourceItemIds: [], now: NOW, details: d });
      expect((await store.getTopic(t!.id))!).toMatchObject({ title: "Kimi K3.2 çıktı — İğüşöç", details: { brief: d.brief } });
    });
  });
} else {
  describe("P4 postgres topics (skipped)", () => {
    it("skipped", () => undefined);
  });
}
