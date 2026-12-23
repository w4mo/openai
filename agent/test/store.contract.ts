/** One behavioural suite for every Store implementation. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toMicros, type BudgetPeriods } from "../src/budget.js";
import type { RoleId } from "../src/roles/ids.js";
import type { ReserveRequest, Store } from "../src/store/types.js";
import { ZERO_USAGE } from "../src/store/types.js";

const PERIOD: BudgetPeriods = { day: "2026-12-22", month: "2026-12" };
const CAPS = { dailyMicros: toMicros(10), monthlyMicros: toMicros(200) };
const NOW = new Date("2026-12-22T10:00:00Z");

export function reserveReq(over: Partial<ReserveRequest> = {}): ReserveRequest {
  return {
    runId: randomUUID(),
    role: "writer" as RoleId,
    model: "claude-opus-5-5",
    dryRun: true,
    inputSummary: "test",
    amountMicros: toMicros(1),
    period: PERIOD,
    caps: CAPS,
    dailyCapExempt: false,
    now: NOW,
    ...over,
  };
}

export function storeContract(name: string, make: () => Promise<Store>, cleanup: (s: Store) => Promise<void> = (s) => s.close()) {
  describe(`${name} store`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await make();
    });
    afterEach(async () => {
      await cleanup(store);
    });

    it("starts unhalted and toggles the halted flag and code-changes pause", async () => {
      expect(await store.getSystemState()).toMatchObject({ halted: false, codeChangesPaused: false });
      await store.setHalted(true, "test halt", NOW);
      expect(await store.getSystemState()).toMatchObject({ halted: true, haltedReason: "test halt" });
      expect((await store.getSystemState()).haltedAt?.toISOString()).toBe(NOW.toISOString());
      await store.setHalted(false, null, NOW);
      expect(await store.getSystemState()).toMatchObject({ halted: false, haltedReason: null, haltedAt: null });
      await store.setCodeChangesPaused(true, "health check failed");
      expect(await store.getSystemState()).toMatchObject({ codeChangesPaused: true, codeChangesPausedReason: "health check failed" });
    });

    it("reserves, then settles with the actual cost", async () => {
      const req = reserveReq({ amountMicros: toMicros(5) });
      const r = await store.reserveRun(req);
      expect(r.ok).toBe(true);
      expect(r.run).toMatchObject({ status: "running", reservedMicros: toMicros(5), role: "writer", dryRun: true });
      expect(await store.spend(PERIOD)).toEqual({
        day: { spentMicros: 0, reservedMicros: toMicros(5) },
        month: { spentMicros: 0, reservedMicros: toMicros(5) },
      });
      const usage = { inputTokens: 10, outputTokens: 20, cacheReadTokens: 3, cacheCreationTokens: 4 };
      const after = await store.settleRun({ runId: req.runId, status: "succeeded", costMicros: 1_234_567, usage, outcome: { a: 1 }, error: null, now: NOW });
      expect(after).toEqual({ day: { spentMicros: 1_234_567, reservedMicros: 0 }, month: { spentMicros: 1_234_567, reservedMicros: 0 } });
      expect(await store.spend(PERIOD)).toEqual(after);
      const run = await store.getRun(req.runId);
      expect(run).toMatchObject({ status: "succeeded", costMicros: 1_234_567, reservedMicros: 0, usage, outcome: { a: 1 } });
    });

    it("settling twice is a no-op", async () => {
      const req = reserveReq();
      await store.reserveRun(req);
      await store.settleRun({ runId: req.runId, status: "succeeded", costMicros: 100, usage: ZERO_USAGE, outcome: null, error: null, now: NOW });
      await store.settleRun({ runId: req.runId, status: "failed", costMicros: 999, usage: ZERO_USAGE, outcome: null, error: "x", now: NOW });
      expect((await store.spend(PERIOD)).day.spentMicros).toBe(100);
      expect((await store.getRun(req.runId))?.status).toBe("succeeded");
    });

    it("refuses over the daily cap but lets an exempt role through, and records refused runs", async () => {
      const big = reserveReq({ amountMicros: toMicros(9) });
      expect((await store.reserveRun(big)).ok).toBe(true);
      const refused = await store.reserveRun(reserveReq({ amountMicros: toMicros(2) }));
      expect(refused).toMatchObject({ ok: false, reason: "daily_cap" });
      expect(refused.run.status).toBe("refused");
      expect((await store.getRun(refused.run.id))?.status).toBe("refused");
      expect((await store.reserveRun(reserveReq({ amountMicros: toMicros(2), role: "scout", dailyCapExempt: true }))).ok).toBe(true);
      expect((await store.spend(PERIOD)).day.reservedMicros).toBe(toMicros(11));
    });

    it("refuses over the monthly cap for everyone", async () => {
      const caps = { dailyMicros: toMicros(10), monthlyMicros: toMicros(3) };
      expect((await store.reserveRun(reserveReq({ caps, amountMicros: toMicros(2) }))).ok).toBe(true);
      expect(await store.reserveRun(reserveReq({ caps, amountMicros: toMicros(2), dailyCapExempt: true }))).toMatchObject({ ok: false, reason: "monthly_cap" });
    });

    it("keeps totals exact and never exceeds the cap under concurrent reservations", async () => {
      // 40 concurrent runs of $1 against a $10 daily cap: exactly 10 may start.
      const reqs = Array.from({ length: 40 }, () => reserveReq({ amountMicros: toMicros(1) }));
      const results = await Promise.all(reqs.map((r) => store.reserveRun(r)));
      const accepted = results.filter((r) => r.ok);
      expect(accepted.length).toBe(10);
      expect((await store.spend(PERIOD)).day).toEqual({ spentMicros: 0, reservedMicros: toMicros(10) });

      // Settle all accepted runs concurrently with different costs.
      const costs = accepted.map((_, i) => 100_000 + i * 1_111);
      await Promise.all(
        accepted.map((r, i) =>
          store.settleRun({ runId: r.run.id, status: "succeeded", costMicros: costs[i]!, usage: ZERO_USAGE, outcome: null, error: null, now: NOW }),
        ),
      );
      const total = costs.reduce((a, b) => a + b, 0);
      expect(await store.spend(PERIOD)).toEqual({ day: { spentMicros: total, reservedMicros: 0 }, month: { spentMicros: total, reservedMicros: 0 } });
    });

    it("interleaved reserve and settle stay consistent", async () => {
      const work = Array.from({ length: 20 }, async (_, i) => {
        const r = await store.reserveRun(reserveReq({ amountMicros: toMicros(0.4) }));
        if (!r.ok) return 0;
        await store.settleRun({ runId: r.run.id, status: "succeeded", costMicros: 10_000 * (i + 1), usage: ZERO_USAGE, outcome: null, error: null, now: NOW });
        return 10_000 * (i + 1);
      });
      const spent = (await Promise.all(work)).reduce((a, b) => a + b, 0);
      expect(await store.spend(PERIOD)).toEqual({ day: { spentMicros: spent, reservedMicros: 0 }, month: { spentMicros: spent, reservedMicros: 0 } });
    });

    it("finds stale running runs and lists recent runs newest first", async () => {
      const old = reserveReq({ now: new Date("2026-12-22T01:00:00Z") });
      const fresh = reserveReq({ now: new Date("2026-12-22T09:59:00Z") });
      await store.reserveRun(old);
      await store.reserveRun(fresh);
      const stale = await store.staleRuns(new Date("2026-12-22T05:00:00Z"));
      expect(stale.map((r) => r.id)).toEqual([old.runId]);
      expect((await store.recentRuns(10)).map((r) => r.id)).toEqual([fresh.runId, old.runId]);
    });

    it("records and lists events", async () => {
      const req = reserveReq();
      await store.reserveRun(req);
      await store.recordEvent({ runId: req.runId, type: "permission_denied", severity: "warning", message: "m1", details: { tool: "Write" }, now: NOW });
      await store.recordEvent({ runId: null, type: "system_halted", severity: "critical", message: "m2", details: null, now: new Date(NOW.getTime() + 1) });
      const all = await store.recentEvents(10);
      expect(all.map((e) => e.message)).toEqual(["m2", "m1"]);
      const denied = await store.recentEvents(10, "permission_denied");
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ runId: req.runId, details: { tool: "Write" } });
    });

    it("locks exclude other owners until they expire", async () => {
      const t0 = new Date("2026-12-22T10:00:00Z");
      expect(await store.tryAcquireLock("job:x", "a", 60_000, t0)).toBe(true);
      expect(await store.tryAcquireLock("job:x", "b", 60_000, t0)).toBe(false);
      // Not re-entrant (adversarial finding 12): a second process with the same owner string must
      // not be granted a live lock. Callers make owners unique per acquisition and use renewLock.
      expect(await store.tryAcquireLock("job:x", "a", 60_000, t0)).toBe(false);
      expect(await store.renewLock("job:x", "b", 60_000, t0)).toBe(false);
      expect(await store.renewLock("job:x", "a", 60_000, new Date(t0.getTime() + 30_000))).toBe(true);
      // Still held at t0+60s because of the renewal; expired after t0+90s.
      expect(await store.tryAcquireLock("job:x", "b", 60_000, new Date(t0.getTime() + 60_000))).toBe(false);
      expect(await store.tryAcquireLock("job:x", "b", 60_000, new Date(t0.getTime() + 90_001))).toBe(true);
      await store.releaseLock("job:x", "a"); // not the owner any more: no effect
      expect(await store.tryAcquireLock("job:x", "a", 60_000, new Date(t0.getTime() + 90_002))).toBe(false);
      await store.releaseLock("job:x", "b");
      expect(await store.tryAcquireLock("job:x", "a", 60_000, new Date(t0.getTime() + 90_003))).toBe(true);
    });

    it("only one of many concurrent lockers wins", async () => {
      const wins = await Promise.all(Array.from({ length: 20 }, (_, i) => store.tryAcquireLock("job:race", `o${i}`, 60_000, NOW)));
      expect(wins.filter(Boolean)).toHaveLength(1);
    });

    it("tracks sources, deduplicates items and queues topics", async () => {
      const s = await store.upsertSource({ kind: "rss", url: "https://openai.com/news/rss.xml", name: "OpenAI" });
      expect((await store.upsertSource({ kind: "rss", url: s.url, name: "OpenAI News" })).id).toBe(s.id);
      await store.recordSourceCheck(s.id, { ok: false, error: "timeout" }, NOW);
      const failed = await store.recordSourceCheck(s.id, { ok: false, error: "timeout" }, NOW);
      expect(failed).toMatchObject({ consecutiveFailures: 2, lastError: "timeout" });
      expect(await store.recordSourceCheck(s.id, { ok: true }, NOW)).toMatchObject({ consecutiveFailures: 0, lastError: null });
      expect(await store.listSources()).toHaveLength(1);

      const item = { sourceId: s.id, url: "https://x.test/a", urlHash: "h1", contentHash: "c1", title: "A", publishedAt: null, now: NOW };
      const id = await store.addSourceItem(item);
      expect(id).not.toBeNull();
      expect(await store.addSourceItem(item)).toBeNull();

      const low = await store.enqueueTopic({ title: "low", summary: null, score: 10, dedupeKey: "k-low", sourceItemIds: [id!], now: NOW });
      await store.enqueueTopic({ title: "high", summary: "s", score: 90, dedupeKey: "k-high", sourceItemIds: [], now: NOW });
      expect(await store.enqueueTopic({ title: "dup", summary: null, score: 99, dedupeKey: "k-low", sourceItemIds: [], now: NOW })).toBeNull();
      expect(low?.sourceItemIds).toEqual([id]);

      const stale = new Date(NOW.getTime() - 3_600_000);
      const first = await store.claimNextTopic("w1", NOW, stale);
      expect(first).toMatchObject({ title: "high", status: "claimed", claimedBy: "w1", attempts: 1 });
      const second = await store.claimNextTopic("w2", NOW, stale);
      expect(second?.title).toBe("low");
      expect(await store.claimNextTopic("w3", NOW, stale)).toBeNull();
      // A claim older than the stale cutoff can be taken over.
      const later = new Date(NOW.getTime() + 7_200_000);
      const retaken = await store.claimNextTopic("w4", later, new Date(later.getTime() - 3_600_000));
      expect(retaken).toMatchObject({ title: "high", claimedBy: "w4", attempts: 2 });
      await store.setTopicStatus(retaken!.id, "drafted");
    });

    it("looks topics up by dedupe key, updates their content in place and toggles sources", async () => {
      const s = await store.upsertSource({ kind: "page", url: "https://x.test/p", name: "P" });
      await store.setSourceEnabled(s.id, false);
      expect((await store.listSources())[0]?.enabled).toBe(false);
      await store.setSourceEnabled(s.id, true);
      expect((await store.listSources())[0]?.enabled).toBe(true);
      await expect(store.setSourceEnabled(9999, true)).rejects.toThrow();

      expect(await store.topicByDedupeKey("k")).toBeNull();
      const t = await store.enqueueTopic({ title: "t", summary: "a", score: 10, dedupeKey: "k", sourceItemIds: [], now: NOW });
      expect((await store.topicByDedupeKey("k"))?.id).toBe(t!.id);
      await store.updateTopicContent(t!.id, { summary: "b", score: 55, sourceItemIds: [] });
      expect(await store.getTopic(t!.id)).toMatchObject({ summary: "b", score: 55, status: "queued" });
      await store.updateTopicContent(t!.id, { score: 60 });
      expect(await store.getTopic(t!.id)).toMatchObject({ summary: "b", score: 60 });
      await expect(store.updateTopicContent(9999, { score: 1 })).rejects.toThrow();
    });

    it("persists structured topic details, validates them on read and updates them in place", async () => {
      const details = {
        origin: "scout" as const,
        company: "openai",
        changeKind: "price_change" as const,
        brief: "Luna input price lowered.",
        models: [{ entityId: "gpt-6-luna", name: "GPT-6 Luna", isNew: false }],
        importance: { level: "high" as const, reasons: ["price cut"] },
        entityUpdate: { needed: true, entityIds: ["gpt-6-luna"], note: "" },
        sourceUrls: ["https://openai.com/api/pricing"],
        detectedAt: "2026-12-22T06:00:00.000Z",
      };
      const t = (await store.enqueueTopic({ title: "d", summary: "rendered", score: 1, dedupeKey: "details-1", sourceItemIds: [], now: NOW, details }))!;
      expect(t.details).toEqual(details);
      expect((await store.getTopic(t.id))!.details).toEqual(details);
      expect((await store.enqueueTopic({ title: "legacy", summary: null, score: 1, dedupeKey: "details-2", sourceItemIds: [], now: NOW }))!.details).toBeNull();
      await store.updateTopicContent(t.id, { details: { ...details, importance: { level: "low", reasons: [] } } });
      expect((await store.getTopic(t.id))!.details!.importance.level).toBe("low");
      await store.updateTopicContent(t.id, { score: 3 });
      expect((await store.getTopic(t.id))!.details!.importance.level).toBe("low");
      // Malformed details are not trusted: read back as null (scored by the legacy heuristics).
      await store.updateTopicContent(t.id, { details: { ...details, changeKind: "launch-everything" } as unknown as typeof details });
      expect((await store.getTopic(t.id))!.details).toBeNull();
    });

    it("claims a chosen topic by id only while it is queued (or its claim is stale)", async () => {
      const a = (await store.enqueueTopic({ title: "a", summary: null, score: 10, dedupeKey: "by-id-a", sourceItemIds: [], now: NOW }))!;
      await store.enqueueTopic({ title: "b", summary: null, score: 90, dedupeKey: "by-id-b", sourceItemIds: [], now: NOW });
      const stale = new Date(NOW.getTime() - 3_600_000);
      expect(await store.claimTopic(a.id, "w1", NOW, stale)).toMatchObject({ id: a.id, status: "claimed", claimedBy: "w1", attempts: 1 });
      expect(await store.claimTopic(a.id, "w2", NOW, stale)).toBeNull();
      expect(await store.claimTopic(999_999, "w2", NOW, stale)).toBeNull();
      const later = new Date(NOW.getTime() + 7_200_000);
      expect(await store.claimTopic(a.id, "w3", later, new Date(later.getTime() - 3_600_000))).toMatchObject({ claimedBy: "w3", attempts: 2 });
      await store.setTopicStatus(a.id, "published");
      expect(await store.claimTopic(a.id, "w4", later, later)).toBeNull();
      const racing = await Promise.all(Array.from({ length: 5 }, (_, i) => store.claimTopic(a.id + 1, `r${i}`, NOW, new Date(0))));
      expect(racing.filter((c) => c !== null)).toHaveLength(1);
    });

    it("concurrent topic claims never hand one topic to two workers", async () => {
      for (let i = 0; i < 5; i++) await store.enqueueTopic({ title: `t${i}`, summary: null, score: i, dedupeKey: `c${i}`, sourceItemIds: [], now: NOW });
      const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => store.claimNextTopic(`w${i}`, NOW, new Date(0))));
      const ids = claims.filter((c) => c !== null).map((c) => c!.id);
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size).toBe(5);
    });

    it("records refusals with their reason, and reservation refusals carry theirs", async () => {
      const r = await store.recordRefusal({
        runId: randomUUID(),
        role: "scout",
        model: "claude-haiku-5-5",
        dryRun: false,
        inputSummary: "x",
        reason: "halted",
        period: PERIOD,
        now: NOW,
      });
      expect(r).toMatchObject({ status: "refused", refusalReason: "halted", reservedMicros: 0, costMicros: 0 });
      expect((await store.getRun(r.id))?.refusalReason).toBe("halted");
      const big = await store.reserveRun(reserveReq({ amountMicros: toMicros(20) }));
      expect(big.run.refusalReason).toBe("daily_cap");
      expect(await store.spend(PERIOD)).toEqual({ day: { spentMicros: 0, reservedMicros: 0 }, month: { spentMicros: 0, reservedMicros: 0 } });
    });

    it("range queries: runsBetween and eventsBetween are half-open and ordered", async () => {
      const t = (h: number) => new Date(Date.UTC(2026, 11, 22, h));
      const ids: string[] = [];
      for (const h of [1, 5, 9]) {
        const req = reserveReq({ now: t(h) });
        ids.push(req.runId);
        await store.reserveRun(req);
        await store.recordEvent({ runId: req.runId, type: h === 5 ? "permission_denied" : "run_failed", severity: "info", message: `e${h}`, details: null, now: t(h) });
      }
      expect((await store.runsBetween(t(1), t(9))).map((r) => r.id)).toEqual([ids[0], ids[1]]);
      expect((await store.eventsBetween(t(0), t(24))).map((e) => e.message)).toEqual(["e1", "e5", "e9"]);
      expect((await store.eventsBetween(t(0), t(24), ["permission_denied"])).map((e) => e.message)).toEqual(["e5"]);
      expect(await store.eventsBetween(t(10), t(24))).toEqual([]);
    });

    it("keeps a history of halt/resume and code pause/resume", async () => {
      const t = (m: number) => new Date(NOW.getTime() + m * 60_000);
      await store.setHalted(true, "cap", t(1));
      await store.setHalted(false, null, t(2));
      await store.setCodeChangesPaused(true, "health", t(3));
      await store.setCodeChangesPaused(false, null, t(4));
      expect((await store.stateHistory()).map((h) => [h.kind, h.reason, h.at.toISOString()])).toEqual([
        ["halted", "cap", t(1).toISOString()],
        ["resumed", null, t(2).toISOString()],
        ["code_paused", "health", t(3).toISOString()],
        ["code_resumed", null, t(4).toISOString()],
      ]);
      expect((await store.stateHistory(t(3))).map((h) => h.kind)).toEqual(["halted", "resumed"]);
    });

    it("stores and reads heartbeats", async () => {
      expect(await store.getHeartbeat("scheduler")).toBeNull();
      await store.recordHeartbeat("scheduler", "a", NOW, { jobs: 2 });
      await store.recordHeartbeat("scheduler", "b", new Date(NOW.getTime() + 1000));
      expect(await store.getHeartbeat("scheduler")).toMatchObject({ owner: "b", at: new Date(NOW.getTime() + 1000) });
    });

    it("logs every source check, counts scans and new items per window, and finds failure streaks", async () => {
      const d = (day: number, h = 12) => new Date(Date.UTC(2026, 11, day, h));
      const a = await store.upsertSource({ kind: "rss", url: "https://a.test/feed", name: "A" });
      const b = await store.upsertSource({ kind: "rss", url: "https://b.test/feed", name: "B" });
      const c = await store.upsertSource({ kind: "rss", url: "https://c.test/feed", name: "C" });
      await store.recordSourceCheck(a.id, { ok: true }, d(15));
      await store.recordSourceCheck(a.id, { ok: false, error: "503" }, d(17));
      await store.recordSourceCheck(a.id, { ok: false, error: "503" }, d(18));
      await store.recordSourceCheck(b.id, { ok: false, error: "dns" }, d(19));
      await store.recordSourceCheck(b.id, { ok: true }, d(20));
      await store.recordSourceCheck(c.id, { ok: false, error: "x" }, d(21));
      expect((await store.sourceChecksBetween(d(17, 0), d(20, 0))).map((x) => [x.sourceId, x.ok])).toEqual([
        [a.id, false],
        [a.id, false],
        [b.id, false],
      ]);
      const streaks = (await store.sourceFailureStreaks()).sort((x, y) => x.sourceId - y.sourceId);
      expect(streaks).toEqual([
        { sourceId: a.id, failingSince: d(17), failures: 2 },
        { sourceId: c.id, failingSince: d(21), failures: 1 },
      ]);
      for (const [i, day] of [17, 18, 18, 22].entries()) {
        await store.addSourceItem({ sourceId: a.id, url: `https://a.test/${i}`, urlHash: `u${i}`, contentHash: null, title: null, publishedAt: null, now: d(day) });
      }
      expect(await store.countSourceItemsBetween(d(18, 0), d(19, 0))).toBe(2);
    });

    it("lists topics, counts them by status, and requeues with an attempt refund and a reason", async () => {
      const t1 = await store.enqueueTopic({ title: "one", summary: null, score: 5, dedupeKey: "t1", sourceItemIds: [], now: NOW });
      await store.enqueueTopic({ title: "two", summary: null, score: 1, dedupeKey: "t2", sourceItemIds: [], now: new Date(NOW.getTime() + 1000) });
      const claimed = await store.claimNextTopic("w", NOW, new Date(0));
      expect(claimed?.id).toBe(t1!.id);
      await store.setTopicStatus(t1!.id, "queued", { reason: "publish failed", refundAttempt: true });
      expect(await store.getTopic(t1!.id)).toMatchObject({ status: "queued", attempts: 0, claimedBy: null, statusReason: "publish failed" });
      await store.setTopicStatus(t1!.id, "rejected", { reason: "unsourced claims" });
      expect(await store.topicCountsByStatus()).toEqual({ queued: 1, claimed: 0, drafted: 0, published: 0, rejected: 1, discarded: 0 });
      expect((await store.listTopics("queued")).map((x) => x.title)).toEqual(["two"]);
      expect((await store.topicsCreatedBetween(NOW, new Date(NOW.getTime() + 500))).map((x) => x.title)).toEqual(["one"]);
    });

    it("records posts and returns verifications in a window with their topic title", async () => {
      const topic = await store.enqueueTopic({ title: "GPT-6 pricing", summary: null, score: 9, dedupeKey: "g6", sourceItemIds: [], now: NOW });
      await store.recordVerification({ runId: null, topicId: topic!.id, draftPath: "content/posts/en/g6.mdx", verdict: "rejected", attempt: 1, reasons: ["r"], now: NOW });
      await store.recordVerification({ runId: null, topicId: null, draftPath: "content/posts/en/x.mdx", verdict: "approved", attempt: 1, reasons: [], now: new Date(NOW.getTime() + 1) });
      const vs = await store.verificationsBetween(NOW, new Date(NOW.getTime() + 60_000));
      expect(vs.map((v) => [v.draftPath, v.topicTitle, v.verdict])).toEqual([
        ["content/posts/en/g6.mdx", "GPT-6 pricing", "rejected"],
        ["content/posts/en/x.mdx", null, "approved"],
      ]);
      await store.recordPost({ slug: "g6", language: "en", type: "analysis", status: "drafted", path: "content/posts/en/g6.mdx", runId: null, topicId: topic!.id, commit: null, now: NOW });
      await store.recordPost({ slug: "g6", language: "tr", type: "analysis", status: "published", path: "content/posts/tr/g6.mdx", runId: null, topicId: topic!.id, commit: "abc", now: new Date(NOW.getTime() + 5) });
      expect((await store.postsBetween(NOW, new Date(NOW.getTime() + 5))).map((p) => [p.language, p.status])).toEqual([["en", "drafted"]]);
      expect((await store.postsBetween(NOW, new Date(NOW.getTime() + 6)))[1]).toMatchObject({ language: "tr", status: "published", commit: "abc", topicId: topic!.id });
    });

    it("records verifications per draft", async () => {
      await store.recordVerification({ runId: null, topicId: null, draftPath: "content/posts/en/x.mdx", verdict: "rejected", attempt: 1, reasons: ["claim 3 unsourced"], now: NOW });
      await store.recordVerification({ runId: null, topicId: null, draftPath: "content/posts/en/x.mdx", verdict: "approved", attempt: 2, reasons: [], now: NOW });
      const v = await store.verificationsFor("content/posts/en/x.mdx");
      expect(v.map((x) => [x.verdict, x.attempt, x.reasons])).toEqual([
        ["rejected", 1, ["claim 3 unsourced"]],
        ["approved", 2, []],
      ]);
    });

    describe("search console snapshots", () => {
      const m = { clicks: 2, impressions: 40, ctr: 0.05, position: 11.5 };
      const target = (country: string, position: number) => ({ country, query: "openai", clicks: 1, impressions: 10, ctr: 0.1, position });
      const top = (kind: "query" | "page", country: string, key: string, rank: number) => ({ kind, country, key, rank, ...m });

      it("stores a day and replaces only the parts it is given", async () => {
        await store.saveSearchDay({ day: "2026-12-19", now: NOW, target: [target("TUR", 12), target("USA", 60)], topQueries: [top("query", "TUR", "openai", 1)], topPages: [top("page", "", "https://openai.com.tr/", 1)] });
        await store.saveSearchDay({ day: "2026-12-19", now: new Date(NOW.getTime() + 1000), target: [target("TUR", 9)] });
        const [d] = await store.searchDays("2026-12-19", "2026-12-19");
        expect(d!.target.map((r) => [r.country, r.position])).toEqual([["TUR", 9]]); // replaced as a whole (USA gone)
        expect(d!.top.map((r) => [r.kind, r.key])).toEqual([["query", "openai"], ["page", "https://openai.com.tr/"]]); // untouched
        expect(d!.targetFetchedAt?.getTime()).toBe(NOW.getTime() + 1000);
        expect(d!.queriesFetchedAt?.getTime()).toBe(NOW.getTime());
      });

      it("is idempotent and keeps text exactly as given (it is data)", async () => {
        const hostile = "<img src=x onerror=1> '); drop table search_days; -- | `x`";
        const write = () => store.saveSearchDay({ day: "2026-12-18", now: NOW, target: [target("TUR", 12)], topQueries: [top("query", "TUR", hostile, 1), top("query", "TUR", hostile, 2)] });
        await write();
        await write();
        const days = await store.searchDays("2026-12-01", "2026-12-31");
        expect(days).toHaveLength(1);
        expect(days[0]!.top.map((r) => r.key)).toEqual([hostile]);
        expect(days[0]!.target).toHaveLength(1);
      });

      it("a part given as an empty list clears the part (a day with no rows is different from a day never fetched)", async () => {
        await store.saveSearchDay({ day: "2026-12-17", now: NOW, target: [target("TUR", 12)] });
        await store.saveSearchDay({ day: "2026-12-17", now: NOW, target: [] });
        const [d] = await store.searchDays("2026-12-17", "2026-12-17");
        expect(d!.target).toEqual([]);
        expect(d!.targetFetchedAt).not.toBeNull();
        expect(d!.queriesFetchedAt).toBeNull();
        expect(await store.searchDays("2026-12-01", "2026-12-16")).toEqual([]);
      });

      it("range queries are inclusive and ordered", async () => {
        for (const day of ["2026-12-03", "2026-12-01", "2026-12-02"]) await store.saveSearchDay({ day, now: NOW, target: [target("TUR", 5)] });
        expect((await store.searchDays("2026-12-01", "2026-12-02")).map((d) => d.day)).toEqual(["2026-12-01", "2026-12-02"]);
      });

      it("records one run per day (upsert) and reads them back", async () => {
        const run = { runDay: "2026-12-22", status: "partial" as const, reason: null, dataThrough: "2026-12-19", sitemapSize: 40, inspected: 7, errors: ["a", "b"], finishedAt: NOW };
        await store.recordSearchRun(run);
        await store.recordSearchRun({ ...run, status: "ok", errors: [], inspected: 9 });
        await store.recordSearchRun({ runDay: "2026-12-23", status: "unavailable", reason: "no key", dataThrough: null, sitemapSize: null, inspected: 0, errors: [], finishedAt: NOW });
        // sitemapUrls (5.R1, migration 008) reads back as null when the run recorded none.
        expect(await store.searchRuns("2026-12-01", "2026-12-31")).toEqual([
          { ...run, status: "ok", errors: [], inspected: 9, sitemapUrls: null },
          { runDay: "2026-12-23", status: "unavailable", reason: "no key", dataThrough: null, sitemapSize: null, sitemapUrls: null, inspected: 0, errors: [], finishedAt: NOW },
        ]);
        await store.recordSearchRun({ ...run, runDay: "2026-12-24", sitemapUrls: ["https://openai.com.tr/a/", "https://openai.com.tr/b/"] });
        expect((await store.searchRuns("2026-12-24", "2026-12-24"))[0]!.sitemapUrls).toEqual(["https://openai.com.tr/a/", "https://openai.com.tr/b/"]);
      });

      it("keeps index status history per (url, day) and answers 'latest as of a day'", async () => {
        const row = (url: string, checkedDay: string, verdict: string) => ({ url, checkedDay, verdict, coverageState: "x", lastCrawlTime: checkedDay === "2026-12-01" ? null : NOW, checkedAt: NOW });
        await store.saveIndexStatuses([row("https://a/", "2026-12-01", "NEUTRAL"), row("https://b/", "2026-12-01", "PASS")]);
        await store.saveIndexStatuses([row("https://a/", "2026-12-10", "PASS"), row("https://a/", "2026-12-10", "PASS")]);
        const verdicts = async (day: string) => (await store.latestIndexStatuses(day)).map((r) => [r.url, r.verdict, r.checkedDay]);
        expect(await verdicts("2026-12-05")).toEqual([["https://a/", "NEUTRAL", "2026-12-01"], ["https://b/", "PASS", "2026-12-01"]]);
        expect(await verdicts("2026-12-31")).toEqual([["https://a/", "PASS", "2026-12-10"], ["https://b/", "PASS", "2026-12-01"]]);
        expect(await verdicts("2026-11-30")).toEqual([]);
        expect((await store.latestIndexStatuses("2026-12-05"))[0]!.lastCrawlTime).toBeNull();
      });
    });
  });
}
