import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config/env.js";
import { gscCheckCommand } from "../../src/gsc/command.js";
import { SEARCH_ANALYTICS_BASE } from "../../src/gsc/client.js";
import { fetchSitemapUrls, inProperty } from "../../src/gsc/sitemap.js";
import { MemoryStore } from "../../src/store/memory.js";
import { ACCESS_TOKEN, fixtureJson, fixtureText, json, KEY_B64, KEY_JSON, PRIVATE_PEM, PROPERTY, scriptedFetch } from "./kit.js";

const BASE = { ANTHROPIC_API_KEY: "sk-ant-test-key-for-config", AGENT_REPO_DIR: "/srv/repo" };

describe("GSC configuration", () => {
  it("defaults: property, query, markets, no credentials", () => {
    const c = loadConfig(BASE).gsc;
    expect(c).toMatchObject({ property: "sc-domain:openai.com.tr", targetQuery: "openai", countries: ["TUR", "USA"], keyFile: undefined, keyB64: undefined, refetchDays: 5, inspectionsPerRun: 200 });
  });

  it("parses overrides and normalises countries", () => {
    const c = loadConfig({ ...BASE, GSC_COUNTRIES: "tur, usa,tur,gbr", GSC_PROPERTY: "https://openai.com.tr/", GSC_REFETCH_DAYS: "7", GSC_SERVICE_ACCOUNT_KEY_B64: KEY_B64 }).gsc;
    expect(c.countries).toEqual(["TUR", "USA", "GBR"]);
    expect(c.property).toBe("https://openai.com.tr/");
    expect(c.refetchDays).toBe(7);
    expect(c.keyB64).toBe(KEY_B64);
  });

  it("rejects both key sources, a key file inside the repository, bad values and a sitemap on another host; errors never echo the key", () => {
    expect(() => loadConfig({ ...BASE, GSC_SERVICE_ACCOUNT_KEY_FILE: "/k.json", GSC_SERVICE_ACCOUNT_KEY_B64: KEY_B64 })).toThrow(/must not both be set/);
    expect(() => loadConfig({ ...BASE, GSC_SERVICE_ACCOUNT_KEY_FILE: "/srv/repo/secrets/key.json" })).toThrow(/outside AGENT_REPO_DIR/);
    expect(() => loadConfig({ ...BASE, GSC_SERVICE_ACCOUNT_KEY_FILE: "/srv/secrets/key.json" })).not.toThrow();
    expect(() => loadConfig({ ...BASE, GSC_COUNTRIES: "Turkey" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...BASE, GSC_PROPERTY: "openai.com.tr" })).toThrow(/GSC_PROPERTY/);
    expect(() => loadConfig({ ...BASE, GSC_SITEMAP_URL: "https://evil.example/sitemap.xml" })).toThrow(/host of GSC_PROPERTY/);
    expect(() => loadConfig({ ...BASE, GSC_SITEMAP_URL: "http://openai.com.tr/sitemap.xml" })).toThrow(/https/);
    try {
      loadConfig({ ...BASE, GSC_SERVICE_ACCOUNT_KEY_B64: "not base64 !!" });
    } catch (e) {
      expect(String(e)).not.toContain("not base64 !!");
    }
  });
});

describe("sitemap", () => {
  it("returns the property's distinct, decoded URLs and drops off-site entries", async () => {
    const urls = await fetchSitemapUrls("https://openai.com.tr/sitemap.xml", "sc-domain:openai.com.tr", (async () => new Response(fixtureText("sitemap.xml"))) as typeof fetch);
    expect(urls).toEqual(["https://openai.com.tr/", "https://openai.com.tr/tr", "https://openai.com.tr/en/analysis/a-b?x=1&y=2", "https://openai.com.tr/tr/models"]);
  });

  it("follows a sitemap index one level", async () => {
    const index = `<sitemapindex><sitemap><loc>https://openai.com.tr/s1.xml</loc></sitemap><sitemap><loc>https://evil.example/s2.xml</loc></sitemap></sitemapindex>`;
    const fetched: string[] = [];
    const f = (async (u: string) => {
      fetched.push(u);
      return new Response(u.endsWith("s1.xml") ? "<urlset><url><loc>https://openai.com.tr/a</loc></url></urlset>" : index);
    }) as unknown as typeof fetch;
    expect(await fetchSitemapUrls("https://openai.com.tr/sitemap.xml", "sc-domain:openai.com.tr", f)).toEqual(["https://openai.com.tr/a"]);
    expect(fetched).toEqual(["https://openai.com.tr/sitemap.xml", "https://openai.com.tr/s1.xml"]);
  });

  it("property matching: domain property includes subdomains but not look-alikes; URL-prefix is a prefix", () => {
    expect(inProperty("https://www.openai.com.tr/x", "sc-domain:openai.com.tr")).toBe(true);
    expect(inProperty("https://notopenai.com.tr/x", "sc-domain:openai.com.tr")).toBe(false);
    expect(inProperty("https://openai.com.tr.evil.example/", "sc-domain:openai.com.tr")).toBe(false);
    expect(inProperty("https://openai.com.tr/tr/x", "https://openai.com.tr/tr/")).toBe(true);
    expect(inProperty("https://openai.com.tr/en/x", "https://openai.com.tr/tr/")).toBe(false);
  });
});

describe("agent gsc-check", () => {
  const run = async (opts: { keyFile?: string; keyB64?: string }, router: Parameters<typeof scriptedFetch>[0], readFile?: (p: string) => string) => {
    const net = scriptedFetch(router);
    const lines: string[] = [];
    const store = new MemoryStore();
    const code = await gscCheckCommand(
      { config: { keyFile: opts.keyFile, keyB64: opts.keyB64, property: PROPERTY }, store, now: () => new Date("2026-12-22T18:00:00Z"), out: (l) => lines.push(l) },
      { fetchImpl: net.fetchImpl, sleep: async () => undefined, readFile },
    );
    return { code, text: lines.join("\n"), net };
  };

  it("no credentials: says so in Turkish, points at the setup guide, makes no request, exit 1", async () => {
    const { code, text, net } = await run({}, () => json({}));
    expect(code).toBe(1);
    expect(text).toContain("Kimlik bilgisi: yok");
    expect(text).toContain("deploy/agent/README.md");
    expect(net.calls).toHaveLength(0);
  });

  it("working connection: property accessible, latest data date, exit 0, and no secret in the output", async () => {
    const { code, text } = await run({ keyB64: KEY_B64 }, (c) => (c.method === "GET" ? json({ siteUrl: PROPERTY, permissionLevel: "siteFullUser" }) : json(fixtureJson("query-by-date.json"))));
    expect(code).toBe(0);
    expect(text).toContain("Kimlik bilgisi: var (base64 değer)");
    expect(text).toContain("Mülke erişim: evet (izin düzeyi: siteFullUser)");
    expect(text).toContain("Son veri tarihi: 2026-12-19");
    expect(text).toContain("Son günlük çalışma: henüz kayıt yok");
    for (const secret of [PRIVATE_PEM, KEY_B64, KEY_JSON, ACCESS_TOKEN, "ledger-reader@"]) expect(text).not.toContain(secret);
  });

  it("key from a file works the same", async () => {
    const { code, text } = await run({ keyFile: "/secrets/gsc.json" }, (c) => (c.method === "GET" ? json({ permissionLevel: "siteOwner" }) : json({ rows: [] })), () => KEY_JSON);
    expect(code).toBe(0);
    expect(text).toContain("(dosya)");
    expect(text).toContain("Son veri tarihi: yok");
  });

  it("service account not added to the property: explains what to do, exit 1", async () => {
    const { code, text } = await run({ keyB64: KEY_B64 }, () => json(fixtureJson("error-403-no-access.json"), 403));
    expect(code).toBe(1);
    expect(text).toContain("Mülke erişim: hayır");
    expect(text).toContain("kullanıcı olarak eklenmemiş");
  });

  it("a rejected key is reported as unusable, not as a crash", async () => {
    const { code, text } = await run({ keyB64: Buffer.from('{"client_email":"a@b.c","private_key":"x"}').toString("base64") }, () => json({}));
    expect(code).toBe(1);
    expect(text).toContain("ama kullanılamıyor");
  });

  it("uses the documented endpoints only", async () => {
    const { net } = await run({ keyB64: KEY_B64 }, (c) => (c.method === "GET" ? json({}) : json({ rows: [] })));
    const urls = net.apiCalls().map((c) => c.url);
    expect(urls[0]).toBe(`${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(PROPERTY)}`);
    expect(urls[1]).toBe(`${SEARCH_ANALYTICS_BASE}/${encodeURIComponent(PROPERTY)}/searchAnalytics/query`);
  });
});
