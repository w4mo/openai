/**
 * The Turkish daily report reads the scout's data through the existing store methods:
 * source health ("3 gün ya da daha uzun süredir hata veren kaynaklar"), scan and new-item
 * counts, and the scouted topics with their scores. Deterministic: no wall clock.
 */
import { describe, expect, it } from "vitest";
import { generateDailyReport } from "../src/reports/index.js";
import { storeExtras } from "../src/reports/gather.js";
import { runScan } from "../src/sources/scan.js";
import { queueCandidate } from "../src/scout/dedupe.js";
import type { QueueCandidate } from "../src/scout/ingest.js";
import { config } from "./reports/seed.js";
import { def, fakeWeb, makeKit } from "./sources-kit.js";

const FEED = "https://blog.example.com/feed.xml";
const PAGE = "https://pricing.example.com/p";

describe("daily report with scout data", () => {
  it("shows a source failing for 3+ days with its error, the day's scans and new items, and the scouted topics", async () => {
    const web = fakeWeb({
      [FEED]: { body: `<?xml version="1.0"?><rss version="2.0"><channel><title>b</title><item><title>Kimi K3.2 launch</title><link>https://blog.example.com/k32</link><guid>k32</guid><pubDate>Mon, 21 Dec 2026 20:00:00 GMT</pubDate></item></channel></rss>` },
      [PAGE]: { status: 403, body: "<title>Attention Required! | Cloudflare</title>" },
    });
    const kit = makeKit(web);
    kit.clock.now = new Date("2026-12-18T09:00:00Z");
    await kit.register([def({ id: "blog", url: FEED, method: "feed", kind: "feed", company: "moonshot" }), def({ id: "pricing", url: PAGE, company: "openai" })]);
    // The page is blocked from the 18th on; the scout scans every 4 hours.
    for (let i = 0; i < 6 * 4 + 1; i += 1) {
      await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
      kit.clock.advance(4 * 3_600_000);
    }
    // On the 22nd the scout also queued a topic.
    kit.clock.now = new Date("2026-12-22T09:00:00Z");
    const candidate: QueueCandidate = {
      title: "Moonshot launches Kimi K3.2 Flash",
      summary: "A new Flash tier is announced.",
      score: 74,
      company: "moonshot",
      changeKind: "new_model",
      models: [{ entityId: null, name: "Kimi K3.2 Flash", isNew: true }],
      facts: [{ statement: "Announced", quote: "Kimi K3.2 launch", sourceUrl: "https://blog.example.com/k32", sourceId: 1, itemIds: [], effectiveDate: null, factHash: "h1" }],
      importance: { level: "medium", reasons: ["new tier"] },
      entityUpdate: { needed: false, entityIds: [], note: "" },
      sourceItemIds: [],
    };
    await queueCandidate({ store: kit.store, state: kit.state }, candidate, { now: kit.clock.now, dryRun: false });
    kit.clock.now = new Date("2026-12-23T00:10:00+03:00");

    const { markdown } = await generateDailyReport({ store: kit.store, extras: storeExtras(kit.store), config: config("/nonexistent"), clock: () => kit.clock.now }, "2026-12-22");
    expect(markdown).toContain("3 gün ya da daha uzun süredir hata veren kaynaklar:");
    expect(markdown).toContain("openai: pricing");
    expect(markdown).toContain(PAGE);
    expect(markdown).toMatch(/son hata: bot_challenge: bot challenge \(HTTP 403\)/);
    expect(markdown).toMatch(/Bu gün yapılan tarama: \d+/);
    expect(markdown).toContain("74 puan: Moonshot launches Kimi K3.2 Flash (durum: sırada)");
    expect(markdown).toContain("Kayıtlı kaynak: 2 (etkin: 2)");
    expect(markdown).toContain("Kaynak bozuk: openai: pricing");
    // Deterministic: the same inputs give the same text.
    const again = await generateDailyReport({ store: kit.store, extras: storeExtras(kit.store), config: config("/nonexistent"), clock: () => kit.clock.now }, "2026-12-22");
    expect(again.markdown).toBe(markdown);
  });
});
