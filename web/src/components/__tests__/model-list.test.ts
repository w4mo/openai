import { describe, expect, it } from "vitest";
import {
  assessModelPage,
  fitSentences,
  inputPriceRange,
  isEarlierModel,
  lastRecordedPrice,
  pickTitle,
  sortModels,
  splitModels,
  type ModelPageSignals,
} from "../model-list";

describe("sortModels", () => {
  it("puts current first, then announced, deprecated, retired", () => {
    const sorted = sortModels([
      { name: "R", status: "retired" as const, releaseDate: "2026-12-01" },
      { name: "D", status: "deprecated" as const, releaseDate: "2026-12-01" },
      { name: "C", status: "current" as const, releaseDate: "2020-01-01" },
      { name: "A", status: "announced" as const },
    ]);
    expect(sorted.map((m) => m.name)).toEqual(["C", "A", "D", "R"]);
  });

  it("orders by release date, newest first, undated last, then by name", () => {
    const sorted = sortModels([
      { name: "Undated B", status: "current" as const },
      { name: "Old", status: "current" as const, releaseDate: "2026-09-22" },
      { name: "Undated A", status: "current" as const },
      { name: "New", status: "current" as const, releaseDate: "2026-12-11" },
      { name: "Mid", status: "current" as const, releaseDate: "2026-11-17T10:00:00Z" },
    ]);
    expect(sorted.map((m) => m.name)).toEqual(["New", "Mid", "Old", "Undated A", "Undated B"]);
  });

  it("does not mutate its input", () => {
    const input = [
      { name: "b", status: "current" as const },
      { name: "a", status: "current" as const },
    ];
    sortModels(input);
    expect(input.map((m) => m.name)).toEqual(["b", "a"]);
  });
});

describe("inputPriceRange", () => {
  it("ignores unpriced models and returns null when none is priced", () => {
    expect(inputPriceRange([{}, {}])).toBeNull();
    expect(
      inputPriceRange([{ pricing: { inputPerMTok: 8 } }, {}, { pricing: { inputPerMTok: 0.1 } }]),
    ).toEqual({ min: 0.1, max: 8 });
  });

  it("keeps a real 0 price", () => {
    expect(inputPriceRange([{ pricing: { inputPerMTok: 0 } }])).toEqual({ min: 0, max: 0 });
  });
});

describe("assessModelPage", () => {
  const none: ModelPageSignals = {
    hasPricing: false,
    hasReleaseDate: false,
    hasContextWindow: false,
    hasRetirementDate: false,
    priceHistoryEntries: 0,
    articles: 0,
    comparisons: 0,
  };

  it("is thin with no editorial and fewer than three facts", () => {
    expect(assessModelPage(none)).toEqual({ facts: 0, editorial: 0, thin: true });
    expect(assessModelPage({ ...none, hasPricing: true, hasContextWindow: true }).thin).toBe(true);
  });

  it("is not thin with three facts", () => {
    const r = assessModelPage({ ...none, hasPricing: true, hasContextWindow: true, hasReleaseDate: true });
    expect(r).toEqual({ facts: 3, editorial: 0, thin: false });
  });

  it("is not thin with any article or comparison", () => {
    expect(assessModelPage({ ...none, articles: 1 }).thin).toBe(false);
    expect(assessModelPage({ ...none, comparisons: 1 }).thin).toBe(false);
  });

  it("counts price history and retirement date as facts", () => {
    expect(assessModelPage({ ...none, priceHistoryEntries: 2 }).facts).toBe(1);
    expect(assessModelPage({ ...none, hasRetirementDate: true }).facts).toBe(1);
  });

  it("is thin when the only facts are a release date and a retirement date", () => {
    expect(assessModelPage({ ...none, hasReleaseDate: true, hasRetirementDate: true }).thin).toBe(true);
  });

  it("a retired model with a sourced price history and a date is not thin (no price, no context window)", () => {
    const retired = { ...none, priceHistoryEntries: 2, hasReleaseDate: true };
    expect(assessModelPage(retired)).toEqual({ facts: 2, editorial: 0, thin: false });
    expect(assessModelPage({ ...none, priceHistoryEntries: 1, hasRetirementDate: true }).thin).toBe(false);
  });

  it("a price history without any date is still thin", () => {
    expect(assessModelPage({ ...none, priceHistoryEntries: 3 }).thin).toBe(true);
  });
});

describe("pickTitle", () => {
  it("returns the first candidate within the budget, else the last", () => {
    expect(pickTitle(["x".repeat(46), "y".repeat(45), "z"])).toBe("y".repeat(45));
    expect(pickTitle(["x".repeat(50), "y".repeat(50)])).toBe("y".repeat(50));
  });
});

describe("fitSentences", () => {
  it("always keeps the first part and adds later ones while they fit", () => {
    expect(fitSentences(["Aaaa.", "Bbbbbbbbbb.", "Cc."], 10)).toBe("Aaaa. Cc.");
    expect(fitSentences(["x".repeat(20), "y"], 10)).toBe("x".repeat(20));
  });

  it("skips empty parts", () => {
    expect(fitSentences(["A.", null, false, "", "B."])).toBe("A. B.");
  });
});

describe("splitModels and lastRecordedPrice", () => {
  const m = (name: string, status: "current" | "announced" | "deprecated" | "retired", releaseDate?: string) => ({ name, status, releaseDate });

  it("splits current/announced from deprecated/retired, each in list order", () => {
    const r = splitModels([m("old", "retired", "2023-01-01"), m("new", "current", "2026-01-01"), m("dep", "deprecated"), m("soon", "announced")]);
    expect(r.current.map((x) => x.name)).toEqual(["new", "soon"]);
    expect(r.earlier.map((x) => x.name)).toEqual(["dep", "old"]);
    expect(isEarlierModel(m("a", "retired"))).toBe(true);
    expect(isEarlierModel(m("a", "announced"))).toBe(false);
  });

  it("uses the current price, else the last history entry, else null", () => {
    const hist = [
      { date: "2024-01-01", inputPerMTok: 5, outputPerMTok: 15, sourceUrl: "https://a.example/" },
      { date: "2024-06-01", inputPerMTok: 2, outputPerMTok: 8, sourceUrl: "https://a.example/" },
    ];
    const pricing = { inputPerMTok: 1, outputPerMTok: 4, currency: "USD" as const, asOf: "2026-01-01", sourceUrl: "https://a.example/" };
    expect(lastRecordedPrice({ pricing, priceHistory: hist })).toEqual({ inputPerMTok: 1, outputPerMTok: 4, date: "2026-01-01", historical: false });
    expect(lastRecordedPrice({ priceHistory: hist })).toEqual({ inputPerMTok: 2, outputPerMTok: 8, date: "2024-06-01", historical: true });
    expect(lastRecordedPrice({ priceHistory: [] })).toBeNull();
  });
});
