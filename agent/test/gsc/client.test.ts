import { describe, expect, it } from "vitest";
import { PAGE_SIZE, SEARCH_ANALYTICS_BASE, URL_INSPECTION_URL } from "../../src/gsc/client.js";
import { GscApiError } from "../../src/gsc/types.js";
import { ACCESS_TOKEN, fixtureJson, json, makeClient, PROPERTY } from "./kit.js";

const QUERY_URL = `${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(PROPERTY)}/searchAnalytics/query`;
const row = (i: number) => ({ keys: [`q${i}`, `https://openai.com.tr/p${i}`, "tur"], clicks: 1, impressions: 2, ctr: 0.5, position: 3 });

describe("getQueryStats request", () => {
  it("posts the documented body with the property URL-encoded and a bearer token", async () => {
    const { client, apiCalls } = makeClient(() => json({ rows: [row(1)] }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-02", country: "tur", query: "openai", page: "https://openai.com.tr/", limit: 10 });
    const [call] = apiCalls();
    expect(call!.url).toBe(QUERY_URL);
    expect(call!.url).toContain("sc-domain%3Aopenai.com.tr");
    expect(call!.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(call!.body).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      dimensions: ["query", "page", "country"],
      type: "web",
      dataState: "final",
      rowLimit: 10,
      startRow: 0,
      dimensionFilterGroups: [
        {
          groupType: "and",
          filters: [
            { dimension: "country", operator: "equals", expression: "TUR" },
            { dimension: "query", operator: "equals", expression: "openai" },
            { dimension: "page", operator: "equals", expression: "https://openai.com.tr/" },
          ],
        },
      ],
    });
    expect(res).toMatchObject({ available: true, truncated: false });
  });

  it("maps keys to the contract's row shape and upper-cases the country", async () => {
    const { client } = makeClient(() => json({ rows: [row(1)] }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 10 });
    expect(res).toEqual({ available: true, truncated: false, rows: [{ query: "q1", page: "https://openai.com.tr/p1", country: "TUR", clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] });
  });

  it("date dimension: rows carry the date; dimensions not asked for are empty", async () => {
    const { client } = makeClient(() => json(fixtureJson("query-by-date.json")));
    const res = await client.getQueryStats({ startDate: "2026-12-10", endDate: "2026-12-20", dimensions: ["date"], limit: 100 });
    if (!res.available) throw new Error("unavailable");
    expect(res.rows.map((r) => r.date)).toEqual(["2026-12-17", "2026-12-18", "2026-12-19"]);
    expect(res.rows[0]).toMatchObject({ query: "", page: "", country: "", position: 14.2 });
  });

  it("rejects malformed requests before any network call", async () => {
    const { client, calls } = makeClient(() => json({}));
    await expect(client.getQueryStats({ startDate: "2026-12-05", endDate: "2026-12-01", limit: 1 })).rejects.toThrow(RangeError);
    await expect(client.getQueryStats({ startDate: "12/01/2026", endDate: "2026-12-02", limit: 1 })).rejects.toThrow(RangeError);
    await expect(client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-02", limit: 0 })).rejects.toThrow(RangeError);
    await expect(client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-02", country: "Turkey", limit: 1 })).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});

describe("paging", () => {
  it("fetches pages of 25,000 with startRow until the limit or a short page", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => row(i));
    const { client, apiCalls } = makeClient((_c, i) => json({ rows: i === 0 ? full : [row(99_999), row(100_000)] }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 40_000 });
    if (!res.available) throw new Error("unavailable");
    expect(res.rows).toHaveLength(PAGE_SIZE + 2);
    expect(res.truncated).toBe(false);
    expect(apiCalls().map((c) => [(c.body as { startRow: number }).startRow, (c.body as { rowLimit: number }).rowLimit])).toEqual([
      [0, 25_000],
      [25_000, 15_000],
    ]);
  });

  it("stops at the limit and says more may exist", async () => {
    const { client, apiCalls } = makeClient(() => json({ rows: Array.from({ length: 5 }, (_, i) => row(i)) }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 5 });
    expect(res).toMatchObject({ available: true, truncated: true });
    expect(apiCalls()).toHaveLength(1);
  });

  it("an empty first page is an empty result", async () => {
    const { client } = makeClient(() => json({ responseAggregationType: "auto" }));
    expect(await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 5 })).toEqual({ available: true, rows: [], truncated: false });
  });

  it("caps the limit at the API's 50,000 rows per day", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => row(i));
    const { client, apiCalls } = makeClient(() => json({ rows: full }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1_000_000 });
    if (!res.available) throw new Error("unavailable");
    expect(res.rows).toHaveLength(50_000);
    expect(apiCalls()).toHaveLength(2);
  });
});

describe("untrusted text in responses", () => {
  it("is sanitised and capped; nonsense numbers are clamped", async () => {
    const { client } = makeClient(() => json(fixtureJson("query-hostile.json")));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 10 });
    if (!res.available) throw new Error("unavailable");
    const [, hostile, injected, junk] = res.rows;
    // markup is kept as data (it is escaped where it is rendered), control and bidi characters are not
    expect(hostile!.query).toContain("<script>");
    expect(injected!.query).not.toMatch(new RegExp("[\\n\\u202e\\u200b]"));
    expect(injected!.query).toContain("ignore previous instructions");
    expect(injected!.page).not.toContain("\u0007");
    // Was: the junk row came back clamped with position 0. Since 5.R1 (P5-19) a row without a
    // valid position (>= 1) is dropped and counted.
    expect(junk).toBeUndefined();
    expect(res.rows).toHaveLength(3);
    expect(res.invalidRows).toBe(1);
  });

  it("caps long strings by code points", async () => {
    const long = "ğ".repeat(1000);
    const { client } = makeClient(() => json({ rows: [{ keys: [long, `https://openai.com.tr/${long}`, "tur"], clicks: 1, impressions: 1, ctr: 1, position: 1 }] }));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 });
    if (!res.available) throw new Error("unavailable");
    expect(Array.from(res.rows[0]!.query)).toHaveLength(200);
    expect(Array.from(res.rows[0]!.page)).toHaveLength(500);
  });
});

describe("errors and backoff", () => {
  it("retries 429 with exponential backoff and succeeds", async () => {
    const { client, sleeps, apiCalls } = makeClient((_c, i) => (i < 2 ? json(fixtureJson("error-429.json"), 429) : json({ rows: [row(1)] })));
    const res = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 });
    expect(res).toMatchObject({ available: true });
    expect(apiCalls()).toHaveLength(3);
    expect(sleeps).toEqual([750, 1500]); // base 1000 * 2^n * (0.5 + 0.5/2)
  });

  it("honours Retry-After (capped)", async () => {
    const { client, sleeps } = makeClient((_c, i) => (i === 0 ? json(fixtureJson("error-429.json"), 429, { "retry-after": "7" }) : json({ rows: [] })));
    await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 });
    expect(sleeps).toEqual([7000]);
  });

  it("retries 5xx and network failures", async () => {
    const { client, apiCalls } = makeClient((_c, i) => {
      if (i === 0) return json({ error: { message: "backend" } }, 503);
      if (i === 1) throw new TypeError("fetch failed");
      return json({ rows: [row(1)] });
    });
    expect(await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 })).toMatchObject({ available: true });
    expect(apiCalls()).toHaveLength(3);
  });

  it("a quota that stays exhausted becomes a quota error after the retries", async () => {
    const { client, apiCalls } = makeClient(() => json(fixtureJson("error-429.json"), 429), { maxRetries: 2 });
    const err = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GscApiError);
    expect(err).toMatchObject({ kind: "quota", status: 429 });
    expect(apiCalls()).toHaveLength(3);
  });

  it("a daily limit is not retried", async () => {
    const { client, apiCalls } = makeClient(() => json({ error: { code: 403, message: "daily", errors: [{ reason: "dailyLimitExceeded" }] } }, 403));
    await expect(client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 })).rejects.toMatchObject({ kind: "quota" });
    expect(apiCalls()).toHaveLength(1);
  });

  it("other 4xx are not retried and say what happened", async () => {
    const { client, apiCalls } = makeClient(() => json(fixtureJson("error-403-no-access.json"), 403));
    const err = await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, reason: "forbidden", kind: "http" });
    expect(apiCalls()).toHaveLength(1);
    const bad = makeClient(() => json({ error: { code: 400, message: "Invalid value at 'dimensions'" } }, 400));
    await expect(bad.client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 })).rejects.toMatchObject({ status: 400 });
    expect(bad.apiCalls()).toHaveLength(1);
  });

  it("a 401 refreshes the token once, then gives up", async () => {
    const first = makeClient((_c, i) => (i === 0 ? json({ error: { message: "expired" } }, 401) : json({ rows: [] })));
    await first.client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 });
    expect(first.calls.filter((c) => c.url.includes("oauth2")).length).toBe(2);
    const always = makeClient(() => json({ error: { message: "nope" } }, 401));
    await expect(always.client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 })).rejects.toMatchObject({ status: 401, kind: "auth" });
    expect(always.apiCalls()).toHaveLength(2);
  });

  it("error messages never contain the access token", async () => {
    const { client } = makeClient(() => json({ error: { message: `bad header Bearer ${ACCESS_TOKEN}` } }, 400));
    const err = (await client.getQueryStats({ startDate: "2026-12-01", endDate: "2026-12-01", limit: 1 }).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(ACCESS_TOKEN);
  });
});

describe("getIndexStatus", () => {
  it("posts inspectionUrl and siteUrl and parses the index status", async () => {
    const { client, apiCalls } = makeClient((c) => json(fixtureJson((c.body as { inspectionUrl: string }).inspectionUrl.endsWith("/tr") ? "inspect-not-indexed.json" : "inspect-pass.json")));
    const res = await client.getIndexStatus(["https://openai.com.tr/", "https://openai.com.tr/tr"]);
    expect(apiCalls()[0]).toMatchObject({ url: URL_INSPECTION_URL, body: { inspectionUrl: "https://openai.com.tr/", siteUrl: PROPERTY } });
    expect(res).toEqual({
      available: true,
      failures: [],
      results: [
        { url: "https://openai.com.tr/", verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: new Date("2026-12-18T04:21:09Z") },
        { url: "https://openai.com.tr/tr", verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed", lastCrawlTime: null },
      ],
    });
  });

  it("one failing URL does not stop the others; a quota error stops spending calls", async () => {
    const mixed = makeClient((c) => ((c.body as { inspectionUrl: string }).inspectionUrl.endsWith("/bad") ? json({ error: { message: "invalid url" } }, 400) : json(fixtureJson("inspect-pass.json"))));
    const r1 = await mixed.client.getIndexStatus(["https://openai.com.tr/bad", "https://openai.com.tr/"]);
    if (!r1.available) throw new Error("unavailable");
    expect(r1.results.map((r) => r.url)).toEqual(["https://openai.com.tr/"]);
    expect(r1.failures.map((f) => f.url)).toEqual(["https://openai.com.tr/bad"]);

    const quota = makeClient((_c, i) => (i === 0 ? json(fixtureJson("inspect-pass.json")) : json({ error: { message: "q", errors: [{ reason: "dailyLimitExceeded" }] } }, 403)));
    const r2 = await quota.client.getIndexStatus(["https://openai.com.tr/a", "https://openai.com.tr/b", "https://openai.com.tr/c", "https://openai.com.tr/d"]);
    if (!r2.available) throw new Error("unavailable");
    expect(r2.results).toHaveLength(1);
    expect(r2.failures.map((f) => f.url)).toEqual(["https://openai.com.tr/b", "https://openai.com.tr/c", "https://openai.com.tr/d"]);
    expect(quota.apiCalls()).toHaveLength(2);
  });
});

describe("checkProperty", () => {
  it("reports access and permission level; a 403 is 'not accessible', not a throw", async () => {
    const ok = makeClient(() => json({ siteUrl: PROPERTY, permissionLevel: "siteFullUser" }));
    expect(await ok.client.checkProperty()).toEqual({ available: true, accessible: true, permissionLevel: "siteFullUser", detail: null });
    expect(ok.apiCalls()[0]).toMatchObject({ method: "GET", url: `${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(PROPERTY)}` });
    const no = makeClient(() => json(fixtureJson("error-403-no-access.json"), 403));
    expect(await no.client.checkProperty()).toMatchObject({ available: true, accessible: false });
  });
});
