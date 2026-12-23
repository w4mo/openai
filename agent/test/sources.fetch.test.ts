/**
 * The scout's fetcher: URL policy on every hop, DNS-resolved private addresses, size and
 * time limits, conditional requests, the User-Agent, and robots.txt. No network.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_USER_AGENT, FetchFailure, isPrivateAddress, SafeFetcher } from "../src/sources/fetcher.js";
import { parseRobots, robotsAllows, RobotsCache } from "../src/sources/robots.js";
import { fakeWeb, publicDns } from "./sources-kit.js";

const fetcherFor = (web: ReturnType<typeof fakeWeb>, o: Partial<ConstructorParameters<typeof SafeFetcher>[0]> = {}) => new SafeFetcher({ fetchImpl: web.fetch, resolve: publicDns, ...o });
const failure = async (p: Promise<unknown>): Promise<FetchFailure> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof FetchFailure) return e;
    throw e;
  }
  throw new Error("expected a FetchFailure");
};

describe("URL policy", () => {
  it("refuses a source that redirects to a private address, before requesting it", async () => {
    const web = fakeWeb({ "https://good.example.com/p": { status: 302, headers: { location: "http://10.0.0.5/admin" } } });
    const f = await failure(fetcherFor(web).fetch({ url: "https://good.example.com/p" }));
    expect(f.kind).toBe("url_refused");
    expect(web.requests.map((r) => r.url)).toEqual(["https://good.example.com/p"]);
  });

  it.each(["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://localhost/", "http://intranet.local/", "file:///etc/passwd", "https://user:pw@example.com/", "https://example.com:8443/"])("refuses %s", async (url) => {
    const web = fakeWeb();
    expect((await failure(fetcherFor(web).fetch({ url }))).kind).toBe("url_refused");
    expect(web.requests).toHaveLength(0);
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    const web = fakeWeb({ "https://rebind.example.com/": { body: "x" } });
    const f = await failure(fetcherFor(web, { resolve: async () => ["93.184.216.34", "192.168.1.10"] }).fetch({ url: "https://rebind.example.com/" }));
    expect(f).toMatchObject({ kind: "url_refused" });
    expect(f.message).toContain("192.168.1.10");
    expect(web.requests).toHaveLength(0);
  });

  it("checks the redirect target's DNS too and caps the number of hops", async () => {
    const web = fakeWeb({ "https://a.example.com/": { status: 301, headers: { location: "https://b.example.com/" } }, "https://b.example.com/": { body: "ok" } });
    const resolve = async (h: string) => (h === "b.example.com" ? ["10.1.2.3"] : ["93.184.216.34"]);
    expect((await failure(fetcherFor(web, { resolve }).fetch({ url: "https://a.example.com/" }))).kind).toBe("url_refused");
    web.set("https://loop.example.com/", { status: 302, headers: { location: "https://loop.example.com/" } });
    expect((await failure(fetcherFor(web, { maxRedirects: 3 }).fetch({ url: "https://loop.example.com/" }))).kind).toBe("redirect_loop");
  });

  it("follows a public redirect and reports the final URL", async () => {
    const web = fakeWeb({ "https://old.example.com/p": { status: 301, headers: { location: "/new" } }, "https://old.example.com/new": { body: "hello" } });
    const r = await fetcherFor(web).fetch({ url: "https://old.example.com/p" });
    expect(r).toMatchObject({ status: 200, finalUrl: "https://old.example.com/new", body: "hello", redirects: ["https://old.example.com/new"] });
  });

  it("classifies private and special addresses", () => {
    for (const a of ["10.0.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.0.1", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "224.0.0.1"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });
});

describe("limits and politeness", () => {
  it("sends the identifying User-Agent", async () => {
    const web = fakeWeb({ "https://x.example.com/": { body: "ok" } });
    await fetcherFor(web).fetch({ url: "https://x.example.com/" });
    expect(web.requests[0]!.headers["user-agent"]).toBe(DEFAULT_USER_AGENT);
    expect(DEFAULT_USER_AGENT).toContain("https://openai.com.tr");
  });

  it("stops reading at the size limit, whether declared or streamed", async () => {
    const web = fakeWeb({
      "https://big.example.com/declared": { body: "x", headers: { "content-length": "999999" } },
      "https://big.example.com/stream": { stream: { chunks: 50, chunkBytes: 1000 } },
      "https://big.example.com/ok": { stream: { chunks: 5, chunkBytes: 1000 } },
    });
    const f = fetcherFor(web, { maxBytes: 10_000 });
    expect((await failure(f.fetch({ url: "https://big.example.com/declared" }))).kind).toBe("too_large");
    expect((await failure(f.fetch({ url: "https://big.example.com/stream" }))).kind).toBe("too_large");
    expect((await f.fetch({ url: "https://big.example.com/ok" })).bytes).toBe(5000);
  });

  it("times out a hanging request", async () => {
    const web = fakeWeb({ "https://slow.example.com/": { hang: true } });
    expect((await failure(fetcherFor(web, { timeoutMs: 50 }).fetch({ url: "https://slow.example.com/" }))).kind).toBe("timeout");
  });

  it("maps network errors and HTTP errors, keeps the start of a 403 body and honours Retry-After", async () => {
    const web = fakeWeb({
      "https://down.example.com/": { fail: new Error("fetch failed") },
      "https://gate.example.com/": { status: 403, body: "<title>Attention Required! | Cloudflare</title>" },
      "https://busy.example.com/": { status: 429, body: "slow down", headers: { "retry-after": "120" } },
      "https://gone.example.com/": { status: 404, body: "not found" },
    });
    const f = fetcherFor(web);
    expect((await failure(f.fetch({ url: "https://down.example.com/" }))).kind).toBe("network");
    const gate = await failure(f.fetch({ url: "https://gate.example.com/" }));
    expect(gate).toMatchObject({ kind: "http_error", httpStatus: 403 });
    expect(gate.bodySnippet).toContain("Cloudflare");
    expect((await failure(f.fetch({ url: "https://busy.example.com/" }))).retryAfterMs).toBe(120_000);
    expect(await failure(f.fetch({ url: "https://gone.example.com/" }))).toMatchObject({ kind: "http_error", httpStatus: 404, bodySnippet: null });
  });
});

describe("conditional requests", () => {
  it("sends If-None-Match and If-Modified-Since and reports 304 without a body", async () => {
    const web = fakeWeb({ "https://c.example.com/": (req) => (req.headers["if-none-match"] === '"v1"' ? { status: 304 } : { body: "fresh", headers: { etag: '"v1"', "last-modified": "Tue, 22 Dec 2026 01:00:00 GMT" } }) });
    const f = fetcherFor(web);
    const first = await f.fetch({ url: "https://c.example.com/" });
    expect(first).toMatchObject({ status: 200, etag: '"v1"', lastModified: "Tue, 22 Dec 2026 01:00:00 GMT" });
    const second = await f.fetch({ url: "https://c.example.com/", etag: first.etag, lastModified: first.lastModified });
    expect(web.requests[1]!.headers).toMatchObject({ "if-none-match": '"v1"', "if-modified-since": "Tue, 22 Dec 2026 01:00:00 GMT" });
    expect(second).toMatchObject({ status: 304, body: null });
  });
});

describe("robots.txt", () => {
  const ROBOTS = `User-agent: *\nDisallow: /private/\nAllow: /private/public.html\nDisallow: /*.json$\nCrawl-delay: 5\n\nUser-agent: ModelLedgerBot\nDisallow: /blocked\nAllow: /\n`;

  it("prefers the group naming our token, longest rule wins, wildcards and anchors work", () => {
    const ours = parseRobots(ROBOTS);
    expect(robotsAllows(ours, "/blocked/page")).toBe(false);
    expect(robotsAllows(ours, "/private/x")).toBe(true); // our group has no rule for it
    const star = parseRobots(ROBOTS, "otherbot");
    expect(robotsAllows(star, "/private/x")).toBe(false);
    expect(robotsAllows(star, "/private/public.html")).toBe(true);
    expect(robotsAllows(star, "/data/prices.json")).toBe(false);
    expect(robotsAllows(star, "/data/prices.json5")).toBe(true);
    expect(star.crawlDelaySec).toBe(5);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow:\n"), "/anything")).toBe(true);
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /\n"), "/anything")).toBe(false);
  });

  it("blocks a disallowed URL, caches robots.txt per origin, treats 404 as allow and 5xx as unavailable", async () => {
    const web = fakeWeb({
      "https://r.example.com/robots.txt": { body: ROBOTS },
      "https://none.example.com/robots.txt": { status: 404, body: "nope" },
      "https://broken.example.com/robots.txt": { status: 503, body: "down" },
    });
    const cache = new RobotsCache(fetcherFor(web));
    expect((await failure(cache.check("https://r.example.com/blocked/x"))).kind).toBe("robots_disallowed");
    await cache.check("https://r.example.com/pricing");
    expect(web.requests.filter((r) => r.url.endsWith("r.example.com/robots.txt"))).toHaveLength(1);
    await cache.check("https://none.example.com/anything");
    expect((await failure(cache.check("https://broken.example.com/p"))).kind).toBe("robots_unavailable");
  });
});
