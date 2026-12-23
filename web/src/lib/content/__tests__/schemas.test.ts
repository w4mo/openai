import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "../frontmatter";
import {
  companySchema,
  createPostFrontmatterSchema,
  modelSchema,
  topicSchema,
} from "../schemas";
import { company, model, now, topic, validFrontmatter } from "./fixtures";

const postSchema = createPostFrontmatterSchema({ now });

function errorsFor(data: unknown) {
  const result = postSchema.safeParse(data);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
}

function expectFieldError(overrides: Record<string, unknown>, field: string) {
  const errors = errorsFor(validFrontmatter(overrides));
  expect(errors.some((e) => e.startsWith(`${field}:`)), `expected error on ${field}, got ${JSON.stringify(errors)}`).toBe(true);
}

describe("post frontmatter schema", () => {
  it("accepts a valid frontmatter and applies defaults", () => {
    const fm = validFrontmatter();
    delete fm.models;
    const parsed = postSchema.parse(fm);
    expect(parsed.draft).toBe(false);
    expect(parsed.models).toEqual([]);
  });

  it("accepts full ISO date-times", () => {
    expect(errorsFor(validFrontmatter({ publishedAt: "2026-12-01T09:30:00Z", updatedAt: "2026-12-01T13:00:00+03:00" }))).toEqual([]);
  });

  it("enforces title length (hard max 110)", () => {
    expect(errorsFor(validFrontmatter({ title: "x".repeat(110) }))).toEqual([]);
    expectFieldError({ title: "x".repeat(111) }, "title");
    expectFieldError({ title: "   " }, "title");
  });

  it("enforces description length 50..170", () => {
    expectFieldError({ description: "too short" }, "description");
    expectFieldError({ description: "x".repeat(171) }, "description");
    expect(errorsFor(validFrontmatter({ description: "x".repeat(50) }))).toEqual([]);
  });

  it("accepts an optional seoTitle of at most 60 characters", () => {
    expect(errorsFor(validFrontmatter({ seoTitle: "x".repeat(60) }))).toEqual([]);
    expect(postSchema.parse(validFrontmatter()).seoTitle).toBeUndefined();
    expectFieldError({ seoTitle: "x".repeat(61) }, "seoTitle");
    expectFieldError({ seoTitle: "  " }, "seoTitle");
  });

  it("only accepts en/tr", () => {
    expectFieldError({ lang: "de" }, "lang");
  });

  it("requires a kebab-case translationKey", () => {
    expectFieldError({ translationKey: "Not Kebab" }, "translationKey");
    expectFieldError({ translationKey: undefined }, "translationKey");
  });

  it("only accepts known post types", () => {
    for (const type of ["analysis", "benchmark", "guide", "comparison", "explainer", "timeline"]) {
      expect(errorsFor(validFrontmatter({ type }))).toEqual([]);
    }
    expectFieldError({ type: "news" }, "type");
  });

  it("validates dates", () => {
    expectFieldError({ publishedAt: "2026-02-30" }, "publishedAt");
    expectFieldError({ publishedAt: "12/01/2026" }, "publishedAt");
    expectFieldError({ publishedAt: "2026-12-05", updatedAt: "2026-12-04" }, "updatedAt");
    // after today in Europe/Istanbul (the clock is 2026-12-22T12:00Z, 15:00 in Istanbul)
    expectFieldError({ publishedAt: "2026-12-25", updatedAt: "2026-12-25" }, "publishedAt");
    expectFieldError({ updatedAt: "2026-12-30" }, "updatedAt");
    expectFieldError({ publishedAt: "2026-12-23", updatedAt: "2026-12-23" }, "publishedAt");
    // today is fine
    expect(errorsFor(validFrontmatter({ publishedAt: "2026-12-22", updatedAt: "2026-12-22" }))).toEqual([]);
  });

  it("future dates are judged by the Istanbul day, on both sides of midnight UTC", () => {
    const at = (iso: string) => createPostFrontmatterSchema({ now: () => Date.parse(iso) });
    const errs = (schema: ReturnType<typeof at>, d: string) => {
      const r = schema.safeParse(validFrontmatter({ publishedAt: d, updatedAt: d }));
      return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
    };
    // 23:30 on the 22nd in Istanbul (20:30Z): the 23rd is tomorrow.
    expect(errs(at("2026-12-22T20:30:00Z"), "2026-12-23")).toContain("publishedAt");
    // 00:30 on the 23rd in Istanbul, still the 22nd in UTC (21:30Z): the 23rd is today.
    expect(errs(at("2026-12-22T21:30:00Z"), "2026-12-23")).toEqual([]);
    // After midnight UTC: still today; the 24th is not.
    expect(errs(at("2026-12-23T00:30:00Z"), "2026-12-23")).toEqual([]);
    expect(errs(at("2026-12-23T00:30:00Z"), "2026-12-24")).toContain("publishedAt");
  });

  it("requires at least one company and unique ids", () => {
    expectFieldError({ companies: [] }, "companies");
    expectFieldError({ companies: ["acme", "acme"] }, "companies");
    expectFieldError({ companies: ["Acme Inc"] }, "companies.0");
  });

  it("allows empty models", () => {
    expect(errorsFor(validFrontmatter({ models: [] }))).toEqual([]);
  });

  it("requires 1..5 topics", () => {
    expectFieldError({ topics: [] }, "topics");
    expectFieldError({ topics: ["a", "b", "c", "d", "e", "f"] }, "topics");
  });

  it("requires 2..4 summary items", () => {
    expectFieldError({ summary: ["one"] }, "summary");
    expectFieldError({ summary: ["1", "2", "3", "4", "5"] }, "summary");
    expectFieldError({ summary: ["ok", "x".repeat(241)] }, "summary.1");
  });

  it("requires at least 2 https sources with retrievedAt", () => {
    const one = { title: "S", url: "https://a.test", retrievedAt: "2026-12-01" };
    expectFieldError({ sources: [one] }, "sources");
    expectFieldError({ sources: [one, { ...one, url: "http://a.test" }] }, "sources.1.url");
    expectFieldError({ sources: [one, { ...one, url: "not a url" }] }, "sources.1.url");
    expectFieldError({ sources: [one, { title: "S", url: "https://b.test" }] }, "sources.1.retrievedAt");
  });

  it("validates draft as boolean", () => {
    expectFieldError({ draft: "yes" }, "draft");
  });

  it("rejects unknown keys (catches typos)", () => {
    const errors = errorsFor(validFrontmatter({ publishDate: "2026-12-01" }));
    expect(errors.join()).toMatch(/publishDate/);
  });
});

describe("frontmatter parsing", () => {
  it("keeps YAML dates as strings and errors on duplicate keys", () => {
    expect(splitFrontmatter("---\ndate: 2026-12-01\n---\nbody").data).toEqual({ date: "2026-12-01" });
    expect(() => splitFrontmatter("---\na: 1\na: 2\n---\n")).toThrow();
  });

  it("requires a frontmatter block", () => {
    expect(() => splitFrontmatter("# no frontmatter")).toThrow(/frontmatter/);
  });

  it("does not execute non-YAML engines or custom tags", () => {
    expect(() => splitFrontmatter("---\nx: !!js/function 'function(){}'\n---\n")).toThrow(/YAML/);
    expect(() => splitFrontmatter("---js\n{ x: 1 }\n---\n")).toThrow(/frontmatter/);
    expect(() => splitFrontmatter("---\na: &x 1\nb: *x\n---\n")).toThrow();
  });

  it("reports the body line offset", () => {
    const { body, bodyLineOffset } = splitFrontmatter("---\na: 1\nb: 2\n---\nline5");
    expect(body).toBe("line5");
    expect(bodyLineOffset).toBe(4);
  });
});

describe("entity schemas", () => {
  it("accepts a valid company and rejects bad ones", () => {
    expect(companySchema.safeParse(company("acme", { foundedYear: 2015, headquarters: "X" })).success).toBe(true);
    expect(companySchema.safeParse(company("acme", { website: "http://acme.test" })).success).toBe(false);
    expect(companySchema.safeParse(company("acme", { tagline: { en: "only en" } })).success).toBe(false);
    expect(companySchema.safeParse(company("acme", { slug: "pricing" })).success).toBe(false); // reserved route
    expect(companySchema.safeParse(company("acme", { foundedYear: 3000 })).success).toBe(false);
  });

  it("validates the optional officialDomains list (bare lowercase domains, unique, non-empty)", () => {
    const ok = (officialDomains: unknown) => companySchema.safeParse(company("acme", { officialDomains })).success;
    expect(companySchema.safeParse(company("acme")).success).toBe(true); // optional
    expect(ok(["acme.com", "docs.acme.co.uk"])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(["https://acme.com"])).toBe(false);
    expect(ok(["acme.com/pricing"])).toBe(false);
    expect(ok(["www.acme.com"])).toBe(false);
    expect(ok(["Acme.com"])).toBe(false);
    expect(ok(["acme"])).toBe(false);
    expect(ok(["acme.com", "acme.com"])).toBe(false);
  });

  it("validates the optional replacedBy relation (model slug, https source, optional localized note)", () => {
    const ok = (replacedBy: unknown) => modelSchema.safeParse(model("m", "acme", { replacedBy })).success;
    const base = { modelId: "next-model", sourceUrl: "https://acme.test/deprecations" };
    expect(modelSchema.safeParse(model("m", "acme")).success).toBe(true); // optional
    expect(ok(base)).toBe(true);
    expect(ok({ ...base, note: { en: "Auto-upgrade.", tr: "Otomatik geçiş." } })).toBe(true);
    expect(ok({ ...base, note: { en: "Only English." } })).toBe(false);
    expect(ok({ modelId: "next-model" })).toBe(false); // source is required
    expect(ok({ sourceUrl: base.sourceUrl })).toBe(false);
    expect(ok({ ...base, modelId: "Next Model" })).toBe(false);
    expect(ok({ ...base, sourceUrl: "http://acme.test/deprecations" })).toBe(false);
    expect(ok({ ...base, extra: 1 })).toBe(false);
  });

  it("accepts a valid model and rejects bad ones", () => {
    const pricing = { inputPerMTok: 1, outputPerMTok: 2, currency: "USD", asOf: "2026-01-01", sourceUrl: "https://p.test" };
    expect(modelSchema.safeParse(model("m", "acme", { pricing, contextWindowTokens: 128000 })).success).toBe(true);
    expect(modelSchema.safeParse(model("m", "acme", { status: "beta" })).success).toBe(false);
    expect(modelSchema.safeParse(model("m", "acme", { pricing: { ...pricing, currency: "EUR" } })).success).toBe(false);
    expect(modelSchema.safeParse(model("m", "acme", { pricing: { ...pricing, inputPerMTok: -1 } })).success).toBe(false);
    expect(modelSchema.safeParse(model("m", "acme", { modalities: [] })).success).toBe(false);
    expect(
      modelSchema.safeParse(model("m", "acme", { releaseDate: "2026-05-01", retirementDate: "2026-01-01" })).success,
    ).toBe(false);
    const entry = (date: string) => ({ date, inputPerMTok: 1, outputPerMTok: 2, sourceUrl: "https://p.test" });
    expect(modelSchema.safeParse(model("m", "acme", { priceHistory: [entry("2026-01-01"), entry("2026-02-01")] })).success).toBe(true);
    expect(modelSchema.safeParse(model("m", "acme", { priceHistory: [entry("2026-02-01"), entry("2026-01-01")] })).success).toBe(false);
  });

  it("accepts a valid topic and rejects missing localization", () => {
    expect(topicSchema.safeParse(topic("pricing")).success).toBe(true);
    expect(topicSchema.safeParse({ slug: "pricing", name: { en: "Pricing" } }).success).toBe(false);
  });
});
