import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { comparisonSlug } from "../compare-slug";
import { validateContent, type ContentIssue } from "../repository";
import { createContentStore } from "../store";
import { company, createFixture, model, now, type Fixture } from "./fixtures";

let fx: Fixture;
beforeEach(() => {
  fx = createFixture();
});
afterEach(() => fx.cleanup());

const errors = () => validateContent({ root: fx.root, now, quality: false }).filter((i) => i.severity === "error");
const has = (list: ContentIssue[], file: RegExp, field: string | undefined, message: RegExp) =>
  list.some((i) => file.test(i.file) && i.field === field && message.test(i.message));

function comparison(id: string, kind: "companies" | "models", items: [string, string], extra: object = {}) {
  return {
    id,
    kind,
    items,
    intro: { en: "Intro", tr: "Giriş" },
    ...extra,
  };
}

describe("comparisonSlug", () => {
  it("is order-independent and sorted", () => {
    expect(comparisonSlug("beta", "acme")).toBe("acme-vs-beta");
    expect(comparisonSlug("acme", "beta")).toBe("acme-vs-beta");
  });
});

describe("comparison registry", () => {
  it("is empty (and valid) when the folder does not exist", () => {
    expect(errors()).toEqual([]);
    const s = createContentStore({ root: fx.root, now, includeDrafts: false });
    expect(s.getComparisons()).toEqual([]);
    expect(s.getComparison("acme-vs-beta")).toBeNull();
  });

  it("loads company and model pairs, sorted by id", () => {
    fx.write("entities/comparisons/acme-vs-beta.json", comparison("acme-vs-beta", "companies", ["beta", "acme"]));
    fx.write(
      "entities/comparisons/acme-one-vs-beta-one.json",
      comparison("acme-one-vs-beta-one", "models", ["acme-one", "beta-one"], {
        title: { en: "Acme One vs Beta One", tr: "Acme One ile Beta One" },
      }),
    );
    expect(errors()).toEqual([]);
    const s = createContentStore({ root: fx.root, now, includeDrafts: false });
    expect(s.getComparisons().map((c) => c.id)).toEqual(["acme-one-vs-beta-one", "acme-vs-beta"]);
    expect(s.getComparison("acme-vs-beta")!.items).toEqual(["beta", "acme"]);
  });

  it("uses entity slugs (not ids) for the canonical id", () => {
    fx.write("entities/companies/acme.json", company("acme", { slug: "acme-labs" }));
    fx.write("entities/comparisons/acme-vs-beta.json", comparison("acme-vs-beta", "companies", ["acme", "beta"]));
    expect(has(errors(), /acme-vs-beta\.json$/, "id", /canonical pair slug `acme-labs-vs-beta`/)).toBe(true);
  });

  it("rejects non-canonical order, unknown references, wrong kind and identical items", () => {
    fx.write("entities/comparisons/beta-vs-acme.json", comparison("beta-vs-acme", "companies", ["acme", "beta"]));
    fx.write("entities/comparisons/acme-vs-nope.json", comparison("acme-vs-nope", "companies", ["acme", "nope"]));
    fx.write("entities/comparisons/acme-vs-acme-one.json", comparison("acme-vs-acme-one", "models", ["acme", "acme-one"]));
    fx.write("entities/comparisons/acme-vs-acme.json", comparison("acme-vs-acme", "companies", ["acme", "acme"]));
    const list = errors();
    expect(has(list, /beta-vs-acme\.json$/, "id", /canonical pair slug `acme-vs-beta`/)).toBe(true);
    expect(has(list, /acme-vs-nope\.json$/, "items.1", /unknown company `nope`/)).toBe(true);
    expect(has(list, /acme-vs-acme-one\.json$/, "items.0", /unknown model `acme`/)).toBe(true);
    expect(has(list, /acme-vs-acme\.json$/, "items", /two different entities/)).toBe(true);
    expect(() => createContentStore({ root: fx.root, now })).toThrow(/Content validation failed/);
  });

  it("rejects a pair whose model was invalid", () => {
    fx.write("entities/models/ghost.json", model("ghost", "no-such-company"));
    fx.write("entities/comparisons/acme-one-vs-ghost.json", comparison("acme-one-vs-ghost", "models", ["acme-one", "ghost"]));
    expect(has(errors(), /acme-one-vs-ghost\.json$/, "items.1", /unknown model `ghost`/)).toBe(true);
  });
});
