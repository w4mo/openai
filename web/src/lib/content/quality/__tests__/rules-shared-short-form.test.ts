import { describe, expect, it } from "vitest";
import type { Model } from "../../schemas";
import { EN_BODY, acme, acmeOne, beta, betaMini, makePost, run } from "./helpers";

/*
 * Several models can share the short form derived from the last word of their names
 * ("GPT-6 Astra", "GPT-6.2 Astra", "GPT-6.3 Astra" -> "Astra"). A bare "Astra" must be resolved from the
 * post's frontmatter `models`, never from the order the entity files happen to load in.
 */

const model = (id: string, name: string, input: number, output: number, extra: Partial<Model> = {}): Model => ({
  id,
  slug: id,
  name,
  aliases: [],
  companyId: "acme",
  status: "current",
  modalities: ["text"],
  pricing: { inputPerMTok: input, outputPerMTok: output, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://acme.test/pricing" },
  priceHistory: [],
  summary: { en: `${name} fixture.`, tr: `${name} test modeli.` },
  ...extra,
});

const astra6 = model("acme-6-astra", "Acme-6 Astra", 10, 50);
const astra62 = model("acme-6-2-astra", "Acme-6.2 Astra", 9, 45);
const astra63 = model("acme-6-3-astra", "Acme-6.3 Astra", 8, 40);

const PRICE = "price-contradiction";
const contradictions = (issues: { ruleId: string; message: string }[]) => issues.filter((i) => i.ruleId === `sourcing/${PRICE}`);

/** Runs one English post that adds `para` after the lead, with the given entity models (in this order) and frontmatter models. */
function check(para: string, models: Model[], listed: string[]) {
  const body = EN_BODY.replace("## A worked example", `## A worked example\n\n${para}\n`);
  const post = makePost({ lang: "en", body, models: ["acme-one", "beta-mini", ...listed] });
  return contradictions(run([post], {}, { companies: [acme, beta], models: [acmeOne, betaMini, ...models] }));
}

/** Every permutation of `xs`: resolution must not depend on file order. */
function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

describe("shared short forms: price contradictions", () => {
  it("two models share the last word, one is listed: the bare word means the listed one (any file order)", () => {
    for (const order of permutations([astra6, astra63])) {
      expect(check("Astra costs $8 / $40 per million tokens.", order, ["acme-6-3-astra"])).toEqual([]);
      expect(check("Astra costs $10 / $50 per million tokens.", order, ["acme-6-astra"])).toEqual([]);
    }
  });

  it("three models share the last word, one is listed: the bare word means the listed one (any file order)", () => {
    for (const order of permutations([astra6, astra62, astra63])) {
      expect(check("Astra costs $8 / $40 per million tokens.", order, ["acme-6-3-astra"])).toEqual([]);
      expect(check("Astra costs $9 / $45 per million tokens.", order, ["acme-6-2-astra"])).toEqual([]);
      expect(check("Astra costs $10 / $50 per million tokens.", order, ["acme-6-astra"])).toEqual([]);
    }
  });

  it("a real contradiction on the bare word is still caught and names the listed model", () => {
    for (const order of permutations([astra6, astra62, astra63])) {
      const found = check("Astra costs $7 / $40 per million tokens.", order, ["acme-6-3-astra"]);
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"Acme-6\.3 Astra"/);
      expect(found[0]!.message).toMatch(/acme-6-3-astra\.json/);
      // The price of an unlisted Astra is not accepted for the listed one.
      expect(check("Astra costs $10 / $50 per million tokens.", order, ["acme-6-3-astra"])).toHaveLength(1);
      // Single prices too.
      expect(check("Astra input is $9 per million input tokens.", order, ["acme-6-3-astra"])).toHaveLength(1);
      expect(check("Astra input is $8 per million input tokens.", order, ["acme-6-3-astra"])).toEqual([]);
    }
  });

  it("several listed models share the word: any of them matching is fine; none matching names the candidates", () => {
    for (const order of permutations([astra6, astra62, astra63])) {
      const listed = ["acme-6-astra", "acme-6-3-astra"];
      expect(check("Astra costs $8 / $40 per million tokens.", order, listed)).toEqual([]);
      expect(check("Astra costs $10 / $50 per million tokens.", order, listed)).toEqual([]);
      // $9 / $45 belongs to the unlisted Acme-6.2 Astra only.
      const found = check("Astra costs $9 / $45 per million tokens.", order, listed);
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/Acme-6 Astra/);
      expect(found[0]!.message).toMatch(/Acme-6\.3 Astra/);
      expect(found[0]!.message).not.toMatch(/Acme-6\.2 Astra/);
      expect(check("Astra costs $1 / $2 per million tokens.", order, listed)).toHaveLength(1);
    }
  });

  it("no listed model has the word: the bare word is ambiguous and is not checked", () => {
    for (const order of permutations([astra6, astra62, astra63])) {
      expect(check("Astra costs $1 / $2 per million tokens.", order, [])).toEqual([]);
      expect(check("Astra input is $3 per million input tokens.", order, [])).toEqual([]);
    }
  });

  it("an ambiguous bare word still scopes its price: it is not handed to another model in the sentence", () => {
    const found = check("Beta Mini is $0.10 / $0.50, and Astra costs $1 / $2 per million tokens.", [astra6, astra63], []);
    expect(found).toEqual([]);
  });

  it("full names are checked exactly as before, listed or not", () => {
    for (const order of permutations([astra6, astra62, astra63])) {
      expect(check("Acme-6 Astra costs $8 / $40 per million tokens.", order, [])).toHaveLength(1);
      expect(check("Acme-6 Astra costs $8 / $40 per million tokens.", order, ["acme-6-3-astra"])).toHaveLength(1);
      expect(check("Acme-6.3 Astra costs $8 / $40 per million tokens.", order, ["acme-6-astra"])).toEqual([]);
    }
  });

  it("an explicit alias still resolves to its model, even when it equals another model's short form", () => {
    const aliased = { ...astra62, aliases: ["Astra"] };
    for (const order of permutations([astra6, aliased, astra63])) {
      expect(check("Astra costs $9 / $45 per million tokens.", order, [])).toEqual([]);
      expect(check("Astra costs $9 / $45 per million tokens.", order, ["acme-6-3-astra"])).toEqual([]);
      const found = check("Astra costs $8 / $40 per million tokens.", order, ["acme-6-3-astra"]);
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"Acme-6\.2 Astra"/);
    }
  });

  it("a short form owned by one model only behaves as before", () => {
    const solo = model("acme-6-terra", "Acme-6 Terra", 4, 16);
    expect(check("Terra costs $4 / $16 per million tokens.", [solo, astra63], [])).toEqual([]);
    expect(check("Terra costs $5 / $16 per million tokens.", [solo, astra63], [])).toHaveLength(1);
  });

  it("table rows use the same resolution", () => {
    const row = (price: string) => EN_BODY.replace("| Acme One cached | n/a | 400K |", `| Acme One cached | n/a | 400K |\n| Astra | ${price} | 400K |`);
    const runRow = (price: string, order: Model[], listed: string[]) =>
      contradictions(run([makePost({ lang: "en", body: row(price), models: ["acme-one", "beta-mini", ...listed] })], {}, { models: [acmeOne, betaMini, ...order] }));
    for (const order of permutations([astra6, astra62, astra63])) {
      expect(runRow("$8 / $40", order, ["acme-6-3-astra"])).toEqual([]);
      expect(runRow("$7 / $40", order, ["acme-6-3-astra"])).toHaveLength(1);
      expect(runRow("$1 / $2", order, [])).toEqual([]);
    }
  });
});

describe("shared short forms: other rules that read entity mentions", () => {
  it("comparison tables: an ambiguous bare word is not counted as a tracked entity", () => {
    const table = "| Model | Context |\n| --- | --- |\n| Astra | 400K |\n| Terra | 128K |";
    const body = EN_BODY.split("## What the pages list")[0]! + `## What the pages list\n\nBoth rows below.\n\n${table}\n`;
    const terra = model("acme-6-terra", "Acme-6 Terra", 4, 16);
    const go = (listed: string[]) =>
      run([makePost({ lang: "en", type: "comparison", body, models: ["acme-one", "beta-mini", ...listed] })], {}, { models: [acmeOne, betaMini, astra6, astra63, terra] }).some(
        (i) => i.ruleId === "originality/comparison-table",
      );
    // Astra is ambiguous without a listed Astra, so the table covers only Terra.
    expect(go([])).toBe(true);
    // With one Astra listed, the table covers two entities.
    expect(go(["acme-6-3-astra"])).toBe(false);
  });

  it("misleading anchors: a bare shared word resolves through the post's models", () => {
    const other = model("zeta-astra", "Zeta Astra", 1, 2, { companyId: "beta" });
    const body = EN_BODY.replace("## A worked example", "## A worked example\n\nSee [Astra's pricing page](/pricing/) for the list.\n");
    const go = (listed: string[], order: Model[]) =>
      run([makePost({ lang: "en", body, models: ["acme-one", "beta-mini", ...listed] })], {}, { models: [acmeOne, betaMini, ...order] }).find(
        (i) => i.ruleId === "links/misleading-anchor",
      );
    for (const order of permutations([astra63, other])) {
      expect(go(["acme-6-3-astra"], order)?.message).toMatch(/as Acme's own page/);
      expect(go(["zeta-astra"], order)?.message).toMatch(/as Beta Labs's own page/);
      expect(go([], order)).toBeUndefined();
    }
  });
});
