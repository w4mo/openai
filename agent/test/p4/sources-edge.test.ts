/**
 * P4 (task 4.T1), area 1: sources under hostile or broken conditions. Real fetcher, robots,
 * detection and scan code over a scripted fetch (no network, no model). Each test is one
 * concrete scenario; tests titled P4-nn and marked `it.fails` document a known defect.
 */
import { describe, expect, it } from "vitest";
import { generateDailyReport } from "../../src/reports/index.js";
import { storeExtras } from "../../src/reports/gather.js";
import { FetchFailure, SafeFetcher } from "../../src/sources/fetcher.js";
import { parseFeed } from "../../src/sources/feed.js";
import { parseRobots, robotsAllows } from "../../src/sources/robots.js";
import { runScan } from "../../src/sources/scan.js";
import { config } from "../reports/seed.js";
import { def, fakeWeb, makeKit, page, publicDns, type FakeReply } from "../sources-kit.js";

const URL1 = "https://pricing.example.com/p";
const FEED = "https://blog.example.com/feed.xml";
const price = (n: string, extra = "") => page(`<p>Model A costs $${n} per 1M input tokens.</p>${extra}`);
const HOUR = 3_600_000;

async function pageKit(reply: FakeReply = { body: price("1.00") }, fetchOpts = {}) {
  const web = fakeWeb({ [URL1]: reply });
  const kit = makeKit(web, fetchOpts);
  await kit.register([def({ id: "pricing", url: URL1 })]);
  return { web, kit };
}

const rssItem = (o: { guid?: string; link?: string; title: string; date?: string }) =>
  `<item><title>${o.title}</title>${o.link !== undefined ? `<link>${o.link}</link>` : ""}${o.guid !== undefined ? `<guid>${o.guid}</guid>` : ""}${o.date ? `<pubDate>${o.date}</pubDate>` : ""}<description>About ${o.title}.</description></item>`;
const rss = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${items.join("")}</channel></rss>`;
const OLD = "Mon, 01 Jun 2026 10:00:00 GMT";

async function feedKit(body: string) {
  const web = fakeWeb({ [FEED]: { body } });
  const kit = makeKit(web);
  await kit.register([def({ id: "blog", url: FEED, method: "feed", kind: "feed" })]);
  return { web, kit };
}

describe("P4 sources: unreachable, timeouts and HTTP errors never read as change", () => {
  it("an unreachable host (DNS failure) is a failed network check; the baseline and pending state are untouched", async () => {
    const { kit } = await pageKit();
    expect((await kit.check("pricing")).detail.outcome).toBe("baseline");
    const before = (await kit.rec("pricing")).meta;
    const failing = makeKit(kit.web, { resolve: async () => Promise.reject(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" })) }, kit.store);
    kit.clock.advance(HOUR);
    failing.clock.now = kit.clock.now;
    const r = await failing.check("pricing");
    // robots.txt is fetched first, so the DNS failure surfaces as robots_unavailable.
    expect(r.detail).toMatchObject({ outcome: "failed", changed: false });
    expect(["network", "robots_unavailable"]).toContain(r.detail.failure);
    expect(r.error).toMatch(/ENOTFOUND/);
    expect(r.change).toBeNull();
    const after = (await kit.rec("pricing")).meta;
    expect(after.lastHash).toBe(before.lastHash);
    expect(after.lastText).toBe(before.lastText);
    expect(after.pending).toBeNull();
    expect((await kit.rec("pricing")).source.consecutiveFailures).toBe(1);
  });

  it("a connection refused (fetch throws) is a network failure with the cause, not an unexpected error", async () => {
    const { kit } = await pageKit({ fail: Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }) });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "network" });
    expect(r.error).toContain("ECONNREFUSED");
  });

  it("a body that stalls after the headers times out while reading (failure 'timeout', not a hang or a change)", async () => {
    const enc = new TextEncoder();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/robots.txt")) return new Response("nope", { status: 404 });
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode("<!doctype html><html><body><p>partial"));
          init?.signal?.addEventListener("abort", () => c.error(new Error("The operation was aborted")), { once: true });
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const fetcher = new SafeFetcher({ fetchImpl, resolve: publicDns, timeoutMs: 40 });
    const err = await fetcher.fetch({ url: URL1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchFailure);
    expect(err).toMatchObject({ kind: "timeout", message: expect.stringMatching(/while reading/) });
  });

  it.each([400, 401, 404, 410, 451, 500, 502, 504])("HTTP %i after a baseline is a failed check that keeps the baseline (no change, no pending)", async (status) => {
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    const base = (await kit.rec("pricing")).meta.lastHash;
    web.set(URL1, { status, body: "<html><title>error</title><body>Server error</body></html>" });
    kit.clock.advance(HOUR);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "http_error", httpStatus: status, changed: false });
    const meta = (await kit.rec("pricing")).meta;
    expect(meta.lastHash).toBe(base);
    expect(meta.pending).toBeNull();
    // Recovery with the same content is "unchanged", never a change triggered by the error page.
    web.set(URL1, { body: price("1.00") });
    kit.clock.advance(24 * HOUR);
    expect((await kit.check("pricing")).detail.outcome).toBe("unchanged");
  });

  it("Retry-After: a date in the past is ignored, a huge value is capped at 24 h", async () => {
    const past = await pageKit({ status: 429, body: "slow down", headers: { "retry-after": "Wed, 01 Jan 2020 00:00:00 GMT" } });
    const e1 = (await past.kit.fetcher.fetch({ url: URL1 }).catch((e: unknown) => e)) as FetchFailure;
    expect(e1.retryAfterMs).toBeNull();
    const huge = await pageKit({ status: 503, body: "maintenance", headers: { "retry-after": String(30 * 86_400) } });
    const e2 = (await huge.kit.fetcher.fetch({ url: URL1 }).catch((e: unknown) => e)) as FetchFailure;
    expect(e2.retryAfterMs).toBe(86_400_000);
    // The scan honours it: next check a day later, not after the 0 h first-failure delay.
    const r = await huge.kit.check("pricing");
    expect((await huge.kit.rec("pricing")).meta.nextCheckAt!.getTime() - huge.kit.clock.now.getTime()).toBe(86_400_000);
    expect(r.detail.failure).toBe("http_error");
  });

  it("200 with an empty body and 204 No Content are 'empty_body' failures, never a baseline", async () => {
    for (const reply of [{ body: "" }, { status: 204 }] as FakeReply[]) {
      const { kit } = await pageKit(reply);
      const r = await kit.check("pricing");
      expect(r.detail).toMatchObject({ outcome: "failed", failure: "empty_body" });
      expect((await kit.rec("pricing")).meta.lastHash).toBeNull();
    }
  });
});

describe("P4 sources: redirects", () => {
  it("a redirect loop and a redirect without Location are failures", async () => {
    const loop = await pageKit({ status: 302, headers: { location: URL1 } });
    expect((await loop.kit.check("pricing")).detail.failure).toBe("redirect_loop");
    const noLoc = await pageKit({ status: 301 });
    expect((await noLoc.kit.check("pricing")).detail).toMatchObject({ failure: "http_error", httpStatus: 301 });
  });

  it("a redirect to a URL with credentials, to a non-http scheme or to an invalid URL is refused", async () => {
    for (const location of ["https://user:pw@pricing.example.com/p2", "ftp://pricing.example.com/p", "javascript:alert(1)", "http://[::1"]) {
      const { kit } = await pageKit({ status: 302, headers: { location } });
      const r = await kit.check("pricing");
      expect(r.detail.outcome, location).toBe("failed");
      expect(r.detail.failure, location).toBe("url_refused");
    }
  });

  // 4.R2: the former QUESTION tests below recorded redirects to unrelated hosts, https to http and
  // a missing robots check for the redirect target as accepted behaviour; they now assert the fix.
  it("a redirect to a host outside the source's own host and its listed alternates is a source failure; the target is never fetched", async () => {
    const other = "https://unrelated-host.example.net/pricing";
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    web.set(URL1, { status: 301, headers: { location: other } });
    web.set(other, { body: price("9.99") });
    kit.clock.advance(HOUR);
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "url_refused", changed: false });
    expect(r.error).toMatch(/redirected to unrelated-host\.example\.net/);
    expect(web.requests.some((q) => q.url === other)).toBe(false);
    expect((await kit.rec("pricing")).source.consecutiveFailures).toBe(1);
    expect((await kit.rec("pricing")).meta.pending).toBeNull();
  });

  it("a redirect to a listed alternate host (and www.) is followed", async () => {
    const alt = "https://docs.example.com/pricing";
    const { web, kit } = await pageKit();
    kit.detect.alternateHosts = (id) => (id === "pricing" ? ["docs.example.com"] : []);
    web.set(URL1, { status: 301, headers: { location: alt } });
    web.set(alt, { body: price("1.00") });
    expect((await kit.check("pricing")).finalUrl).toBe(alt);
    const www = await pageKit({ status: 301, headers: { location: "https://www.pricing.example.com/p" } });
    www.web.set("https://www.pricing.example.com/p", { body: price("1.00") });
    expect((await www.kit.check("pricing")).detail.outcome).toBe("baseline");
  });

  it("an https source that redirects to plain http is refused, even on the same host", async () => {
    const http = "http://pricing.example.com/p";
    const { web, kit } = await pageKit({ status: 301, headers: { location: http } });
    web.set(http, { body: price("1.00") });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "url_refused" });
    expect(r.error).toMatch(/https to http refused/);
    expect(web.requests.some((q) => q.url === http)).toBe(false);
  });

  it("robots.txt is checked again for the redirect target's host (an allowed alternate that disallows us is not fetched)", async () => {
    const target = "https://docs.other-site.example.org/pricing";
    const { web, kit } = await pageKit({ status: 302, headers: { location: target } });
    kit.detect.alternateHosts = () => ["docs.other-site.example.org"];
    web.set("https://docs.other-site.example.org/robots.txt", { body: "User-agent: *\nDisallow: /\n" });
    web.set(target, { body: price("1.00") });
    const r = await kit.check("pricing");
    expect(r.detail).toMatchObject({ outcome: "failed", failure: "robots_disallowed" });
    expect(web.requests.some((q) => q.url === "https://docs.other-site.example.org/robots.txt")).toBe(true);
    expect(web.requests.some((q) => q.url === target)).toBe(false);
  });
});

describe("P4 sources: robots.txt group matching", () => {
  it("our own group wins over '*'", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: ModelLedgerBot\nAllow: /\n");
    expect(robotsAllows(rules, "/pricing")).toBe(true);
  });

  it("P4-06 a group for another crawler whose name is a substring of ours ('bot') must not replace the '*' group", () => {
    // RFC 9309: the group is chosen by matching OUR product token; parseRobots uses
    // `token.includes(agent)`, so "User-agent: bot" (or "model", "ledger") is taken as ours.
    const rules = parseRobots("User-agent: bot\nDisallow:\n\nUser-agent: *\nDisallow: /\n");
    expect(robotsAllows(rules, "/pricing")).toBe(false);
  });
});

describe("P4 sources: huge bodies", () => {
  it("exactly at the size limit passes; one byte more fails; a lying Content-Length is caught while streaming", async () => {
    const body = price("1.00");
    const bytes = Buffer.byteLength(body);
    const at = await pageKit({ body }, { maxBytes: bytes });
    expect((await at.kit.check("pricing")).detail.outcome).toBe("baseline");
    const over = await pageKit({ body }, { maxBytes: bytes - 1 });
    expect((await over.kit.check("pricing")).detail).toMatchObject({ outcome: "failed", failure: "too_large" });
    const lying = await pageKit({ stream: { chunks: 50, chunkBytes: 1000 }, headers: { "content-length": "10" } }, { maxBytes: 20_000 });
    expect((await lying.kit.check("pricing")).detail).toMatchObject({ outcome: "failed", failure: "too_large" });
  });

  it("a too-large response after a baseline keeps the baseline; the next normal response is unchanged", async () => {
    const { web, kit } = await pageKit({ body: price("1.00") }, { maxBytes: 50_000 });
    await kit.check("pricing");
    web.set(URL1, { stream: { chunks: 100, chunkBytes: 1000 } });
    kit.clock.advance(HOUR);
    expect((await kit.check("pricing")).detail.failure).toBe("too_large");
    web.set(URL1, { body: price("1.00") });
    kit.clock.advance(24 * HOUR);
    expect((await kit.check("pricing")).detail.outcome).toBe("unchanged");
  });
});

describe("P4 sources: wrong content type", () => {
  it("a feed source served as text/html with a valid RSS body is still parsed as a feed", async () => {
    const web = fakeWeb({ [FEED]: { body: rss(rssItem({ guid: "a", link: "https://blog.example.com/a", title: "A", date: "Tue, 22 Dec 2026 08:00:00 GMT" })), headers: { "content-type": "text/html; charset=utf-8" } } });
    const kit = makeKit(web);
    await kit.register([def({ id: "blog", url: FEED, method: "feed", kind: "feed" })]);
    const r = await kit.check("blog");
    expect(r.detail.outcome).toBe("new_items");
    expect(r.change!.items.map((i) => i.id)).toEqual(["a"]);
  });

  it("a feed source that returns JSON is a parse_error failure", async () => {
    const { web, kit } = await feedKit(rss(rssItem({ guid: "a", link: "https://blog.example.com/a", title: "A", date: OLD })));
    await kit.check("blog");
    web.set(FEED, { body: JSON.stringify({ version: "https://jsonfeed.org/version/1", items: [{ id: "x", title: "y" }] }), headers: { "content-type": "application/feed+json" } });
    kit.clock.advance(HOUR);
    expect((await kit.check("blog")).detail).toMatchObject({ outcome: "failed", failure: "parse_error" });
  });

  it("P4-07 a page source that suddenly serves a binary body (image/png, application/pdf) is not reported as a content change", async () => {
    // detect.ts has no content-type gate for page sources: a non-text body goes through
    // extractPlain, its decoded bytes become 'lines', and the change reaches the scout model.
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    const binary = Buffer.alloc(6000);
    for (let i = 0; i < binary.length; i++) binary[i] = (i * 7919 + 13) % 256;
    web.set(URL1, { body: `%PDF-1.7\n${binary.toString("latin1")}\n%%EOF`, headers: { "content-type": "application/pdf" } });
    kit.clock.advance(HOUR);
    const r = await kit.check("pricing");
    expect(r.detail.changed).toBe(false);
    expect((await kit.rec("pricing")).meta.pending).toBeNull();
  });
});

describe("P4 sources: malformed RSS, Atom and HTML", () => {
  it("an RSS document whose items are never closed has no entries: a failure, not 'unchanged'", async () => {
    const { web, kit } = await feedKit(rss(rssItem({ guid: "a", link: "https://blog.example.com/a", title: "A", date: OLD })));
    await kit.check("blog");
    web.set(FEED, { body: `<?xml version="1.0"?><rss version="2.0"><channel><item><title>B</title><guid>b</guid>` });
    kit.clock.advance(HOUR);
    expect((await kit.check("blog")).detail).toMatchObject({ outcome: "failed", failure: "empty_body" });
  });

  it("entries without link and guid are skipped; an unparseable date is null and such an entry is not news on a first check", () => {
    const entries = parseFeed(rss(rssItem({ title: "no id" }), rssItem({ guid: "g1", title: "bad date", date: "sometime soon" })));
    expect(entries.map((e) => e.id)).toEqual(["g1"]);
    expect(entries[0]!.publishedAt).toBeNull();
  });

  it("an Atom entry with only an urn id and no link is kept, identified by its id", () => {
    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>x</title><entry><id>urn:uuid:1234</id><title>Only id</title><updated>2026-12-22T08:00:00Z</updated></entry></feed>`;
    expect(parseFeed(atom)).toEqual([expect.objectContaining({ id: "urn:uuid:1234", link: "", title: "Only id" })]);
  });

  it("a page that loses its closing </nav> is never a 'removed everything' change", async () => {
    const long = (n: string) => page(`<p>Model A costs $${n} per 1M input tokens.</p>${"<p>Detailed pricing notes for every tier and region.</p>".repeat(60)}`);
    const { web, kit } = await pageKit({ body: long("1.00") });
    await kit.check("pricing");
    web.set(URL1, { body: long("1.00").replace("</nav>", "") });
    kit.clock.advance(HOUR);
    const r = await kit.check("pricing");
    expect(r.detail.changed).toBe(false);
    expect(r.change).toBeNull();
  });

  it("an unclosed <script> swallowing the page is a failure as well", async () => {
    const { web, kit } = await pageKit();
    await kit.check("pricing");
    web.set(URL1, { body: `<!doctype html><html><head><title>Pricing</title><script>var a = 1;</head><body><main>${"<p>Model A costs $1.00 per 1M input tokens.</p>".repeat(20)}</main></body></html>` });
    kit.clock.advance(HOUR);
    expect((await kit.check("pricing")).detail).toMatchObject({ outcome: "failed", failure: "empty_body" });
  });
});

describe("P4 sources: a source failing for 3+ days reaches the daily report", () => {
  async function failingFrom(start: string, reply: FakeReply, until: string) {
    const web = fakeWeb({ [URL1]: { body: price("1.00") } });
    const kit = makeKit(web);
    kit.clock.now = new Date(new Date(start).getTime() - 4 * HOUR);
    await kit.register([def({ id: "pricing", url: URL1, company: "openai" })]);
    await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false }); // one success
    web.set(URL1, reply);
    kit.clock.now = new Date(start);
    while (kit.clock.now.getTime() < new Date(until).getTime()) {
      await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
      kit.clock.advance(4 * HOUR);
    }
    return kit;
  }
  const report = async (kit: Awaited<ReturnType<typeof failingFrom>>, day: string) =>
    (await generateDailyReport({ store: kit.store, extras: storeExtras(kit.store), config: config("/nonexistent"), clock: () => kit.clock.now }, day)).markdown;

  it("failing for just under 3 days is not reported; the next day it is", async () => {
    // Istanbul time zone (config default). Failing since 2026-12-19 12:00 UTC (15:00 local).
    const kit = await failingFrom("2026-12-19T12:00:00Z", { status: 500, body: "down" }, "2026-12-23T00:00:00Z");
    kit.clock.now = new Date("2026-12-23T08:00:00Z");
    const d21 = await report(kit, "2026-12-21");
    expect(d21).not.toContain("Kaynak bozuk: openai: pricing");
    const d22 = await report(kit, "2026-12-22");
    expect(d22).toContain("Kaynak bozuk: openai: pricing");
    expect(d22).toMatch(/son hata: http_error: HTTP 500/);
  });

  it("robots.txt unavailable for 3+ days counts as a failing source too", async () => {
    const web = fakeWeb({ [URL1]: { body: price("1.00") } });
    const kit = makeKit(web);
    kit.clock.now = new Date("2026-12-18T08:00:00Z");
    await kit.register([def({ id: "pricing", url: URL1, company: "openai" })]);
    web.set("https://pricing.example.com/robots.txt", { status: 503, body: "busy" });
    while (kit.clock.now.getTime() < new Date("2026-12-22T20:00:00Z").getTime()) {
      await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
      kit.clock.advance(4 * HOUR);
    }
    const md = await report(kit, "2026-12-22");
    expect(md).toContain("Kaynak bozuk: openai: pricing");
    expect(md).toContain("robots_unavailable");
    // The source itself was never requested while robots.txt was unavailable.
    expect(web.requests.filter((q) => q.url === URL1)).toHaveLength(0);
  });

  it("one successful check in the middle resets the streak: not reported", async () => {
    const kit = await failingFrom("2026-12-18T12:00:00Z", { status: 500, body: "down" }, "2026-12-20T12:00:00Z");
    kit.web.set(URL1, { body: price("1.00") });
    kit.clock.now = new Date("2026-12-20T13:00:00Z");
    await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false, force: true });
    kit.web.set(URL1, { status: 500, body: "down" });
    for (let t = new Date("2026-12-20T17:00:00Z"); t < new Date("2026-12-22T20:00:00Z"); t = new Date(t.getTime() + 4 * HOUR)) {
      kit.clock.now = t;
      await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
    }
    expect(await report(kit, "2026-12-22")).not.toContain("Kaynak bozuk: openai: pricing");
  });

  it("a disabled source that kept failing is not reported as broken", async () => {
    const kit = await failingFrom("2026-12-17T12:00:00Z", { status: 500, body: "down" }, "2026-12-22T12:00:00Z");
    const { source } = await kit.rec("pricing");
    await kit.store.setSourceEnabled(source.id, false);
    expect(await report(kit, "2026-12-22")).not.toContain("Kaynak bozuk: openai: pricing");
  });
});

describe("P4 sources: the same item re-appearing", () => {
  const D = "Tue, 22 Dec 2026 08:00:00 GMT";
  const base = "https://blog.example.com/news/gpt-9";

  it.each([
    ["utm_* and fbclid/gclid tracking parameters", `${base}?utm_source=rss&utm_medium=feed&fbclid=abc&gclid=x`],
    ["a fragment", `${base}#comments`],
    ["an upper-case host", "https://BLOG.Example.COM/news/gpt-9"],
    ["a doubled slash in the path", "https://blog.example.com/news//gpt-9"],
  ])("a known entry whose link gains %s is not news again", async (_what, link) => {
    const { web, kit } = await feedKit(rss(rssItem({ link: base, title: "GPT-9", date: D })));
    await kit.check("blog");
    web.set(FEED, { body: rss(rssItem({ link, title: "GPT-9", date: D })) });
    kit.clock.advance(HOUR);
    const r = await kit.check("blog");
    expect(r.detail.outcome).toBe("unchanged");
    expect(r.change).toBeNull();
  });

  it("a known entry whose title (and summary) changed is not news again", async () => {
    const { web, kit } = await feedKit(rss(rssItem({ guid: "p1", link: base, title: "GPT-9", date: D })));
    await kit.check("blog");
    web.set(FEED, { body: rss(rssItem({ guid: "p1", link: base, title: "GPT-9 is here: everything you need to know", date: D })) });
    kit.clock.advance(HOUR);
    expect((await kit.check("blog")).detail.outcome).toBe("unchanged");
  });

  it("the same item carried by two feeds is surfaced once (source_items dedupe by URL hash)", async () => {
    const FEED2 = "https://news.example.com/rss";
    const web = fakeWeb({ [FEED]: { body: rss(rssItem({ link: base, title: "GPT-9", date: D })) }, [FEED2]: { body: rss(rssItem({ link: `${base}?utm_campaign=x`, title: "GPT-9 (mirror)", date: D })) } });
    const kit = makeKit(web);
    await kit.register([def({ id: "blog", url: FEED, method: "feed", kind: "feed" }), def({ id: "mirror", url: FEED2, method: "feed", kind: "feed" })]);
    const a = await kit.check("blog");
    const b = await kit.check("mirror");
    expect(a.detail.outcome).toBe("new_items");
    expect(b.detail.outcome).toBe("baseline");
    expect(b.change).toBeNull();
  });

  it("P4-02 an entry with an unchanged GUID whose link gains a trailing slash is surfaced again as a new item", async () => {
    // feed.ts says entries are identified by GUID/id (link as fallback), but checkFeed keys
    // its memory and source_items by `link || id`, so a cosmetic link variant is new.
    const { web, kit } = await feedKit(rss(rssItem({ guid: "post-123", link: base, title: "GPT-9", date: D })));
    await kit.check("blog");
    web.set(FEED, { body: rss(rssItem({ guid: "post-123", link: `${base}/`, title: "GPT-9", date: D })) });
    kit.clock.advance(HOUR);
    const r = await kit.check("blog");
    expect(r.detail.outcome).toBe("unchanged");
  });
});

describe("P4 sources: clock skew and future-dated items", () => {
  it("a date more than a day in the future is not trusted: not recent news on a first check, and first-seen time later", async () => {
    const future = "Fri, 01 Jan 2100 00:00:00 GMT";
    const { web, kit } = await feedKit(rss(rssItem({ guid: "f", link: "https://blog.example.com/f", title: "Scheduled post", date: future }), rssItem({ guid: "o", link: "https://blog.example.com/o", title: "Old", date: OLD })));
    const first = await kit.check("blog");
    expect(first.detail.outcome).toBe("baseline");
    expect(first.change).toBeNull();
    // A later future-dated entry is news, stamped with the time it was first seen.
    web.set(FEED, { body: rss(rssItem({ guid: "g", link: "https://blog.example.com/g", title: "Bogus date", date: future }), rssItem({ guid: "f", link: "https://blog.example.com/f", title: "Scheduled post", date: future })) });
    kit.clock.advance(HOUR);
    const r = await kit.check("blog");
    expect(r.detail.outcome).toBe("new_items");
    expect(r.change!.items.map((i) => [i.id, i.publishedAt])).toEqual([["g", kit.clock.now.toISOString()]]);
    // A date one hour ahead (clock skew) is still trusted.
    const ahead = new Date(kit.clock.now.getTime() + 2 * HOUR);
    web.set(FEED, { body: rss(rssItem({ guid: "h", link: "https://blog.example.com/h", title: "Skewed", date: ahead.toUTCString() })) });
    kit.clock.advance(1000);
    expect((await kit.check("blog")).change!.items[0]!.publishedAt).toBe(ahead.toISOString());
  });

  it("a clock that steps backwards does not re-surface remembered entries or lose the baseline", async () => {
    const { web, kit } = await feedKit(rss(rssItem({ guid: "a", link: "https://blog.example.com/a", title: "A", date: "Tue, 22 Dec 2026 08:00:00 GMT" })));
    expect((await kit.check("blog")).detail.outcome).toBe("new_items");
    kit.clock.now = new Date("2026-12-20T10:00:00Z"); // two days back
    web.set(FEED, { body: rss(rssItem({ guid: "a", link: "https://blog.example.com/a", title: "A", date: "Tue, 22 Dec 2026 08:00:00 GMT" })) });
    expect((await kit.check("blog")).detail.outcome).toBe("unchanged");
  });

  it("a normal-priority source checked with a clock set back is not checked again until its next-check time", async () => {
    const web = fakeWeb({ [URL1]: { body: price("1.00") } });
    const kit = makeKit(web);
    await kit.register([def({ id: "pricing", url: URL1, priority: "normal" })]);
    expect((await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false })).checked).toBe(1);
    kit.clock.advance(-2 * HOUR);
    expect((await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false })).checked).toBe(0);
    kit.clock.advance(8 * HOUR + 1);
    expect((await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false })).checked).toBe(1);
  });
});
