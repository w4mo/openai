import { describe, expect, it } from "vitest";
import { buildSiteIndex, modelAssessment, type SiteData } from "../site-index";
import type { Model } from "../schemas";

const source = "https://example.com/pricing";
const base = {
  aliases: [],
  companyId: "acme",
  modalities: ["text"],
  priceHistory: [],
  summary: { en: "s", tr: "s" },
} as unknown as Omit<Model, "id" | "slug" | "name" | "status">;

const model = (id: string, extra: Partial<Model>): Model =>
  ({ ...base, id, slug: id, name: id, status: "retired", ...extra }) as Model;

const retiredWithHistory = model("old-with-history", {
  releaseDate: "2024-01-01",
  retirementDate: "2025-06-01",
  priceHistory: [
    { date: "2024-01-01", inputPerMTok: 5, outputPerMTok: 15, sourceUrl: source },
    { date: "2024-08-01", inputPerMTok: 2.5, outputPerMTok: 10, sourceUrl: source },
  ],
});
const retiredDatesOnly = model("old-dates-only", { releaseDate: "2024-01-01", retirementDate: "2025-06-01" });
const bare = model("bare", { status: "current" });

const data: SiteData = {
  posts: [],
  companies: [{ id: "acme", slug: "acme" } as never],
  models: [retiredWithHistory, retiredDatesOnly, bare],
  topics: [],
  comparisons: [],
};

describe("model page indexability at scale (retired models with price history)", () => {
  it("a retired model with a sourced price history and dates is not thin, without price or context window", () => {
    expect(modelAssessment(data, retiredWithHistory, "en").thin).toBe(false);
    expect(modelAssessment(data, retiredWithHistory, "tr").thin).toBe(false);
  });

  it("a retired model with only two dates stays thin; a model with no data is thin", () => {
    expect(modelAssessment(data, retiredDatesOnly, "en").thin).toBe(true);
    expect(modelAssessment(data, bare, "en").thin).toBe(true);
  });

  it("the site index marks exactly the thin model pages as not indexable", () => {
    const index = buildSiteIndex(data);
    const flag = (slug: string) => index.get("en", `/models/${slug}/`)?.indexable;
    expect(flag("old-with-history")).toBe(true);
    expect(flag("old-dates-only")).toBe(false);
    expect(flag("bare")).toBe(false);
  });
});
