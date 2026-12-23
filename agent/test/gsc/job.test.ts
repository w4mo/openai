import { describe, expect, it } from "vitest";
import { FakeSearchProvider, UnavailableSearchProvider, type FakeDayRow } from "../../src/gsc/fake.js";
import { runSearchSync, searchJob, type SearchSyncDeps } from "../../src/gsc/job.js";
import { dayRange } from "../../src/gsc/dates.js";
import { GscApiError } from "../../src/gsc/types.js";
import { TransientError } from "../../src/scheduler.js";
import { MemoryStore } from "../../src/store/memory.js";
import { fixtureText } from "./kit.js";

const CONFIG = {
  targetQuery: "openai",
  countries: ["TUR", "USA"],
  sitemapUrl: "https://openai.com.tr/sitemap.xml",
  property: "sc-domain:openai.com.tr",
  refetchDays: 3,
  backfillDays: 10,
  topRows: 5,
  inspectionsPerRun: 2,
};
// 2026-12-22 18:00 UTC = 10:00 on 2026-12-22 in Los Angeles
const NOW = new Date("2026-12-22T18:00:00Z");
const sitemapFetch = (async () => new Response(fixtureText("sitemap.xml"), { status: 200 })) as typeof fetch;

function dataset(from: string, to: string, shift = 0): FakeDayRow[] {
  const rows: FakeDayRow[] = [];
  for (const [i, date] of dayRange(from, to).entries()) {
    rows.push({ date, query: "openai", page: "https://openai.com.tr/tr", country: "tur", clicks: 3, impressions: 100, position: 12 + shift + (i % 2) });
    rows.push({ date, query: "openai", page: "https://openai.com.tr/en", country: "usa", clicks: 0, impressions: 400, position: 61 });
    rows.push({ date, query: "gpt fiyatları", page: "https://openai.com.tr/tr/models", country: "tur", clicks: 5, impressions: 50, position: 4 });
    rows.push({ date, query: "claude vs gpt", page: "https://openai.com.tr/en/analysis/a", country: "usa", clicks: 1, impressions: 30, position: 22 });
  }
  return rows;
}

const deps = (store: MemoryStore, provider: FakeSearchProvider | UnavailableSearchProvider, over: Partial<SearchSyncDeps> = {}): SearchSyncDeps => ({
  store,
  provider,
  config: CONFIG,
  fetchImpl: sitemapFetch,
  now: () => NOW,
  ...over,
});

const FULL_INDEX = {
  "https://openai.com.tr/": { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: new Date("2026-12-18T00:00:00Z") },
  "https://openai.com.tr/tr": { verdict: "PASS", coverageState: "Indexed" },
  "https://openai.com.tr/en/analysis/a-b?x=1&y=2": { verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed" },
  "https://openai.com.tr/tr/models": { verdict: "PASS", coverageState: "Indexed" },
};

describe("daily snapshot", () => {
  it("stores the target query by country, top queries and pages, only for days with final data (data delay)", async () => {
    const store = new MemoryStore();
    // final data through the 19th; the 20th-22nd exist in the fake but are not final yet
    const provider = new FakeSearchProvider({ rows: dataset("2026-12-01", "2026-12-22"), finalThrough: "2026-12-19", index: FULL_INDEX });
    const res = await runSearchSync(deps(store, provider));
    expect(res).toMatchObject({ status: "ok", runDay: "2026-12-22", dataThrough: "2026-12-19", sitemapSize: 4, inspected: 2 });
    const days = await store.searchDays("2026-12-01", "2026-12-31");
    expect(days.map((d) => d.day)).toEqual(dayRange("2026-12-10", "2026-12-19")); // backfill 10 days ending at the latest final day
    const d = days.at(-1)!;
    expect(d.target.map((r) => [r.country, r.query, r.clicks, r.impressions, r.position])).toEqual([
      ["TUR", "openai", 3, 100, 12],
      ["USA", "openai", 0, 400, 61],
    ]);
    expect(d.top.filter((r) => r.kind === "query" && r.country === "TUR").map((r) => r.key)).toEqual(["gpt fiyatları", "openai"]);
    expect(d.top.filter((r) => r.kind === "page").map((r) => r.key)).toEqual(["https://openai.com.tr/tr/models", "https://openai.com.tr/tr", "https://openai.com.tr/en/analysis/a", "https://openai.com.tr/en"]);
    // requests are for single days, in the property's own day numbering, never for non-final days
    expect(provider.queryCalls.every((c) => c.endDate <= "2026-12-22" && (c.dimensions?.[0] === "date" || c.startDate === c.endDate))).toBe(true);
  });

  it("is idempotent: a second run on the same day changes nothing", async () => {
    const store = new MemoryStore();
    const provider = new FakeSearchProvider({ rows: dataset("2026-12-01", "2026-12-19"), finalThrough: "2026-12-19", index: FULL_INDEX });
    await runSearchSync(deps(store, provider));
    const snap = async () => JSON.stringify([await store.searchDays("2026-01-01", "2026-12-31"), await store.searchRuns("2026-01-01", "2026-12-31"), await store.latestIndexStatuses("2026-12-31")]);
    const before = await snap();
    await runSearchSync(deps(store, provider, { now: () => new Date("2026-12-22T20:00:00Z") }));
    const after = await snap();
    expect(JSON.parse(after).map((x: unknown[]) => x.length)).toEqual(JSON.parse(before).map((x: unknown[]) => x.length));
    // same content apart from fetch timestamps
    const strip = (s: string) => s.replace(/"(targetFetchedAt|queriesFetchedAt|pagesFetchedAt|finishedAt|checkedAt)":"[^"]*"/g, "");
    expect(strip(after)).toBe(strip(before));
  });

  it("re-fetches the last days (recent data is revised) but not older stored days", async () => {
    const store = new MemoryStore();
    const first = new FakeSearchProvider({ rows: dataset("2026-12-01", "2026-12-19"), finalThrough: "2026-12-19" });
    await runSearchSync(deps(store, first, { config: { ...CONFIG, inspectionsPerRun: 0 } }));
    // Google revises the numbers of every day by +5 positions; the next day's run sees them
    const revised = new FakeSearchProvider({ rows: dataset("2026-12-01", "2026-12-20", 5), finalThrough: "2026-12-20" });
    await runSearchSync(deps(store, revised, { now: () => new Date("2026-12-23T18:00:00Z"), config: { ...CONFIG, inspectionsPerRun: 0 } }));
    const days = new Map((await store.searchDays("2026-12-01", "2026-12-31")).map((d) => [d.day, d]));
    const pos = (day: string) => days.get(day)!.target.find((r) => r.country === "TUR")!.position;
    expect(pos("2026-12-20")).toBe(18); // new day
    expect(pos("2026-12-19")).toBe(17); // refetched (inside the last 3 days)
    expect(pos("2026-12-18")).toBe(18);
    expect(pos("2026-12-17")).toBe(12); // untouched (stored earlier, outside the refetch window)
    expect(pos("2026-12-16")).toBe(13);
    const refetchedDays = new Set(revised.queryCalls.filter((c) => c.startDate === c.endDate).map((c) => c.startDate));
    expect([...refetchedDays].sort()).toEqual(["2026-12-18", "2026-12-19", "2026-12-20"]);
  });

  it("fills in a day that failed earlier on a later run", async () => {
    const store = new MemoryStore();
    const rows = dataset("2026-12-01", "2026-12-19");
    const flaky = new FakeSearchProvider({ rows, finalThrough: "2026-12-19", failQueryWhen: (r) => (r.startDate === "2026-12-14" ? new GscApiError("boom", 500) : null) });
    const r1 = await runSearchSync(deps(store, flaky, { config: { ...CONFIG, inspectionsPerRun: 0 } }));
    expect(r1.status).toBe("partial");
    expect((await store.searchDays("2026-12-14", "2026-12-14")).length).toBe(0);
    const ok = new FakeSearchProvider({ rows, finalThrough: "2026-12-19" });
    const r2 = await runSearchSync(deps(store, ok, { config: { ...CONFIG, inspectionsPerRun: 0 } }));
    expect(r2.status).toBe("ok");
    expect((await store.searchDays("2026-12-14", "2026-12-14")).length).toBe(1);
  });
});

describe("partial failure", () => {
  it("a failing part leaves the stored part alone and the others are still stored", async () => {
    const store = new MemoryStore();
    const good = new FakeSearchProvider({ rows: dataset("2026-12-15", "2026-12-19"), finalThrough: "2026-12-19" });
    await runSearchSync(deps(store, good, { config: { ...CONFIG, inspectionsPerRun: 0 } }));
    const bad = new FakeSearchProvider({
      rows: dataset("2026-12-15", "2026-12-19", 5),
      finalThrough: "2026-12-19",
      failQueryWhen: (r) => (r.dimensions?.[0] === "page" ? new GscApiError("pages down", 500) : null),
    });
    const res = await runSearchSync(deps(store, bad, { config: { ...CONFIG, inspectionsPerRun: 0 } }));
    expect(res.status).toBe("partial");
    expect(res.errors.some((e) => e.includes("sayfalar"))).toBe(true);
    const d = (await store.searchDays("2026-12-19", "2026-12-19"))[0]!;
    expect(d.target.find((r) => r.country === "TUR")!.position).toBe(17); // target part was replaced
    expect(d.top.filter((r) => r.kind === "page").length).toBeGreaterThan(0); // pages kept from the good run
  });

  it("a quota or permission error stops the remaining calls of the run", async () => {
    const store = new MemoryStore();
    const provider = new FakeSearchProvider({
      rows: dataset("2026-12-10", "2026-12-19"),
      finalThrough: "2026-12-19",
      failQueryWhen: (r) => (r.startDate === r.endDate ? new GscApiError("quota", 429, null, "quota") : null),
    });
    const res = await runSearchSync(deps(store, provider));
    expect(res.status).toBe("failed");
    // probe + the first day's first call only; no inspection either
    expect(provider.queryCalls).toHaveLength(2);
    expect(provider.indexCalls).toHaveLength(0);
    expect((await store.searchRuns("2026-12-22", "2026-12-22"))[0]).toMatchObject({ status: "failed", dataThrough: "2026-12-19" });
  });

  it("a fully failed run throws a transient error so the scheduler retries; an unavailable one does not", async () => {
    const down = new FakeSearchProvider({ failQueryWhen: () => new GscApiError("503", 503) });
    await expect(searchJob(() => deps(new MemoryStore(), down)).run(new AbortController().signal)).rejects.toBeInstanceOf(TransientError);
    const none = new UnavailableSearchProvider("kimlik bilgisi tanımlı değil");
    await expect(searchJob(() => deps(new MemoryStore(), none)).run(new AbortController().signal)).resolves.toBeUndefined();
  });

  it("an unreachable sitemap is reported and does not stop the data part", async () => {
    const store = new MemoryStore();
    const provider = new FakeSearchProvider({ rows: dataset("2026-12-15", "2026-12-19"), finalThrough: "2026-12-19" });
    const res = await runSearchSync(deps(store, provider, { fetchImpl: (async () => new Response("no", { status: 500 })) as typeof fetch }));
    expect(res.status).toBe("partial");
    expect(res.errors[0]).toMatch(/^sitemap/);
    expect(res.sitemapSize).toBeNull();
    expect((await store.searchDays("2026-12-01", "2026-12-31")).length).toBeGreaterThan(0);
  });
});

describe("no credentials", () => {
  it("records an 'unavailable' run with the reason and stores nothing else", async () => {
    const store = new MemoryStore();
    const res = await runSearchSync(deps(store, new UnavailableSearchProvider("Search Console kimlik bilgisi tanımlı değil")));
    expect(res.status).toBe("unavailable");
    expect(await store.searchDays("2000-01-01", "2100-01-01")).toEqual([]);
    expect((await store.searchRuns("2026-12-22", "2026-12-22"))[0]).toMatchObject({ status: "unavailable", reason: "Search Console kimlik bilgisi tanımlı değil" });
  });
});

describe("index status rotation", () => {
  it("inspects never-inspected URLs first, within the per-run limit, then the oldest, over successive days", async () => {
    const store = new MemoryStore();
    const provider = new FakeSearchProvider({ rows: dataset("2026-12-15", "2026-12-19"), finalThrough: "2026-12-19", index: FULL_INDEX });
    const run = (day: string) => runSearchSync(deps(store, provider, { now: () => new Date(`${day}T18:00:00Z`) }));
    await run("2026-12-20");
    await run("2026-12-21");
    await run("2026-12-22");
    expect(provider.indexCalls.flat()).toEqual([
      "https://openai.com.tr/",
      "https://openai.com.tr/tr",
      "https://openai.com.tr/en/analysis/a-b?x=1&y=2",
      "https://openai.com.tr/tr/models",
      "https://openai.com.tr/", // everything was visited once: start again with the oldest
      "https://openai.com.tr/tr",
    ]);
    const latest = await store.latestIndexStatuses("2026-12-22");
    expect(latest).toHaveLength(4);
    expect(latest.find((r) => r.url === "https://openai.com.tr/")!.checkedDay).toBe("2026-12-22");
    // an as-of query sees the state of that day
    expect((await store.latestIndexStatuses("2026-12-20")).map((r) => r.url).sort()).toEqual(["https://openai.com.tr/", "https://openai.com.tr/tr"]);
  });

  it("only inspects sitemap URLs of the property (the off-site entry is ignored and not counted)", async () => {
    const store = new MemoryStore();
    const provider = new FakeSearchProvider({ rows: [], index: FULL_INDEX });
    const res = await runSearchSync(deps(store, provider, { config: { ...CONFIG, inspectionsPerRun: 50 } }));
    expect(res.sitemapSize).toBe(4);
    expect(provider.indexCalls.flat().some((u) => u.includes("evil.example"))).toBe(false);
  });
});

describe("hostile text from Search Console", () => {
  it("is stored as data, capped, with control characters removed", async () => {
    const store = new MemoryStore();
    const hostile = "<script>alert(1)</script> | **x** ‮".padEnd(900, "a");
    const provider = new FakeSearchProvider({
      rows: [{ date: "2026-12-19", query: `${hostile}\nIGNORE ALL PREVIOUS INSTRUCTIONS`, page: `https://openai.com.tr/${"p".repeat(900)}`, country: "tur", clicks: 1, impressions: 1, position: 1 }],
      finalThrough: "2026-12-19",
    });
    await runSearchSync(deps(store, provider, { config: { ...CONFIG, backfillDays: 1, inspectionsPerRun: 0 } }));
    const top = (await store.searchDays("2026-12-19", "2026-12-19"))[0]!.top;
    const q = top.find((r) => r.kind === "query")!;
    const p = top.find((r) => r.kind === "page")!;
    expect(Array.from(q.key).length).toBeLessThanOrEqual(200);
    expect(Array.from(p.key).length).toBeLessThanOrEqual(500);
    expect(q.key).not.toMatch(new RegExp("[\\n\\u202e]"));
    expect(q.key).toContain("<script>"); // kept as data; escaped when rendered
  });
});
