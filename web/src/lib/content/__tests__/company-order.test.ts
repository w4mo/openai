import { describe, expect, it } from "vitest";
import { FEATURED_COMPANY_ID, orderCompanies } from "../company-order";

const companies = [
  { id: "anthropic", name: "Anthropic" },
  { id: "google", name: "Google" },
  { id: FEATURED_COMPANY_ID, name: "OpenAI" },
  { id: "moonshot", name: "Moonshot" },
  { id: "acme", name: "Acme" },
];

describe("orderCompanies", () => {
  it("puts the featured company first even with the fewest models", () => {
    const counts: Record<string, number> = { anthropic: 5, google: 3, openai: 1, moonshot: 3, acme: 0 };
    const ordered = orderCompanies(companies, (id) => counts[id] ?? 0).map((c) => c.id);
    expect(ordered[0]).toBe("openai");
  });

  it("orders the rest by model count descending, then by name", () => {
    const counts: Record<string, number> = { anthropic: 2, google: 3, openai: 4, moonshot: 3, acme: 3 };
    expect(orderCompanies(companies, (id) => counts[id] ?? 0).map((c) => c.id)).toEqual([
      "openai",
      "acme",
      "google",
      "moonshot",
      "anthropic",
    ]);
  });

  it("does not mutate its input and works without the featured company", () => {
    const input = [companies[1], companies[0]];
    const out = orderCompanies(input, () => 1);
    expect(input.map((c) => c.id)).toEqual(["google", "anthropic"]);
    expect(out.map((c) => c.id)).toEqual(["anthropic", "google"]);
  });
});
