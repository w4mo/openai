import { describe, expect, it } from "vitest";
import { analyzeMdx } from "../../mdx-safety";
import { compileMdx } from "../../mdx";
import type { Company, Model } from "../../schemas";
import {
  checkFigureUses,
  pricePoints,
  priceLineEnd,
  resolveFigure,
  resolveLifespanBars,
  resolveReleaseTimeline,
  type FigureCheckContext,
} from "../data";
import { parseDataTable, parseDateCell, parseFigureProps, parseNumberCell } from "../spec";

const company = (id: string, name: string): Company =>
  ({ id, slug: id, name, aliases: [], tagline: { en: "x", tr: "x" }, description: { en: "x", tr: "x" }, website: `https://${id}.test` }) as Company;

const model = (id: string, o: Partial<Model> = {}): Model =>
  ({
    id,
    slug: id,
    name: id.toUpperCase(),
    aliases: [],
    companyId: "acme",
    status: "current",
    modalities: ["text"],
    priceHistory: [],
    summary: { en: "x", tr: "x" },
    ...o,
  }) as Model;

const price = (input: number, output: number, asOf = "2026-12-20") => ({ inputPerMTok: input, outputPerMTok: output, currency: "USD" as const, asOf, sourceUrl: "https://acme.test/p" });

const models: Model[] = [
  model("a-big", { pricing: price(10, 50), contextWindowTokens: 1_000_000, releaseDate: "2026-01-10", modalities: ["text", "image"] }),
  model("a-small", { pricing: price(0.1, 0.5), contextWindowTokens: 128_000, releaseDate: "2025-06-01" }),
  model("a-old", {
    status: "retired",
    releaseDate: "2023-03-01",
    retirementDate: "2025-01-01",
    priceHistory: [
      { date: "2023-03-01", inputPerMTok: 2, outputPerMTok: 2, sourceUrl: "https://acme.test/1" },
      { date: "2024-01-25", inputPerMTok: 0.5, outputPerMTok: 1.5, sourceUrl: "https://acme.test/2" },
    ],
  }),
  model("a-flat", { pricing: price(1, 2), priceHistory: [{ date: "2026-01-01", inputPerMTok: 1, outputPerMTok: 2, sourceUrl: "https://acme.test/3" }] }),
  model("b-one", { companyId: "beta", pricing: price(1, 4), contextWindowTokens: 128_000, releaseDate: "2026-02-01" }),
];

const ctx: FigureCheckContext = {
  models,
  modelById: new Map(models.map((m) => [m.id, m])),
  companyById: new Map([company("acme", "Acme"), company("beta", "Beta")].map((c) => [c.id, c])),
  today: "2026-12-22",
  lang: "en",
  sourceUrls: ["https://acme.test/pricing"],
};

const errorsOf = (name: string, props: Record<string, string>, table?: string[][]) => {
  const r = resolveFigure({ name: name as never, props, table }, ctx);
  return r.ok ? [] : r.errors;
};

describe("figure props (strings only, strict, readable errors)", () => {
  it("parses id lists and applies defaults", () => {
    const r = parseFigureProps("PriceBars", { models: "a-big, a-small" });
    expect(r).toEqual({ ok: true, props: { models: ["a-big", "a-small"], measure: "both", sort: "desc" } });
  });
  it("rejects unknown props, too few ids, bad ids and duplicates", () => {
    const r = parseFigureProps("PriceBars", { models: "a-big", colour: "red" });
    expect(r.ok).toBe(false);
    const msg = !r.ok ? r.errors.join(" | ") : "";
    expect(msg).toMatch(/at least 2 model ids/);
    expect(msg).toMatch(/unknown prop `colour` \(allowed: models, measure, sort, caption\)/);
    expect(!parseFigureProps("ContextScale", { models: "A_B,a-big" }).ok).toBe(true);
    expect(!parseFigureProps("ContextScale", { models: "a-big,a-big" }).ok).toBe(true);
  });
  it("requires caption, source and unit on data figures", () => {
    const r = parseFigureProps("BarChart", {});
    expect(!r.ok && r.errors).toEqual(expect.arrayContaining(["`caption` is required", "`unit` is required"]));
    expect(!parseFigureProps("BarChart", { caption: "A caption here", unit: "usd", source: "http://x.test/a" }).ok).toBe(true);
  });
  it("ReleaseTimeline takes exactly one of company, companies, models", () => {
    expect(parseFigureProps("ReleaseTimeline", { company: "acme" }).ok).toBe(true);
    expect(parseFigureProps("ReleaseTimeline", { company: "acme", models: "a-big,a-small" }).ok).toBe(false);
    expect(parseFigureProps("ReleaseTimeline", {}).ok).toBe(false);
  });
});

describe("author numbers and dates, per language", () => {
  it("reads English and Turkish numbers with their unit signs", () => {
    expect(parseNumberCell("$2.50", "en", "usd-per-mtok")).toEqual({ value: 2.5, decimals: 2 });
    expect(parseNumberCell("2,50 $", "tr", "usd-per-mtok")).toEqual({ value: 2.5, decimals: 2 });
    expect(parseNumberCell("1,048,576", "en", "tokens")).toEqual({ value: 1048576, decimals: 0 });
    expect(parseNumberCell("1.048.576", "tr", "tokens")).toEqual({ value: 1048576, decimals: 0 });
    expect(parseNumberCell("%45,2", "tr", "percent")).toEqual({ value: 45.2, decimals: 1 });
    expect(parseNumberCell("8×", "en", "ratio")).toEqual({ value: 8, decimals: 0 });
    expect(parseNumberCell("1M", "en", "tokens")).toEqual({ value: 1e6, decimals: 0 });
    expect(parseNumberCell("—", "en", "score")).toBeNull();
  });
  it("rejects a sign that contradicts the unit, and the other language's separators", () => {
    expect(parseNumberCell("45%", "en", "score")).toMatchObject({ error: expect.stringMatching(/% sign/) });
    expect(parseNumberCell("$3", "en", "percent")).toMatchObject({ error: expect.stringMatching(/currency/) });
    expect(parseNumberCell("2,5", "en", "score")).toMatchObject({ error: expect.stringMatching(/English way/) });
    expect(parseNumberCell("$2 / $10", "en", "usd")).toMatchObject({ error: expect.any(String) });
  });
  it("reads dates in prose form (EN/TR) and ISO, and rejects impossible dates", () => {
    expect(parseDateCell("13 June 2023", "en")).toEqual({ iso: "2023-06-13" });
    expect(parseDateCell("June 13, 2023", "en")).toEqual({ iso: "2023-06-13" });
    expect(parseDateCell("13 Haziran 2023", "tr")).toEqual({ iso: "2023-06-13" });
    expect(parseDateCell("Ağustos 2024", "tr")).toEqual({ iso: "2024-08-01" });
    expect(parseDateCell("2025", "en")).toEqual({ iso: "2025-01-01" });
    expect(parseDateCell("31 Feb 2024", "en")).toHaveProperty("error");
  });
  it("validates table shape per figure", () => {
    const head = ["Model", "Score"];
    expect(parseDataTable("BarChart", [head, ["A", "71.2"]], "en", "score").ok).toBe(false); // one row
    expect(parseDataTable("BarChart", [head, ["A", "1"], ["B", "1"]], "en", "score").ok).toBe(false); // no variation
    expect(parseDataTable("BarChart", [head, ["A", "-1"], ["B", "2"]], "en", "score").ok).toBe(false); // negative
    expect(parseDataTable("BarChart", [head, ["A", ""], ["B", "2"]], "en", "score").ok).toBe(false); // empty
    expect(parseDataTable("RangeChart", [head, ["A", "1"], ["B", "2"]], "en", "score").ok).toBe(false); // needs 2 value columns
    expect(parseDataTable("LineChart", [["Date", "Score"], ["2025", "1"], ["2024", "2"]], "en", "score").ok).toBe(false); // not ascending
    const ok = parseDataTable("LineChart", [["Date", "Score"], ["March 2024", "1"], ["June 2024", "—"], ["2025", "3"]], "en", "score");
    expect(ok.ok && ok.table.dates).toEqual(["2024-03-01", "2024-06-01", "2025-01-01"]);
  });
});

describe("entity figures resolve against the data or fail with a reason", () => {
  it("unknown ids and missing fields fail", () => {
    expect(errorsOf("PriceBars", { models: "a-big,nope" })).toEqual(["unknown model `nope`"]);
    expect(errorsOf("PriceBars", { models: "a-big,a-old" })[0]).toMatch(/no current price/);
    expect(errorsOf("ContextScale", { models: "a-big,a-old" })[0]).toMatch(/no `contextWindowTokens`/);
    expect(errorsOf("PriceRanges", { companies: "acme,gamma" })).toEqual(["unknown company `gamma`"]);
  });
  it("a figure with no variation fails instead of rendering", () => {
    expect(errorsOf("ContextScale", { models: "a-small,b-one" })[0]).toMatch(/same context window/);
    expect(errorsOf("PriceHistory", { models: "a-flat" })[0]).toMatch(/no recorded input price change/);
    expect(errorsOf("ModalityMatrix", { models: "a-small,b-one" })[0]).toMatch(/same inputs/);
  });
  it("sorts PriceBars by input price unless told not to", () => {
    const r = resolveFigure({ name: "PriceBars", props: { models: "a-small,a-big" } }, ctx);
    expect(r.ok && r.figure.name === "PriceBars" && r.figure.data.rows.map((x) => x.model.id)).toEqual(["a-big", "a-small"]);
    const n = resolveFigure({ name: "PriceBars", props: { models: "a-small,a-big", sort: "none" } }, ctx);
    expect(n.ok && n.figure.name === "PriceBars" && n.figure.data.rows.map((x) => x.model.id)).toEqual(["a-small", "a-big"]);
  });
  it("price points merge repeats and end at retirement or today", () => {
    expect(pricePoints(models[3]!)).toHaveLength(1);
    expect(pricePoints(models[2]!).map((p) => p.input)).toEqual([2, 0.5]);
    expect(priceLineEnd(models[2]!, "2026-12-22")).toBe("2025-01-01");
    expect(priceLineEnd(models[0]!, "2026-12-22")).toBe("2026-12-22");
  });
  it("timelines filter by year and need two dated releases", () => {
    const r = resolveReleaseTimeline({ company: "acme", from: "2025" }, ctx);
    expect(r.ok && r.data.events.map((e) => e.model.id)).toEqual(["a-small", "a-big"]);
    expect(resolveReleaseTimeline({ company: "acme", from: "2026" }, ctx).ok).toBe(false);
    const two = resolveReleaseTimeline({ companies: ["acme", "beta"] }, ctx);
    expect(two.ok && two.data.companies.map((c) => c.id)).toEqual(["acme", "beta"]);
  });
  it("lifespans mark retired, scheduled and open spans", () => {
    const r = resolveLifespanBars({ company: "acme" }, ctx);
    expect(r.ok && r.data.rows.map((x) => [x.model.id, x.kind])).toEqual([
      ["a-old", "retired"],
      ["a-small", "open"],
      ["a-big", "open"],
    ]);
  });
  it("data figures must cite a frontmatter source", () => {
    const table = [["Model", "Score"], ["A", "1"], ["B", "2"]];
    expect(errorsOf("BarChart", { caption: "A caption here", unit: "score", source: "https://acme.test/pricing" }, table)).toEqual([]);
    expect(errorsOf("BarChart", { caption: "A caption here", unit: "score", source: "https://acme.test/pricing/" }, table)).toEqual([]);
    expect(errorsOf("BarChart", { caption: "A caption here", unit: "score", source: "https://other.test/x" }, table)[0]).toMatch(/not in the frontmatter `sources`/);
    expect(errorsOf("BarChart", { caption: "A caption here", unit: "score", source: "https://acme.test/pricing https://other.test/x" }, table)).toHaveLength(1);
  });
  it("checkFigureUses reports with the component name and line", () => {
    expect(checkFigureUses([{ name: "PriceBars", line: 7, props: { models: "a-big,zzz" } }], ctx)).toEqual([{ line: 7, message: "<PriceBars>: unknown model `zzz`" }]);
  });
});

describe("MDX safety gate and compiler", () => {
  it("accepts figures with plain string props and records them", () => {
    const a = analyzeMdx('Text.\n\n<PriceBars models="a-big,a-small" />\n');
    expect(a.issues).toEqual([]);
    expect(a.figures).toEqual([{ name: "PriceBars", line: 3, props: { models: "a-big,a-small" }, table: undefined }]);
    expect(a.componentsUsed).toEqual(["PriceBars"]);
  });
  it("rejects expressions, unknown props, children on entity figures and inline use", () => {
    const msgs = (body: string) => analyzeMdx(body).issues.map((i) => i.message).join(" | ");
    expect(msgs('<PriceBars models={["a","b"]} />')).toMatch(/must be a plain string/);
    expect(msgs('<PriceBars models="a-big,a-small" onClick="x" />')).toMatch(/unknown prop `onClick`/);
    expect(msgs('<PriceBars models="a-big,a-small">\n\ntext\n\n</PriceBars>')).toMatch(/takes no content/);
    expect(msgs('Price <PriceBars models="a-big,a-small" /> inline.')).toMatch(/own line/);
    expect(msgs('<ContextScale models="a,b" data="[[1]]" />')).toMatch(/unknown prop `data`/);
  });
  it("data figures must wrap exactly one table", () => {
    const head = '<BarChart caption="A caption here" unit="score" source="https://acme.test/pricing">';
    expect(analyzeMdx(`${head}\n\nJust text.\n\n</BarChart>`).issues[0]?.message).toMatch(/exactly one Markdown table/);
    const ok = analyzeMdx(`${head}\n\n| Model | Score |\n| --- | ---: |\n| A | 1 |\n| B | **2** |\n\n</BarChart>`);
    expect(ok.issues).toEqual([]);
    expect(ok.figures[0]!.table).toEqual([["Model", "Score"], ["A", "1"], ["B", "2"]]);
  });
  it("the compiler hands the table to the figure as data and keeps the table as its children", async () => {
    const body = '<BarChart caption="A caption here" unit="score" source="https://acme.test/pricing">\n\n| Model | Score |\n| --- | ---: |\n| A | 1 |\n| B | 2 |\n\n</BarChart>\n';
    const Content = await compileMdx(body, "en");
    let seen: Record<string, unknown> | null = null;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const html = renderToStaticMarkup(
      createElement(Content, {
        components: {
          BarChart: (p: Record<string, unknown>) => {
            seen = p;
            return createElement("figure", null, p.children as never);
          },
        },
      }),
    );
    expect(JSON.parse(String(seen!.data))).toEqual([["Model", "Score"], ["A", "1"], ["B", "2"]]);
    expect(html).toMatch(/<table>/);
  });
});
