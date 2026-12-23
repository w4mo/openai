/** One behavioural suite for registry sync and scout state, run against the memory and the Postgres store. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncRegistry } from "../src/sources/registry.js";
import { sourceStateFor } from "../src/sources/state.js";
import type { Store } from "../src/store/types.js";
import { def } from "./sources-kit.js";

const NOW = new Date("2026-12-22T10:00:00Z");

export function sourcesContract(name: string, make: () => Promise<Store>, cleanup: (s: Store) => Promise<void> = (s) => s.close()) {
  describe(`${name}: registry sync and scout state`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await make();
    });
    afterEach(async () => {
      await cleanup(store);
    });

    const A = def({ id: "openai-pricing", url: "https://developers.openai.com/api/docs/pricing" });
    const B = def({ id: "anthropic-news", company: "anthropic", kind: "blog", url: "https://www.anthropic.com/news", priority: "normal" });
    const enabledOf = async (id: string) => {
      const meta = (await sourceStateFor(store).listMeta()).find((m) => m.registryId === id)!;
      return (await store.listSources()).find((s) => s.id === meta.sourceId)!.enabled;
    };

    it("sync is idempotent: the second run changes nothing", async () => {
      const first = await syncRegistry(store, [A, B]);
      expect(first).toMatchObject({ added: ["openai-pricing", "anthropic-news"], updated: [], disabled: [], reenabled: [], unchanged: 0 });
      const before = JSON.stringify(await sourceStateFor(store).listMeta());
      const second = await syncRegistry(store, [A, B]);
      expect(second).toMatchObject({ added: [], updated: [], disabled: [], reenabled: [], unchanged: 2 });
      expect(JSON.stringify(await sourceStateFor(store).listMeta())).toBe(before);
      expect(await store.listSources()).toHaveLength(2);
    });

    it("upserts by URL: edits to metadata update in place, with the same source id", async () => {
      await syncRegistry(store, [A]);
      const id = (await store.listSources())[0]!.id;
      const r = await syncRegistry(store, [{ ...A, priority: "low", notes: "changed" }]);
      expect(r.updated).toEqual(["openai-pricing"]);
      expect((await store.listSources())[0]!.id).toBe(id);
      expect(await sourceStateFor(store).getMeta(id)).toMatchObject({ priority: "low", notes: "changed" });
    });

    it("a source removed from the file is disabled, never deleted, and returns enabled if it comes back", async () => {
      await syncRegistry(store, [A, B]);
      const removed = await syncRegistry(store, [A]);
      expect(removed.disabled).toEqual(["anthropic-news"]);
      expect(await store.listSources()).toHaveLength(2);
      expect(await enabledOf("anthropic-news")).toBe(false);
      expect((await sourceStateFor(store).listMeta()).find((m) => m.registryId === "anthropic-news")).toMatchObject({ inRegistry: false, disabledReason: "removed" });
      expect((await syncRegistry(store, [A])).disabled).toEqual([]);
      const back = await syncRegistry(store, [A, B]);
      expect(back.reenabled).toEqual(["anthropic-news"]);
      expect(await enabledOf("anthropic-news")).toBe(true);
    });

    it("a disabled source stays disabled: sync never turns it back on", async () => {
      await syncRegistry(store, [A, B]);
      const state = sourceStateFor(store);
      const bId = (await state.listMeta()).find((m) => m.registryId === "anthropic-news")!.sourceId;
      await store.setSourceEnabled(bId, false);
      await state.patchFetchState(bId, { disabledReason: "operator" });
      await syncRegistry(store, [A, B]);
      await syncRegistry(store, [A]);
      await syncRegistry(store, [A, B]);
      expect(await enabledOf("anthropic-news")).toBe(false);
    });

    it("enabled:false in the file disables a source and keeps it disabled", async () => {
      await syncRegistry(store, [A, { ...B, enabled: false }]);
      expect(await enabledOf("anthropic-news")).toBe(false);
      await syncRegistry(store, [A, B]);
      expect(await enabledOf("anthropic-news")).toBe(false);
    });

    it("the same registry id with a new URL retires the old row and adds a new one", async () => {
      await syncRegistry(store, [A]);
      const moved = { ...A, url: "https://developers.openai.com/api/docs/pricing-v2" };
      const r = await syncRegistry(store, [moved]);
      expect(r.added).toEqual(["openai-pricing"]);
      expect(r.disabled).toEqual(["openai-pricing"]);
      const metas = await sourceStateFor(store).listMeta();
      expect(metas.filter((m) => m.inRegistry).map((m) => m.registryId)).toEqual(["openai-pricing"]);
      expect(await store.listSources()).toHaveLength(2);
      expect((await syncRegistry(store, [moved])).unchanged).toBe(1);
    });

    it("keeps fetch state, applies patches (null clears), and stores check detail", async () => {
      await syncRegistry(store, [A]);
      const state = sourceStateFor(store);
      const id = (await store.listSources())[0]!.id;
      await state.patchFetchState(id, { etag: '"x"', lastHash: "h", lastText: "t", nextCheckAt: NOW, pending: { sourceId: id, registryId: "openai-pricing", company: "openai", kind: "pricing_page", url: A.url, detectedAt: NOW.toISOString(), contentHash: "h", diff: { added: ["a"], removed: [], addedTotal: 1, removedTotal: 0, truncated: false }, items: [], sourceItemIds: [] } });
      expect(await state.getMeta(id)).toMatchObject({ etag: '"x"', lastHash: "h", lastText: "t", nextCheckAt: NOW, pending: { diff: { added: ["a"] } } });
      await syncRegistry(store, [{ ...A, notes: "n" }]);
      expect(await state.getMeta(id)).toMatchObject({ etag: '"x"', lastHash: "h", notes: "n" });
      await state.patchFetchState(id, { pending: null, etag: null });
      expect(await state.getMeta(id)).toMatchObject({ pending: null, etag: null, lastHash: "h" });
      await expect(state.patchFetchState(9999, { etag: "x" })).rejects.toThrow();

      await store.recordSourceCheck(id, { ok: false, error: "http_error: HTTP 503" }, NOW);
      await state.recordCheckDetail(id, NOW, { outcome: "failed", failure: "http_error", httpStatus: 503, bytes: 12, durationMs: 40, changed: false }, "http_error: HTTP 503");
      const later = new Date(NOW.getTime() + 60_000);
      await store.recordSourceCheck(id, { ok: true }, later);
      await state.recordCheckDetail(id, later, { outcome: "changed", failure: null, httpStatus: 200, bytes: 999, durationMs: 15, changed: true }, null);
      const rows = await state.recentChecks(id, 10);
      expect(rows.map((r) => [r.outcome, r.failure, r.httpStatus, r.bytes, r.changed])).toEqual([
        ["changed", null, 200, 999, true],
        ["failed", "http_error", 503, 12, false],
      ]);
    });

    it("stores topic evidence once per fact", async () => {
      const state = sourceStateFor(store);
      const t = await store.enqueueTopic({ title: "t", summary: null, score: 50, dedupeKey: "k", sourceItemIds: [], now: NOW });
      const ev = { topicId: t!.id, factHash: "f1", statement: "s", quote: "q", sourceUrl: "https://x.test/", sourceId: null, observedAt: NOW };
      expect(await state.addEvidence(ev)).toBe(true);
      expect(await state.addEvidence(ev)).toBe(false);
      expect(await state.addEvidence({ ...ev, factHash: "f2", quote: "q2" })).toBe(true);
      expect((await state.evidenceFor(t!.id)).map((e) => e.factHash)).toEqual(["f1", "f2"]);
      // The date a fact takes effect, per fact; anything that is not YYYY-MM-DD is dropped.
      expect(await state.addEvidence({ ...ev, factHash: "f3", effectiveDate: "2026-10-24" })).toBe(true);
      expect(await state.addEvidence({ ...ev, factHash: "f4", effectiveDate: "October 24" })).toBe(true);
      expect((await state.evidenceFor(t!.id)).map((e) => e.effectiveDate ?? null)).toEqual([null, null, "2026-10-24", null]);
    });
  });
}
