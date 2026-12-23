import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { releaseTimeline, priceChanges } from "@/components/model-list";
import { HUB_RESERVED_IDS, hubSections } from "../hubs";
import { readContent, validateContent, type ContentIssue } from "../repository";
import { createContentStore } from "../store";
import { runQualityGate } from "../quality";
import { createFixture, model, now, writePair, type Fixture } from "./fixtures";

let fx: Fixture;
beforeEach(() => {
  fx = createFixture();
});
afterEach(() => fx.cleanup());

function hubFrontmatter(overrides: Record<string, unknown> = {}) {
  return {
    lang: "en",
    company: "acme",
    updatedAt: "2026-12-20",
    description: "Acme in brief: what it offers, its models and prices, and recent changes, from its own pages.",
    summary: ["Acme makes the Acme models.", "Its API is billed per token."],
    sources: [
      { title: "Acme about", url: "https://acme.test/about", retrievedAt: "2026-12-20" },
      { title: "Acme pricing", url: "https://acme.test/pricing", retrievedAt: "2026-12-20" },
    ],
    ...overrides,
  };
}

const BODY =
  "Acme is a company that builds models.\n\n## What Acme offers\n\nIt offers acme-one through an API.\n\n## How pricing works\n\nPrices are per token, see the [ACME page](/acme/) and the [models](/models/).\n";

const hubFile = (fm: Record<string, unknown>, body = BODY) => `---\n${stringify(fm)}---\n\n${body}`;
const writeHub = (lang: string, id: string, overrides: Record<string, unknown> = {}, body = BODY) =>
  fx.write(`hubs/${lang}/${id}.mdx`, hubFile(hubFrontmatter({ lang, company: id, ...overrides }), body));

const validate = () => validateContent({ root: fx.root, now, quality: false });
const errors = () => validate().filter((i) => i.severity === "error");
const has = (list: ContentIssue[], file: RegExp, field: string | undefined, message: RegExp) =>
  list.some((i) => file.test(i.file) && i.field === field && message.test(i.message));

describe("hub loader", () => {
  it("loads a valid hub with its sections, word count and NFC text", () => {
    writeHub("en", "acme", { summary: ["Acmé decomposed text here.", "Second point of the summary."] });
    expect(validate()).toEqual([]);
    const store = createContentStore({ root: fx.root, now, includeDrafts: false });
    const hub = store.getHub("en", "acme")!;
    expect(hub).not.toBeNull();
    expect(hub.sections).toEqual([
      { id: "what-acme-offers", text: "What Acme offers" },
      { id: "how-pricing-works", text: "How pricing works" },
    ]);
    expect(hub.wordCount).toBeGreaterThan(10);
    expect(hub.summary[0]).toBe("Acmé decomposed text here.".normalize("NFC"));
  });

  it("is optional: a company without a hub and a one-language hub return null where absent", () => {
    writeHub("en", "acme");
    const store = createContentStore({ root: fx.root, now, includeDrafts: false });
    expect(store.getHub("en", "acme")).not.toBeNull();
    expect(store.getHub("tr", "acme")).toBeNull();
    expect(store.getHub("en", "beta")).toBeNull();
  });

  it("hides draft hubs unless drafts are included", () => {
    writeHub("en", "acme", { draft: true });
    expect(createContentStore({ root: fx.root, now, includeDrafts: false }).getHub("en", "acme")).toBeNull();
    expect(createContentStore({ root: fx.root, now, includeDrafts: true }).getHub("en", "acme")).not.toBeNull();
  });

  it("links entities automatically with the company page as self", () => {
    writeHub("en", "acme");
    const store = createContentStore({ root: fx.root, now, includeDrafts: false });
    const options = store.getHubEntityLinkOptions(store.getHub("en", "acme")!);
    expect(options.selfPath).toBe("/acme/");
    expect(options.frontmatter.has("company:acme")).toBe(true);
    expect(options.frontmatter.has("model:acme-one")).toBe(true);
  });
});

describe("hub validation failures", () => {
  it("reports schema errors (too few sources, future date, unknown key)", () => {
    writeHub("en", "acme", { sources: [{ title: "One", url: "https://acme.test/a", retrievedAt: "2026-12-20" }], updatedAt: "2027-02-01", extra: 1 });
    const errs = errors();
    expect(has(errs, /hubs\/en\/acme\.mdx$/, "sources", /at least 2 sources/)).toBe(true);
    expect(has(errs, /hubs\/en\/acme\.mdx$/, "updatedAt", /future/)).toBe(true);
    expect(errs.some((i) => /hubs\/en\/acme\.mdx$/.test(i.file) && /extra/.test(i.message))).toBe(true);
  });

  it("reports an unknown company, a file name mismatch and a language folder mismatch", () => {
    fx.write("hubs/en/nobody.mdx", hubFile(hubFrontmatter({ company: "nobody" })));
    fx.write("hubs/en/beta.mdx", hubFile(hubFrontmatter({ company: "acme" })));
    fx.write("hubs/tr/acme.mdx", hubFile(hubFrontmatter({ lang: "en" })));
    const errs = errors();
    expect(has(errs, /hubs\/en\/nobody\.mdx$/, "company", /unknown company `nobody`/)).toBe(true);
    expect(has(errs, /hubs\/en\/beta\.mdx$/, "company", /must equal the file name/)).toBe(true);
    expect(has(errs, /hubs\/tr\/acme\.mdx$/, "lang", /hubs\/tr\//)).toBe(true);
  });

  it("applies the MDX safety rules", () => {
    writeHub("en", "acme", {}, `import x from "y"\n\n${BODY}`);
    expect(has(errors(), /hubs\/en\/acme\.mdx$/, "body", /`import`\/`export`/)).toBe(true);
  });

  it("rejects a heading whose id the company page already uses", () => {
    writeHub("en", "acme", {}, `${BODY}\n## Models\n\nText.\n`);
    expect(has(errors(), /hubs\/en\/acme\.mdx$/, "body", /id `models`, which the company page already uses/)).toBe(true);
    expect(HUB_RESERVED_IDS).toContain("models");
  });

  it("validates internal links, with file line numbers", () => {
    writeHub("en", "acme", {}, `${BODY}\nSee [nothing](/blog/no-such-post/).\n`);
    const issue = errors().find((i) => /hubs\/en\/acme\.mdx$/.test(i.file) && /broken internal link/.test(i.message));
    expect(issue?.line).toBeGreaterThan(10);
  });

  it("reports unexpected entries under hubs/", () => {
    fx.write("hubs/de/acme.mdx", "x");
    fx.write("hubs/en/notes.md", "x");
    const errs = errors();
    expect(has(errs, /hubs\/de$/, undefined, /unexpected entry/)).toBe(true);
    expect(has(errs, /notes\.md$/, undefined, /unexpected entry/)).toBe(true);
  });
});

describe("hub quality gate (adapted rules)", () => {
  const gate = (minWords = 5) =>
    runQualityGate(readContent({ root: fx.root, now }), { now, config: { hubs: { minWords } } }).issues.filter((i) => /hubs\//.test(i.file));

  it("enforces the hub minimum length with hub wording", () => {
    writeHub("en", "acme");
    const issue = gate(400).find((i) => i.ruleId === "structure/word-count-min");
    expect(issue?.message).toMatch(/a hub overview needs at least 400/);
  });

  it("does not apply originality or title/slug rules", () => {
    writeHub("en", "acme");
    const ids = gate().map((i) => i.ruleId);
    expect(ids.some((id) => id.startsWith("originality/"))).toBe(false);
    expect(ids.some((id) => /^meta\/(title|slug|seo-title)/.test(id))).toBe(false);
  });

  it("checks prices against entity data", () => {
    fx.write("entities/models/acme-one.json", model("acme-one", "acme", {
      pricing: { inputPerMTok: 1, outputPerMTok: 2, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://acme.test/pricing" },
    }));
    writeHub("en", "acme", {}, `${BODY}\nThe acme-one model costs $5 / $9 per million input / output tokens.\n`);
    expect(gate().some((i) => i.ruleId === "sourcing/price-contradiction")).toBe(true);
  });

  it("flags a hub that repeats a post", () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    writePair(fx, "copy", null, { companies: ["acme"], models: [] });
    fx.write("posts/en/copy.mdx", fx_post(words));
    writeHub("en", "acme", {}, `${words}\n\n## One\n\n${words}\n\n## Two\n\nSee [models](/models/) and [pricing](/pricing/).\n`);
    expect(gate().some((i) => i.ruleId === "duplication/near-duplicate")).toBe(true);
  });
});

function fx_post(words: string) {
  return `---\n${stringify({
    title: "A sample title for testing",
    description: "A description that is long enough to pass the fifty character minimum rule.",
    lang: "en",
    translationKey: "copy",
    type: "analysis",
    publishedAt: "2026-12-01",
    updatedAt: "2026-12-02",
    companies: ["acme"],
    topics: ["pricing"],
    summary: ["First point.", "Second point."],
    sources: [
      { title: "Source one", url: "https://one.test/a", retrievedAt: "2026-12-01" },
      { title: "Source two", url: "https://two.test/b", retrievedAt: "2026-12-01" },
    ],
  })}---\n\n${words}\n\n## One\n\n${words}\n\n## Two\n\nText.\n`;
}

describe("hub data sections", () => {
  const m = (id: string, o: Record<string, unknown>) => ({ ...model(id, "acme", o), aliases: [], priceHistory: [], ...o }) as never;

  it("release timeline: dated models only, newest first", () => {
    const list = releaseTimeline([m("a", { releaseDate: "2026-01-01" }), m("b", {}), m("c", { releaseDate: "2026-06-01" })]);
    expect(list.map((x: { id: string }) => x.id)).toEqual(["c", "a"]);
    expect(releaseTimeline([m("b", {})])).toEqual([]);
  });

  it("price changes: every history entry, newest first; empty without history", () => {
    const h = (date: string) => ({ date, inputPerMTok: 1, outputPerMTok: 2, sourceUrl: "https://acme.test/p" });
    const list = priceChanges([m("a", { priceHistory: [h("2026-01-01"), h("2026-05-01")] }), m("b", { priceHistory: [h("2026-03-01")] })]);
    expect(list.map((x) => `${x.model.id}@${x.date}`)).toEqual(["a@2026-05-01", "b@2026-03-01", "a@2026-01-01"]);
    expect(priceChanges([m("a", {})])).toEqual([]);
  });

  it("hubSections uses the renderer's slugger (duplicates and Turkish text)", () => {
    expect(hubSections("Lead.\n\n## Fiyatlandırma nasıl işler?\n\nA.\n\n## Recent\n\nB.\n\n## Recent\n\nC.\n").map((s) => s.id)).toEqual([
      "fiyatlandırma-nasıl-işler",
      "recent",
      "recent-1",
    ]);
  });
});
