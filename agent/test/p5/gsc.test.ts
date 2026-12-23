/**
 * 5.T1 area 5: the Search Console client, the daily job and their configuration on broken,
 * hostile or edge-case API behaviour. Scripted fetches only (test/gsc/kit.ts); no real network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadServiceAccount, ServiceAccountTokens } from "../../src/gsc/auth.js";
import { GscClient } from "../../src/gsc/client.js";
import { gscIssues } from "../../src/gsc/config.js";
import { gscDayOf } from "../../src/gsc/dates.js";
import { FakeSearchProvider } from "../../src/gsc/fake.js";
import { runSearchSync } from "../../src/gsc/job.js";
import { fetchSitemapUrls } from "../../src/gsc/sitemap.js";
import { GscApiError } from "../../src/gsc/types.js";
import { buildSearchReport } from "../../src/reports/search.js";
import { MemoryStore } from "../../src/store/memory.js";
import type { SearchDayRecord } from "../../src/store/types.js";
import { redact } from "../../src/util/redact.js";
import { ACCESS_TOKEN, CLIENT_EMAIL, json, KEY_JSON, makeClient, PRIVATE_PEM, PROPERTY, scriptedFetch } from "../gsc/kit.js";

const tmp: string[] = [];
afterEach(() => tmp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ keys: [`q${from + i}`], clicks: 1, impressions: 10, ctr: 0.1, position: 5 }));
const req = { startDate: "2026-12-01", endDate: "2026-12-01", dimensions: ["query" as const], limit: 50_000 };

describe("client: tokens, retries and malformed answers", () => {
  it("a token that expires between two pages is refreshed before the second page", async () => {
    let now = Date.parse("2026-12-22T00:00:00Z");
    const net = scriptedFetch((_c, i) => {
      now += 3_600_000; // each page takes an hour
      return json({ rows: i === 0 ? rows(25_000) : rows(10, 25_000) });
    });
    let issued = 0;
    const tokenFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://oauth2.googleapis.com/token") return json({ access_token: `ya29.token-number-${++issued}-xxxxxxxx`, expires_in: 3600 });
      return net.fetchImpl(input, init);
    }) as typeof fetch;
    const key = { clientEmail: CLIENT_EMAIL, privateKey: PRIVATE_PEM, keyId: "kid-123456789" };
    const client = new GscClient({ property: PROPERTY, tokens: new ServiceAccountTokens(key, { fetchImpl: tokenFetch, now: () => now }), fetchImpl: tokenFetch, sleep: async () => {} });
    const out = await client.getQueryStats(req);
    expect(out.available && out.rows.length).toBe(25_010);
    expect(net.apiCalls().map((c) => c.headers.authorization)).toEqual(["Bearer ya29.token-number-1-xxxxxxxx", "Bearer ya29.token-number-2-xxxxxxxx"]);
  });

  it("a 401 after the refresh is an auth error (one refresh, no loop)", async () => {
    const c = makeClient(() => json({ error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" } }, 401));
    await expect(c.client.getQueryStats(req)).rejects.toMatchObject({ kind: "auth", status: 401 });
    expect(c.apiCalls()).toHaveLength(2);
  });

  it("429 with Retry-After waits that long; without it, exponential backoff with jitter", async () => {
    const a = makeClient((_c, i) => (i === 0 ? json({ error: { message: "slow down" } }, 429, { "retry-after": "7" }) : json({ rows: rows(1) })));
    await a.client.getQueryStats(req);
    expect(a.sleeps).toEqual([7000]);
    const b = makeClient((_c, i) => (i < 2 ? json({ error: { message: "slow down" } }, 429) : json({ rows: rows(1) })));
    await b.client.getQueryStats(req);
    expect(b.sleeps).toEqual([750, 1500]);
  });

  it("a Retry-After longer than the cap is capped; an HTTP-date Retry-After falls back to backoff", async () => {
    const a = makeClient((_c, i) => (i === 0 ? json({}, 429, { "retry-after": "86400" }) : json({ rows: [] })));
    await a.client.getQueryStats(req);
    expect(a.sleeps).toEqual([60_000]);
    const b = makeClient((_c, i) => (i === 0 ? json({}, 503, { "retry-after": "Wed, 23 Dec 2026 07:28:00 GMT" }) : json({ rows: [] })));
    await b.client.getQueryStats(req);
    expect(b.sleeps).toEqual([750]);
  });

  it("a 5xx storm ends after maxRetries+1 attempts with an http error; a quota 429 storm with a quota error", async () => {
    const a = makeClient(() => new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    await expect(a.client.getQueryStats(req)).rejects.toMatchObject({ kind: "http", status: 502 });
    expect(a.apiCalls()).toHaveLength(5);
    const b = makeClient(() => json({ error: { message: "quota" } }, 429));
    await expect(b.client.getQueryStats(req)).rejects.toMatchObject({ kind: "quota" });
  });

  it("malformed JSON on a 200 is an error, not an empty result", async () => {
    const c = makeClient(() => new Response("{rows: [", { status: 200 }));
    await expect(c.client.getQueryStats(req)).rejects.toBeInstanceOf(GscApiError);
  });

  it("rows with missing keys, extra dimensions, NaN-ish numbers and impressions 0 with clicks > 0 are bounded, never thrown on (a row without a valid position is dropped and counted)", async () => {
    const c = makeClient(() =>
      json({
        rows: [
          { clicks: 3, impressions: 0, ctr: 5, position: 3 },
          { keys: ["q", "extra", "more"], clicks: "7", impressions: -4, ctr: null, position: 2 },
          { keys: [42], clicks: 1e300, impressions: 1, ctr: 0.5, position: 1 },
          null,
        ],
      }),
    );
    const out = await c.client.getQueryStats({ ...req, dimensions: ["query"] });
    if (!out.available) throw new Error("unavailable");
    expect(out.rows[0]).toMatchObject({ query: "", clicks: 3, impressions: 0, ctr: 1 });
    expect(out.rows[1]).toMatchObject({ query: "q", clicks: 0, impressions: 0, ctr: 0 });
    expect(out.rows[2]!.query).toBe("");
    // Was toHaveLength(4): the null row has no position; it is dropped and counted (P5-19).
    expect(out.rows).toHaveLength(3);
    expect(out.invalidRows).toBe(1);
  });

  // P5-19 (fixed): toRow() mapped a negative, missing or non-numeric position to 0. Search
  // Console positions start at 1; such a row is now dropped and counted as invalid, and the
  // report skips stored positions below 1.
  it("P5-19: a row with a negative or non-numeric position does not come back as position 0", async () => {
    const c = makeClient(() => json({ rows: [{ keys: ["openai"], clicks: 1, impressions: 100, ctr: 0.01, position: -3 }, { keys: ["openai x"], clicks: 1, impressions: 100, ctr: 0.01, position: "12" }] }));
    const out = await c.client.getQueryStats(req);
    if (!out.available) throw new Error("unavailable");
    for (const r of out.rows) expect(r.position === 0, JSON.stringify(r)).toBe(false);
    expect(out.rows).toEqual([]);
    expect(out.invalidRows).toBe(2);
  });
  it("P5-19 near miss: positions 1, 1.0001 and 87.5 are kept as sent; 0, NaN, null and 0.99 are dropped", async () => {
    const pos = [1, 1.0001, 87.5, 0, Number.NaN, null, 0.99];
    const c = makeClient(() => json({ rows: pos.map((position, i) => ({ keys: [`q${i}`], clicks: 0, impressions: 10, ctr: 0, position })) }));
    const out = await c.client.getQueryStats(req);
    if (!out.available) throw new Error("unavailable");
    expect(out.rows.map((r) => r.position)).toEqual([1, 1.0001, 87.5]);
    expect(out.invalidRows).toBe(4);
  });
  it("P5-19: the daily job records dropped rows in the run's errors (the run is partial, never silently clean)", async () => {
    const store = new MemoryStore();
    const provider = makeClient((call) => ((call.body as { dimensions?: string[] }).dimensions?.[0] === "date" ? json({ rows: [{ keys: ["2026-12-18"], clicks: 1, impressions: 5, ctr: 0.2, position: 3 }] }) : json({ rows: [{ keys: ["openai", "TUR"], clicks: 1, impressions: 5, ctr: 0.2, position: 0 }] }))).client;
    const r = await runSearchSync({ store, provider, config: { targetQuery: "openai", countries: ["TUR"], sitemapUrl: "https://openai.com.tr/sitemap.xml", property: PROPERTY, refetchDays: 1, backfillDays: 1, topRows: 5, inspectionsPerRun: 0 }, fetchImpl: (async () => new Response("", { status: 404 })) as unknown as typeof fetch, now: () => new Date("2026-12-22T18:00:00Z") });
    expect(r.errors.join("\n")).toMatch(/geçersiz satır/);
  });
  it("P5-19: a stored position of 0 does not make the monthly target position better than 1 or reach the top-10 milestone", () => {
    const day = (d: string, position: number, impressions: number): SearchDayRecord => ({ day: d, target: [{ country: "TUR", query: "openai", clicks: 0, impressions, ctr: 0, position }], top: [], targetFetchedAt: new Date(), queriesFetchedAt: new Date(), pagesFetchedAt: new Date() });
    const r = buildSearchReport({ month: "2026-12", targetQuery: "openai", countries: ["TUR"], days: [day("2026-12-01", 40, 100), day("2026-12-02", 0, 400)], runs: [], indexStatuses: [] });
    if (!r.available) throw new Error("unavailable");
    expect(r.value.markets[0]!.milestones.top10).toBe("not_reached");
  });
});

describe("Pacific days, DST and the daily job", () => {
  it.each([
    ["2026-03-08T07:59:59Z", "2026-03-07"],
    ["2026-03-08T08:00:00Z", "2026-03-08"],
    ["2026-03-09T06:59:59Z", "2026-03-08"],
    ["2026-03-09T07:00:00Z", "2026-03-09"],
    ["2026-11-01T06:59:59Z", "2026-10-31"],
    ["2026-11-02T07:59:59Z", "2026-11-01"],
    ["2026-11-02T08:00:00Z", "2026-11-02"],
    ["2026-12-31T23:30:00Z", "2026-12-31"],
    ["2027-01-01T08:00:00Z", "2027-01-01"],
  ])("%s is Search Console day %s", (t, d) => {
    expect(gscDayOf(new Date(t))).toBe(d);
  });

  const cfg = { targetQuery: "openai", countries: ["TUR", "USA"], sitemapUrl: "https://openai.com.tr/sitemap.xml", property: PROPERTY, refetchDays: 3, backfillDays: 5, topRows: 10, inspectionsPerRun: 2 };
  const sitemapFetch = (urls: string[]) => (async () => new Response(`<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`, { status: 200 })) as unknown as typeof fetch;

  it("a re-fetch overwrites a revised day; running twice with the same data changes nothing", async () => {
    const store = new MemoryStore();
    const row = (impr: number) => ({ date: "2026-12-18", query: "openai", page: "https://openai.com.tr/", country: "TUR", clicks: 1, impressions: impr, position: 30 });
    const now = () => new Date("2026-12-22T18:00:00Z");
    await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [row(10)], finalThrough: "2026-12-19" }), config: { ...cfg, inspectionsPerRun: 0 }, fetchImpl: sitemapFetch([]), now });
    await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [row(15)], finalThrough: "2026-12-19" }), config: { ...cfg, inspectionsPerRun: 0 }, fetchImpl: sitemapFetch([]), now });
    const once = JSON.stringify(await store.searchDays("2026-12-18", "2026-12-18"));
    await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [row(15)], finalThrough: "2026-12-19" }), config: { ...cfg, inspectionsPerRun: 0 }, fetchImpl: sitemapFetch([]), now });
    const day = (await store.searchDays("2026-12-18", "2026-12-18"))[0]!;
    expect(day.target).toEqual([expect.objectContaining({ country: "TUR", impressions: 15 })]);
    expect(JSON.stringify(await store.searchDays("2026-12-18", "2026-12-18")).replace(/"\w+FetchedAt":"[^"]+"/g, "")).toBe(once.replace(/"\w+FetchedAt":"[^"]+"/g, ""));
  });

  it("URL Inspection rotates through a sitemap that grows and shrinks: never-inspected first, removed URLs not inspected", async () => {
    const store = new MemoryStore();
    const u = (x: string) => `https://openai.com.tr/${x}/`;
    const index = Object.fromEntries(["a", "b", "c", "d"].map((x) => [u(x), { verdict: "PASS", coverageState: "Submitted and indexed" }]));
    const p = new FakeSearchProvider({ rows: [], index });
    await runSearchSync({ store, provider: p, config: cfg, fetchImpl: sitemapFetch([u("a"), u("b"), u("c")]), now: () => new Date("2026-12-20T18:00:00Z") });
    await runSearchSync({ store, provider: p, config: cfg, fetchImpl: sitemapFetch([u("b"), u("c"), u("d")]), now: () => new Date("2026-12-21T18:00:00Z") });
    expect(p.indexCalls).toEqual([[u("a"), u("b")], [u("c"), u("d")]]);
  });

  // P5-20 (fixed): latestIndexStatuses() keeps every URL ever inspected; the report counted URLs
  // that left the sitemap. Each run now records the sitemap's URL list and only URLs in the latest
  // list count. The run literal below gained `sitemapUrls` (the data the fix needs).
  it("P5-20: the monthly index count only counts URLs still in the sitemap", () => {
    const st = (x: string) => ({ url: `https://openai.com.tr/${x}/`, checkedDay: "2026-12-20", verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: null, checkedAt: new Date() });
    const r = buildSearchReport({
      month: "2026-12",
      targetQuery: "openai",
      countries: ["TUR"],
      days: [{ day: "2026-12-01", target: [], top: [], targetFetchedAt: new Date(), queriesFetchedAt: new Date(), pagesFetchedAt: new Date() }],
      runs: [{ runDay: "2026-12-21", status: "ok", reason: null, dataThrough: "2026-12-18", sitemapSize: 3, sitemapUrls: ["a", "b", "c"].map((x) => `https://openai.com.tr/${x}/`), inspected: 2, errors: [], finishedAt: new Date() }],
      indexStatuses: ["a", "b", "c", "d", "e"].map(st),
    });
    if (!r.available) throw new Error("unavailable");
    expect(r.value.index.indexed).toBeLessThanOrEqual(r.value.index.sitemapSize!);
    expect(r.value.index).toMatchObject({ indexed: 3, inspected: 3, sitemapSize: 3, sitemapListKnown: true });
  });
  it("P5-20 near miss: without a recorded sitemap URL list the index count is unknown, not a count of every URL ever inspected", () => {
    const st = (x: string) => ({ url: `https://openai.com.tr/${x}/`, checkedDay: "2026-12-20", verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: null, checkedAt: new Date() });
    const raw = { month: "2026-12", targetQuery: "openai", countries: ["TUR"], days: [{ day: "2026-12-01", target: [], top: [], targetFetchedAt: new Date(), queriesFetchedAt: new Date(), pagesFetchedAt: new Date() }], runs: [{ runDay: "2026-12-21", status: "ok" as const, reason: null, dataThrough: "2026-12-18", sitemapSize: 3, inspected: 2, errors: [], finishedAt: new Date() }], indexStatuses: ["a", "b", "c", "d", "e"].map(st) };
    const r = buildSearchReport(raw);
    if (!r.available) throw new Error("unavailable");
    expect(r.value.index).toMatchObject({ indexed: 0, sitemapListKnown: false, milestone: "unknown" });
  });
  it("P5-20: the daily job stores the sitemap URL list with the run", async () => {
    const store = new MemoryStore();
    const urls = ["https://openai.com.tr/a/", "https://openai.com.tr/b/"];
    await runSearchSync({ store, provider: new FakeSearchProvider({ rows: [] }), config: { ...cfg, inspectionsPerRun: 0 }, fetchImpl: sitemapFetch(urls), now: () => new Date("2026-12-22T18:00:00Z") });
    expect((await store.searchRuns("2026-12-22", "2026-12-22"))[0]!.sitemapUrls).toEqual(urls);
  });

  it("sitemap URLs outside the property, over http, with control characters or on look-alike hosts are not inspected", async () => {
    const urls = ["https://openai.com.tr/a/", "http://openai.com.tr/b/", "https://openai.com.tr.evil.example/c/", "https://evil.example/openai.com.tr/", "https://sub.openai.com.tr/d/", "https://openai.com.tr/e/‮"];
    const xml = `<?xml version="1.0"?><urlset>${urls.map((x) => `<url><loc>${x}</loc></url>`).join("")}</urlset>`;
    const got = await fetchSitemapUrls("https://openai.com.tr/sitemap.xml", PROPERTY, (async () => new Response(xml)) as unknown as typeof fetch);
    expect(got).toEqual(["https://openai.com.tr/a/", "https://sub.openai.com.tr/d/"]);
  });

  it("a quota error mid-inspection stops the remaining inspections of the run", async () => {
    let n = 0;
    const c = makeClient((call) => {
      if (call.url.includes("urlInspection")) {
        n++;
        return n === 1 ? json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Indexed" } } }) : json({ error: { message: "Quota exceeded", errors: [{ reason: "dailyLimitExceeded" }] } }, 403);
      }
      return json({});
    });
    const r = await c.client.getIndexStatus(["https://openai.com.tr/a/", "https://openai.com.tr/b/", "https://openai.com.tr/c/", "https://openai.com.tr/d/"]);
    if (!r.available) throw new Error("unavailable");
    expect(r.results).toHaveLength(1);
    expect(r.failures.map((f) => f.reason.slice(0, 7))).toEqual(["Search ", "atlandı", "atlandı"]);
    expect(n).toBe(2);
  });
});

describe("key material", () => {
  const FAKE_MARKER = "PLANTEDFAKEKEYMATERIAL0123456789";
  it("a token endpoint that echoes the key, its id or the assertion back never puts them in an error, a stored run or a log line", async () => {
    const key = loadServiceAccount({ b64: Buffer.from(KEY_JSON).toString("base64") });
    if (!key.ok) throw new Error(key.reason);
    const echo = (async (_u: unknown, init?: RequestInit) =>
      json({ error: "invalid_grant", error_description: `bad key ${PRIVATE_PEM} id kid-123456789 assertion ${String(init?.body)}` }, 400)) as typeof fetch;
    const tokens = new ServiceAccountTokens(key.key, { fetchImpl: echo });
    const err = await tokens.getToken().then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).not.toBeNull();
    expect(err!.message).not.toContain("BEGIN PRIVATE KEY");
    expect(err!.message).not.toContain(PRIVATE_PEM.split("\n")[1]!);
    expect(err!.message).not.toContain("kid-123456789");
  });

  it("an API error that echoes the bearer token or a planted key string is redacted in the job's stored errors", async () => {
    const store = new MemoryStore();
    const c = makeClient(() => json({ error: { message: `Token ${ACCESS_TOKEN} rejected; Bearer ${ACCESS_TOKEN}`, status: "PERMISSION_DENIED" } }, 403));
    const r = await runSearchSync({ store, provider: c.client, config: { targetQuery: "openai", countries: ["TUR"], sitemapUrl: "https://openai.com.tr/sitemap.xml", property: PROPERTY, refetchDays: 1, backfillDays: 1, topRows: 5, inspectionsPerRun: 0 }, fetchImpl: (async () => new Response("", { status: 404 })) as unknown as typeof fetch, now: () => new Date("2026-12-22T18:00:00Z") });
    const stored = JSON.stringify(await store.searchRuns("2026-12-01", "2026-12-31"));
    for (const text of [JSON.stringify(r), stored]) expect(text).not.toContain(ACCESS_TOKEN);
    expect(redact(`x ${FAKE_MARKER} y`)).toContain(FAKE_MARKER); // a string never registered is not magically masked
  });

  it("a key file inside the repository is refused by the configuration rules", () => {
    expect(gscIssues({ GSC_SERVICE_ACCOUNT_KEY_FILE: "/repo/secrets/key.json", GSC_PROPERTY: PROPERTY, GSC_SITEMAP_URL: "https://openai.com.tr/sitemap.xml" } as never, "/repo")).toEqual([expect.stringContaining("outside AGENT_REPO_DIR")]);
  });

  // P5-21 (fixed): gscIssues compared path.resolve() strings; it now also compares real paths.
  it("P5-21: a key file reached through a symlink into the repository is refused", () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "p5-gsc-")));
    tmp.push(root);
    fs.mkdirSync(path.join(root, "repo/web"), { recursive: true });
    fs.writeFileSync(path.join(root, "repo/web/key.json"), KEY_JSON);
    fs.symlinkSync(path.join(root, "repo/web"), path.join(root, "keys"));
    const issues = gscIssues({ GSC_SERVICE_ACCOUNT_KEY_FILE: path.join(root, "keys/key.json"), GSC_PROPERTY: PROPERTY, GSC_SITEMAP_URL: "https://openai.com.tr/sitemap.xml" } as never, path.join(root, "repo"));
    expect(issues.join("\n")).toMatch(/outside AGENT_REPO_DIR/);
  });
  it("P5-21 near misses: a clone reached through a symlink is refused too; a key beside the clone (sibling name prefix) is allowed", () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "p5-gsc-")));
    tmp.push(root);
    fs.mkdirSync(path.join(root, "repo"), { recursive: true });
    fs.mkdirSync(path.join(root, "repo-keys"), { recursive: true });
    fs.writeFileSync(path.join(root, "repo/key.json"), KEY_JSON);
    fs.writeFileSync(path.join(root, "repo-keys/key.json"), KEY_JSON);
    fs.symlinkSync(path.join(root, "repo"), path.join(root, "clone-link"));
    const issues = (key: string, repo: string) => gscIssues({ GSC_SERVICE_ACCOUNT_KEY_FILE: key, GSC_PROPERTY: PROPERTY, GSC_SITEMAP_URL: "https://openai.com.tr/sitemap.xml" } as never, repo).join("\n");
    expect(issues(path.join(root, "repo/key.json"), path.join(root, "clone-link"))).toMatch(/outside AGENT_REPO_DIR/);
    expect(issues(path.join(root, "repo-keys/key.json"), path.join(root, "repo"))).not.toMatch(/outside AGENT_REPO_DIR/);
    expect(issues(path.join(root, "repo-keys/not-yet-there.json"), path.join(root, "clone-link"))).not.toMatch(/outside AGENT_REPO_DIR/);
  });
});
