import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkFetchUrl } from "../src/policy/urls.js";
import { DEFAULT_REGISTRY_PATH, loadRegistry, parseRegistry, RegistryError, syncRegistry, trackedCompanyIds } from "../src/sources/registry.js";
import { pageKey, watchedPages } from "../src/sources/types.js";
import { MemoryStore } from "../src/store/memory.js";
import { sourcesContract } from "./sources.contract.js";

sourcesContract("memory", async () => new MemoryStore());

const REPO = path.resolve(path.dirname(DEFAULT_REGISTRY_PATH), "../..");

describe("the seed file (agent/data/sources.json)", () => {
  const defs = loadRegistry();

  it("is valid, with unique ids and URLs, https only, and every URL passes the fetch policy", () => {
    expect(defs.length).toBeGreaterThanOrEqual(30);
    for (const d of defs) expect(checkFetchUrl(d.url).ok, d.url).toBe(true);
    expect(new Set(defs.map((d) => d.id)).size).toBe(defs.length);
  });

  it("covers the required companies and kinds", () => {
    const by = (c: string) => defs.filter((d) => d.company === c && d.enabled);
    for (const c of ["openai", "anthropic", "google", "moonshot"]) expect(by(c).length, c).toBeGreaterThanOrEqual(4);
    const kinds = (c: string) => new Set(by(c).map((d) => d.kind));
    for (const k of ["pricing_page", "model_list", "changelog", "deprecations", "feed", "status_page"]) expect(kinds("openai").has(k as never), `openai ${k}`).toBe(true);
    for (const k of ["pricing_page", "model_list", "changelog", "blog"]) expect(kinds("anthropic").has(k as never), `anthropic ${k}`).toBe(true);
    for (const k of ["pricing_page", "model_list", "changelog"]) expect(kinds("google").has(k as never), `google ${k}`).toBe(true);
    for (const k of ["pricing_page", "model_list", "changelog"]) expect(kinds("moonshot").has(k as never), `moonshot ${k}`).toBe(true);
  });

  // Rule: the registry is how the scout learns about price changes and retirements, so every
  // company with an entity file has an enabled pricing page and at least one enabled page or
  // feed that announces changes (changelog, deprecations, feed or blog). (A separate model
  // list is not required: DeepSeek's "Models & Pricing" page is both.)
  it("covers every tracked company: a pricing page and a change source", () => {
    const tracked = trackedCompanyIds(REPO);
    expect(tracked.length).toBeGreaterThanOrEqual(10);
    for (const c of tracked) {
      const kinds = new Set(defs.filter((d) => d.company === c && d.enabled).map((d) => d.kind));
      expect(kinds.has("pricing_page"), `${c}: pricing_page`).toBe(true);
      expect(["changelog", "deprecations", "feed", "blog"].some((k) => kinds.has(k as never)), `${c}: a changelog, deprecations page, feed or blog`).toBe(true);
    }
  });

  it("only official domains: no aggregators or social media", () => {
    const banned = /(^|\.)(twitter|x|facebook|reddit|linkedin|medium|substack|youtube|news\.ycombinator|techcrunch|theverge)\.(com|org)$|(^|\.)t\.co$/;
    for (const d of defs) {
      const host = new URL(d.url).hostname;
      // x.ai is xAI's own domain; the pattern above only blocks the social network x.com.
      expect(banned.test(host) && host !== "x.ai", host).toBe(false);
    }
  });

  // Rule: a source's company is a tracked company entity (so its topics can refresh that
  // company's hub) or "industry". The price source and the replacement source of every model
  // that can still change (any status but "retired") are watched by an enabled source: its URL,
  // its verified final URL or a verified alias, compared as pages (no #fragment, no trailing
  // slash, a page.md view counts as the page). Retired models' and launch posts' sources are
  // history and are not watched.
  it("company ids are tracked entities or 'industry'; every non-retired model's price and replacement source is watched", () => {
    const tracked = new Set(trackedCompanyIds(REPO));
    expect(tracked.size).toBeGreaterThan(0);
    for (const d of defs) expect(tracked.has(d.company) || d.company === "industry", `${d.id}: ${d.company}`).toBe(true);
    const watched = new Set(defs.filter((d) => d.enabled).flatMap(watchedPages));
    const dir = path.join(REPO, "content", "entities", "models");
    const unwatched: string[] = [];
    let checked = 0;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { id: string; status: string; pricing?: { sourceUrl?: string }; replacedBy?: { sourceUrl?: string } };
      if (m.status === "retired") continue;
      for (const [field, u] of [["pricing", m.pricing?.sourceUrl], ["replacedBy", m.replacedBy?.sourceUrl]] as const) {
        if (!u) continue;
        checked += 1;
        if (!watched.has(pageKey(u))) unwatched.push(`${m.id}.${field}.sourceUrl ${u}`);
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(unwatched, "cited by tracked entities but watched by no enabled source").toEqual([]);
  });

  it("aliases are confirmed redirects of their own source, never another source's page", () => {
    for (const d of defs.filter((x) => x.aliases?.length)) {
      expect(d.verifiedOn, d.id).toBeTruthy();
      for (const a of d.aliases!) expect(checkFetchUrl(a).ok, a).toBe(true);
    }
  });

  it("every enabled source was confirmed on a date, with its final URL", () => {
    for (const d of defs.filter((x) => x.enabled)) {
      expect(d.verifiedOn, d.id).toMatch(/^2026-12-2[23]$/);
      expect(d.verifiedUrl, d.id).toBeTruthy();
    }
  });

  // Vendor doc pages that moved (confirmed redirects, 23 December 2026): the registry watches the
  // current URL and keeps the old one, which entity files may still cite, as an alias.
  it.each([
    ["xai-models", "https://docs.grok.com/developers/models", "https://docs.grok.com/docs/models"],
    ["meta-model-api-pricing", "https://dev.meta.ai/docs/pricing-rate-limits", "https://dev.meta.ai/docs/pricing"],
  ])("%s watches the current URL %s (old %s as an alias)", (id, current, old) => {
    const d = defs.find((x) => x.id === id)!;
    expect(d.url).toBe(current);
    expect(d.verifiedUrl).toBe(current);
    expect(d.aliases ?? []).toContain(old);
    expect(watchedPages(d)).toContain(pageKey(old));
  });
});

describe("parseRegistry", () => {
  const ok = { version: 1, sources: [{ id: "a", company: "openai", kind: "blog", url: "https://a.example.com/x", method: "page", priority: "high", frequency: "daily" }] };
  it("accepts a minimal source and fills defaults", () => {
    expect(parseRegistry(JSON.stringify(ok))[0]).toMatchObject({ notes: "", enabled: true });
  });
  it.each([
    ["bad json", "{"],
    ["unknown kind", JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], kind: "tweet" }] })],
    ["http url", JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], url: "http://a.example.com/x" }] })],
    ["extra field", JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], secret: 1 }] })],
    ["duplicate id", JSON.stringify({ ...ok, sources: [ok.sources[0], { ...ok.sources[0], url: "https://b.example.com/" }] })],
    ["duplicate url", JSON.stringify({ ...ok, sources: [ok.sources[0], { ...ok.sources[0], id: "b" }] })],
    ["bad id", JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], id: "Not Valid" }] })],
    ["empty", JSON.stringify({ version: 1, sources: [] })],
    ["http alias", JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], aliases: ["http://old.example.com/x"] }] })],
    [
      "alias that is another source's page",
      JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], aliases: ["https://b.example.com/y/"] }, { ...ok.sources[0], id: "b", url: "https://b.example.com/y" }] }),
    ],
  ])("rejects %s", (_n, text) => {
    expect(() => parseRegistry(text)).toThrow(RegistryError);
  });

  it("accepts aliases and compares pages without fragment, trailing slash or .md view", () => {
    const [d] = parseRegistry(JSON.stringify({ ...ok, sources: [{ ...ok.sources[0], url: "https://a.example.com/docs/x.md", aliases: ["https://old.example.com/x/"] }] }));
    expect(watchedPages(d!)).toEqual(["https://a.example.com/docs/x", "https://a.example.com/docs/x", "https://old.example.com/x"]);
    expect(pageKey("https://a.example.com/docs/x/#part")).toBe("https://a.example.com/docs/x");
  });

  it("syncing the real seed twice is a no-op the second time", async () => {
    const store = new MemoryStore();
    const defs = loadRegistry();
    const first = await syncRegistry(store, defs);
    expect(first.added).toHaveLength(defs.length);
    expect(first.disabled.sort()).toEqual(defs.filter((d) => !d.enabled).map((d) => d.id).sort());
    const second = await syncRegistry(store, defs);
    expect(second).toMatchObject({ added: [], updated: [], disabled: [], reenabled: [], unchanged: defs.length });
  });
});
