/**
 * Deterministic change detection: baseline, unchanged, real change, cosmetic noise,
 * conditional requests, failures that must never read as "changed" (bot challenge, login
 * wall, empty or collapsed body, non-feed body), back-off, feeds, scan caps and ordering.
 */
import { describe, expect, it } from "vitest";
import { failureDelayMs, mergePending } from "../src/sources/detect.js";
import { collectPending, interleaveByHost, runScan } from "../src/sources/scan.js";
import { def, fakeWeb, fixture, makeKit, page } from "./sources-kit.js";

const URL1 = "https://pricing.example.com/p";
const price = (n: string, extra = "") => page(`<p>Model A costs $${n} per 1M input tokens.</p>${extra}`);

async function pageKit(initial = price("1.00")) {
  const web = fakeWeb({ [URL1]: { body: initial, headers: { etag: '"e1"' } } });
  const kit = makeKit(web);
  await kit.register([def({ id: "pricing", url: URL1 })]);
  return { web, kit };
}

describe("page sources", () => {
  it("first check is a silent baseline, then unchanged", async () => {
    const { kit } = await pageKit();
    const a = await kit.check("pricing");
    expect(a.detail).toMatchObject({ outcome: "baseline", changed: false, httpStatus: 200, failure: null });
    expect(a.detail.bytes).toBeGreaterThan(300);
    expect(a.change).toBeNull();
    kit.clock.advance(1000);
    expect((await kit.check("pricing")).detail).toMatchObject({ outcome: "unchanged", changed: false });
  });

  it("records every attempt in source_checks with detail, and updates the source counters", async () => {
    const { kit } = await pageKit();
    await kit.check("pricing");
    kit.clock.advance(1000);
    await kit.check("pricing");
    const { source, meta } = await kit.rec("pricing");
    const checks = await kit.store.sourceChecksBetween(new Date(0), new Date("2027-01-01"));
    expect(checks).toHaveLength(2);
    expect(source).toMatchObject({ consecutiveFailures: 0, lastError: null });
    const rows = await kit.state.recentChecks(meta.sourceId, 5);
    expect(rows.map((r) => r.outcome)).toEqual(["unchanged", "baseline"]);
    expect(rows[0]).toMatchObject({ httpStatus: 200, changed: false });
    expect(rows[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("detects a real price change, with the diff, and keeps it pending until consumed", async () => {
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    web.set(URL1, { body: price("0.80") });
    kit.clock.advance(1000);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "changed", changed: true });
    expect(r.change?.diff?.added.join("\n")).toContain("$0.80");
    expect(r.change?.diff?.removed.join("\n")).toContain("$1.00");
    expect((await kit.rec("pricing")).meta.pending?.diff?.addedTotal).toBe(1);
    // A second change before the model step ran is merged into the same pending change.
    web.set(URL1, { body: price("0.70") });
    kit.clock.advance(1000);
    await kit.check("pricing");
    const pending = (await kit.rec("pricing")).meta.pending!;
    expect(pending.diff!.added.join("\n")).toMatch(/\$0\.80[\s\S]*\$0\.70/);
  });

  it("does not treat cosmetic noise as a change: relative times, tokens, tracking params, nav, footer", async () => {
    const { web, kit } = await pageKit(price("1.00", "<p>Updated 3 hours ago</p><p>session AAAAAAAAAAAAAAAAAAAAAAAAAAAA1</p><p>https://x.example.com/a?utm_source=one</p>"));
    await kit.check("pricing");
    web.set(URL1, { body: price("1.00", "<p>Updated 9 hours ago</p><p>session BBBBBBBBBBBBBBBBBBBBBBBBBBBB2</p><p>https://x.example.com/a?utm_source=two</p>").replace("Home", "Start page").replace("(c) 2026", "(c) 2027") });
    kit.clock.advance(1000);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "unchanged", changed: false });
    expect((await kit.rec("pricing")).meta.pending).toBeNull();
  });

  it("a reordered page is noise_only: the hash moves but no line was added or removed", async () => {
    const two = (a: string, b: string) => page(`<p>${a}</p><p>${b}</p>`);
    const { web, kit } = await pageKit(two("Model A costs $1.00 per 1M tokens.", "Model B costs $2.00 per 1M tokens."));
    await kit.check("pricing");
    web.set(URL1, { body: two("Model B costs $2.00 per 1M tokens.", "Model A costs $1.00 per 1M tokens.") });
    kit.clock.advance(1000);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "noise_only", changed: false });
    expect(r.change).toBeNull();
  });

  it("sends validators once it has a baseline and treats 304 as ok and unchanged", async () => {
    const { web, kit } = await pageKit();
    web.set(URL1, (req) => (req.headers["if-none-match"] === '"e1"' ? { status: 304 } : { body: price("1.00"), headers: { etag: '"e1"' } }));
    await kit.check("pricing");
    kit.clock.advance(1000);
    const r = await kit.check("pricing");
    expect(web.requests.filter((q) => q.url === URL1).at(-1)!.headers["if-none-match"]).toBe('"e1"');
    expect(r.detail).toMatchObject({ outcome: "not_modified", httpStatus: 304, changed: false, failure: null });
    expect((await kit.rec("pricing")).source.consecutiveFailures).toBe(0);
  });

  it("a bot-challenge page served with 200 is a failed check, never a change", async () => {
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    web.set(URL1, { body: fixture("xai-news-challenge.html") });
    kit.clock.advance(1000);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "bot_challenge", changed: false });
    expect(r.error).toMatch(/^bot_challenge:/);
    expect(r.change).toBeNull();
    const { source, meta } = await kit.rec("pricing");
    expect(source).toMatchObject({ consecutiveFailures: 1 });
    // The stored baseline is untouched, so when the page recovers there is no false diff.
    expect(meta.lastText).toContain("$1.00");
    web.set(URL1, { body: price("1.00") });
    kit.clock.advance(10 * 3_600_000);
    expect((await kit.check("pricing")).detail.outcome).toBe("unchanged");
  });

  it("recognises the recorded challenge when it arrives as HTTP 403", async () => {
    const { web, kit } = await pageKit();
    web.set(URL1, { status: 403, body: fixture("xai-news-challenge.html") });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "bot_challenge", httpStatus: 403 });
  });

  it("a login wall, an empty body and a collapsed body are failures", async () => {
    const { web, kit } = await pageKit(price("1.00", `<p>${"Detailed pricing notes for every tier. ".repeat(80)}</p>`));
    await kit.check("pricing");
    const cases: Array<[string, string, string]> = [
      ["login_wall", `<html><head><title>Sign in</title></head><body><h1>Sign in to continue</h1><input type="password"></body></html>`, "login"],
      ["empty_body", "<html><body></body></html>", "empty"],
      ["empty_body", page("<p>tiny</p>").slice(0, 40), "truncated"],
    ];
    for (const [kind, body] of cases) {
      web.set(URL1, { body });
      kit.clock.advance(10 * 3_600_000);
      const r = await kit.check("pricing");
      expect(r.detail, kind).toMatchObject({ outcome: "failed", failure: kind, changed: false });
    }
    // Long page collapses to a short but non-empty one.
    web.set(URL1, { body: `<html><head><title>P</title></head><body><main><p>${"Replacement sentence about billing. ".repeat(9)}</p></main></body></html>` });
    kit.clock.advance(10 * 3_600_000);
    const collapsed = await kit.check("pricing");
    expect(collapsed.detail).toMatchObject({ outcome: "failed", failure: "empty_body" });
    expect(collapsed.error).toContain("collapsed");
  });

  it("a redirect to a sign-in URL is a login wall", async () => {
    const { web, kit } = await pageKit();
    web.set(URL1, { status: 302, headers: { location: "https://pricing.example.com/login?next=/p" } });
    web.set("https://pricing.example.com/login?next=/p", { body: page("<p>Welcome back. Please enter your details to continue to your account.</p>") });
    expect((await kit.check("pricing")).detail).toMatchObject({ outcome: "failed", failure: "login_wall" });
  });

  it("refuses a source that redirects to a private address and records the failure", async () => {
    const { web, kit } = await pageKit();
    web.set(URL1, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "url_refused" });
    expect(web.requests.some((q) => q.url.includes("169.254"))).toBe(false);
  });

  it("respects robots.txt: a disallowed source is not fetched and counts as failed", async () => {
    const { web, kit } = await pageKit();
    web.set("https://pricing.example.com/robots.txt", { body: "User-agent: *\nDisallow: /p\n" });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "robots_disallowed" });
    expect(web.requests.some((q) => q.url === URL1)).toBe(false);
  });

  it("HTTP errors, timeouts and size limits are failures with details", async () => {
    const { web, kit } = await pageKit();
    web.set(URL1, { status: 500, body: "oops" });
    expect((await kit.check("pricing")).detail).toMatchObject({ outcome: "failed", failure: "http_error", httpStatus: 500 });
    web.set(URL1, { stream: { chunks: 100, chunkBytes: 1000 } });
    const small = makeKit(web, { maxBytes: 5000 });
    await small.register([def({ id: "pricing", url: URL1 })]);
    expect((await small.check("pricing")).detail).toMatchObject({ failure: "too_large" });
    const slow = makeKit(fakeWeb({ [URL1]: { hang: true } }), { timeoutMs: 30 });
    await slow.register([def({ id: "pricing", url: URL1 })]);
    expect((await slow.check("pricing")).detail).toMatchObject({ failure: "timeout" });
  });

  it("a dry run reads and detects but writes nothing", async () => {
    const { kit } = await pageKit();
    const r = await kit.check("pricing", { dryRun: true });
    expect(r.detail.outcome).toBe("baseline");
    expect(await kit.store.sourceChecksBetween(new Date(0), new Date("2027-01-01"))).toHaveLength(0);
    expect((await kit.rec("pricing")).meta.lastHash).toBeNull();
  });
});

describe("failure back-off", () => {
  it("retries on the next scan, then backs off to at most 12 hours, honouring Retry-After", () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => failureDelayMs(n) / 3_600_000)).toEqual([0, 4, 8, 12, 12, 12]);
    expect(failureDelayMs(1, 6 * 3_600_000)).toBe(6 * 3_600_000);
  });

  it("a failing source is skipped until its next-check time and reported after repeated failures", async () => {
    const web = fakeWeb({ [URL1]: { status: 503, body: "down" } });
    const kit = makeKit(web);
    await kit.register([def({ id: "pricing", url: URL1 })]);
    const scan = () => runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
    expect((await scan()).checked).toBe(1); // failure 1: due again at the next scan
    kit.clock.advance(4 * 3_600_000);
    expect((await scan()).checked).toBe(1); // failure 2: next in 4 h
    kit.clock.advance(3_600_000);
    expect((await scan()).checked).toBe(0); // inside the back-off
    kit.clock.advance(3 * 3_600_000);
    expect((await scan()).checked).toBe(1);
    const { source } = await kit.rec("pricing");
    expect(source.consecutiveFailures).toBe(3);
    expect(await kit.store.sourceFailureStreaks()).toEqual([expect.objectContaining({ sourceId: source.id, failures: 3 })]);
    // Recovery resets everything.
    web.set(URL1, { body: price("1.00") });
    kit.clock.advance(12 * 3_600_000);
    await scan();
    expect((await kit.rec("pricing")).source).toMatchObject({ consecutiveFailures: 0, lastError: null });
  });
});

describe("feed sources", () => {
  const FEED = "https://blog.example.com/feed.xml";
  const rss = (...items: Array<[string, string, string]>) =>
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${items.map(([id, title, date]) => `<item><title>${title}</title><link>https://blog.example.com/${id}</link><guid>${id}</guid><pubDate>${date}</pubDate><description>About ${title}.</description></item>`).join("")}</channel></rss>`;
  const OLD: [string, string, string] = ["old", "Old post", "Mon, 01 Jun 2026 10:00:00 GMT"];
  const RECENT: [string, string, string] = ["recent", "Recent post", "Tue, 22 Dec 2026 08:00:00 GMT"];

  async function feedKit(body: string) {
    const web = fakeWeb({ [FEED]: { body } });
    const kit = makeKit(web);
    await kit.register([def({ id: "blog-feed", url: FEED, method: "feed", kind: "feed" })]);
    return { web, kit };
  }

  it("a first check remembers old entries silently and surfaces only recent ones", async () => {
    const { kit } = await feedKit(rss(RECENT, OLD));
    const r = await kit.check("blog-feed");
    expect(r.detail.outcome).toBe("new_items");
    expect(r.change?.items.map((i) => i.id)).toEqual(["recent"]);
    expect(await kit.store.countSourceItemsBetween(new Date(0), new Date("2027-01-01"))).toBe(2);
  });

  it("later checks surface only entries not seen before (by GUID/link) and never twice", async () => {
    const { web, kit } = await feedKit(rss(OLD));
    expect((await kit.check("blog-feed")).detail.outcome).toBe("baseline");
    kit.clock.advance(3_600_000);
    expect((await kit.check("blog-feed")).detail.outcome).toBe("unchanged");
    web.set(FEED, { body: rss(["n1", "Model Z launch", "Tue, 22 Dec 2026 09:30:00 GMT"], OLD) });
    kit.clock.advance(3_600_000);
    const r = await kit.check("blog-feed");
    expect(r.detail).toMatchObject({ outcome: "new_items", changed: true });
    expect(r.change?.items).toEqual([expect.objectContaining({ id: "n1", title: "Model Z launch", summary: "About Model Z launch." })]);
    expect(r.change?.sourceItemIds).toHaveLength(1);
    kit.clock.advance(3_600_000);
    expect((await kit.check("blog-feed")).detail.outcome).toBe("unchanged");
    // An entry that drops out of the feed and returns is not news again.
    web.set(FEED, { body: rss(OLD) });
    kit.clock.advance(3_600_000);
    await kit.check("blog-feed");
    web.set(FEED, { body: rss(["n1", "Model Z launch", "Tue, 22 Dec 2026 09:30:00 GMT"], OLD) });
    kit.clock.advance(3_600_000);
    expect((await kit.check("blog-feed")).detail.outcome).toBe("unchanged");
  });

  it("a feed that turns into an HTML challenge, a non-feed or an empty list is a failure", async () => {
    const { web, kit } = await feedKit(rss(OLD, RECENT));
    await kit.check("blog-feed");
    for (const [body, failure] of [
      [fixture("xai-news-challenge.html"), "bot_challenge"],
      ["<html><body>Hello there</body></html>", "parse_error"],
      [`<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title></channel></rss>`, "empty_body"],
    ] as const) {
      web.set(FEED, { body });
      kit.clock.advance(10 * 3_600_000);
      expect((await kit.check("blog-feed")).detail, failure).toMatchObject({ outcome: "failed", failure, changed: false });
    }
  });

  it("parses the recorded feeds end to end through detection", async () => {
    const web = fakeWeb({ "https://mistral.example.com/rss": { body: fixture("mistral-news.rss.xml") }, "https://status.example.com/feed.atom": { body: fixture("gcloud-status.atom.xml") } });
    const kit = makeKit(web);
    await kit.register([def({ id: "m", url: "https://mistral.example.com/rss", method: "feed", kind: "feed" }), def({ id: "g", url: "https://status.example.com/feed.atom", method: "feed", kind: "status_page" })]);
    expect((await kit.check("m")).detail.failure).toBeNull();
    expect((await kit.check("g")).detail.failure).toBeNull();
    expect(await kit.store.countSourceItemsBetween(new Date(0), new Date("2027-01-01"))).toBeGreaterThan(5);
  });
});

describe("scan caps, ordering and pending", () => {
  it("fetches at most maxSources per scan, high priority and least recently checked first, and defers the rest", async () => {
    const web = fakeWeb();
    const kit = makeKit(web);
    const defs = Array.from({ length: 6 }, (_, i) => def({ id: `s${i}`, url: `https://h${i}.example.com/p`, priority: i < 2 ? "low" : "high" }));
    for (const d of defs) web.set(d.url, { body: price("1.00") });
    await kit.register(defs);
    const first = await runScan(kit.detect, { maxSources: 3, spreadMs: 0, dryRun: false });
    expect(first).toMatchObject({ due: 6, checked: 3, deferred: 3 });
    expect(first.results.map((r) => r.registryId).sort()).toEqual(["s2", "s3", "s4"]);
    kit.clock.advance(1000);
    const second = await runScan(kit.detect, { maxSources: 3, spreadMs: 0, dryRun: false });
    // s2..s4 are high priority (every scan); they are due again, the oldest-checked first: s5 never was.
    expect(second.results.map((r) => r.registryId)).toContain("s5");
    expect(second.checked).toBe(3);
  });

  it("spreads requests with the sleep function and interleaves hosts", async () => {
    const web = fakeWeb();
    const kit = makeKit(web);
    const defs = ["a", "b", "c"].flatMap((h) => [1, 2].map((n) => def({ id: `${h}${n}`, url: `https://${h}.example.com/${n}` })));
    for (const d of defs) web.set(d.url, { body: price("1.00") });
    await kit.register(defs);
    const sleeps: number[] = [];
    const rep = await runScan(kit.detect, { maxSources: 10, spreadMs: 100, dryRun: false, sleep: async (ms) => void sleeps.push(ms) });
    expect(sleeps).toHaveLength(5);
    expect(sleeps.every((ms) => ms >= 100 && ms <= 150)).toBe(true);
    const hosts = rep.results.map((r) => new URL(defs.find((d) => d.id === r.registryId)!.url).hostname);
    expect(hosts.slice(0, 3)).toEqual(["a.example.com", "b.example.com", "c.example.com"]);
    expect(interleaveByHost([{ url: "https://x.t/1" }, { url: "https://x.t/2" }, { url: "https://y.t/1" }]).map((i) => i.url)).toEqual(["https://x.t/1", "https://y.t/1", "https://x.t/2"]);
  });

  it("low-priority sources are not re-fetched before their interval, and disabled sources never", async () => {
    const web = fakeWeb({ [URL1]: { body: price("1.00") }, "https://other.example.com/p": { body: price("2.00") } });
    const kit = makeKit(web);
    await kit.register([def({ id: "lowp", url: URL1, priority: "low" }), def({ id: "off", url: "https://other.example.com/p", enabled: false })]);
    expect((await runScan(kit.detect, { maxSources: 5, spreadMs: 0, dryRun: false })).checked).toBe(1);
    kit.clock.advance(3_600_000);
    expect((await runScan(kit.detect, { maxSources: 5, spreadMs: 0, dryRun: false })).checked).toBe(0);
    kit.clock.advance(20 * 3_600_000);
    expect((await runScan(kit.detect, { maxSources: 5, spreadMs: 0, dryRun: false })).checked).toBe(1);
    expect(web.requests.some((q) => q.url === "https://other.example.com/p")).toBe(false);
  });

  it("collects stored pending changes and, in a dry run, this scan's own", async () => {
    const { web, kit } = await pageKit();
    await runScan(kit.detect, { maxSources: 5, spreadMs: 0, dryRun: false });
    web.set(URL1, { body: price("0.50") });
    kit.clock.advance(1000);
    const dry = await runScan(kit.detect, { maxSources: 5, spreadMs: 0, dryRun: true });
    expect((await collectPending(kit.detect, dry, true, mergePending)).map((p) => p.registryId)).toEqual(["pricing"]);
    expect(await collectPending(kit.detect, dry, false, mergePending)).toEqual([]);
  });
});
