import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  resolveContextScale,
  resolveLifespanBars,
  resolveModalityMatrix,
  resolvePriceBars,
  resolvePriceHistory,
  resolvePriceRanges,
  resolveReleaseTimeline,
  type EntityContext,
} from "@/lib/content/figures/data";
import { parseDataTable } from "@/lib/content/figures/spec";
import type { Company, Model } from "@/lib/content/schemas";
import type { Lang } from "@/lib/i18n";
import {
  ContextScaleFigure,
  DataFigure,
  LifespanFigure,
  LineupFigure,
  ModalityMatrixFigure,
  PositionFigure,
  PriceBarsFigure,
  PriceHistoryFigure,
  PriceRangesFigure,
  PricingOverviewFigure,
  ReleaseTimelineFigure,
} from "../figures";

/**
 * Budgets per figure, at the largest size each figure accepts (10 models, 40 events, 70 models on
 * the pricing page): the drawing (figure markup without its data table) under 15 KB, and the whole
 * figure, data table included, under 30 KB (uncompressed HTML; the export is served gzipped).
 */
const BUDGET = 15 * 1024;
const TOTAL_BUDGET = 30 * 1024;

const companies: Company[] = Array.from({ length: 10 }, (_, i) => ({
  id: `lab-${i}`,
  slug: `lab-${i}`,
  name: i === 0 ? "Google DeepMind" : `Lab ${i}`,
  aliases: [],
  tagline: { en: "x", tr: "x" },
  description: { en: "x", tr: "x" },
  website: `https://lab${i}.test`,
}));

/** 70 current models over 10 labs with long names, prices from $0.07 to $10, and price histories. */
const models: Model[] = Array.from({ length: 70 }, (_, i) => {
  const lab = i % 10;
  const p = Number((0.07 * 1.1 ** i).toFixed(3));
  const month = String(1 + (i % 12)).padStart(2, "0");
  return {
    id: `model-${i}`,
    slug: `model-${i}`,
    name: i % 7 === 0 ? `Gemini ${i % 10}.5 Flash-Lite` : `Model ${i} Pro`, // the longest real names are this long
    aliases: [],
    companyId: `lab-${lab}`,
    status: i % 9 === 0 ? "retired" : "current",
    releaseDate: `${2023 + Math.floor(i / 20)}-${month}-${String(1 + (i % 27)).padStart(2, "0")}`,
    retirementDate: i % 9 === 0 ? "2026-06-01" : undefined,
    contextWindowTokens: 8192 * (1 + (i % 9)) ** 3,
    modalities: i % 3 === 0 ? ["text", "image", "audio"] : ["text"],
    pricing: i % 9 === 0 ? undefined : { inputPerMTok: p, outputPerMTok: p * 5, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://lab.test/p" },
    priceHistory: Array.from({ length: 6 }, (_, k) => ({
      date: `${2023 + Math.floor(k / 2)}-${k % 2 ? "07" : "01"}-15`,
      inputPerMTok: p * (6 - k),
      outputPerMTok: p * 5 * (6 - k),
      sourceUrl: "https://lab.test/p",
    })),
    summary: { en: "x", tr: "x" },
  } as Model;
});

const ctx: EntityContext = {
  models,
  modelById: new Map(models.map((m) => [m.id, m])),
  companyById: new Map(companies.map((c) => [c.id, c])),
  today: "2026-12-22",
};

const ok = <T>(r: { ok: true; data: T } | { ok: false; errors: string[] }): T => {
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.data;
};
const ids = (n: number, from = 1) => models.filter((m) => m.pricing).slice(from, from + n).map((m) => m.id);

function figures(lang: Lang): [string, ReactElement][] {
  const priced = models.filter((m) => m.pricing && m.status === "current");
  const table = (rows: number) => [["Model", "Score", "Other"], ...Array.from({ length: rows }, (_, i) => [`Benchmark model ${i} (Lab)`, `${50 + i}.5`, `${40 + i}.25`])];
  const dates = [["Date", "Score"], ...Array.from({ length: 60 }, (_, i) => [`${2021 + Math.floor(i / 12)}-${String(1 + (i % 12)).padStart(2, "0")}`, `${10 + i}`])];
  const bar = parseDataTable("BarChart", table(15), "en", "score");
  const line = parseDataTable("LineChart", dates, "en", "score");
  if (!bar.ok || !line.ok) throw new Error("fixture tables");
  const src = [{ href: "https://lab.test/benchmarks", title: "Benchmarks" }];
  return [
    ["PriceBars", createElement(PriceBarsFigure, { lang, data: ok(resolvePriceBars({ models: ids(10), measure: "both", sort: "desc" }, ctx)) })],
    ["PriceHistory", createElement(PriceHistoryFigure, { lang, data: ok(resolvePriceHistory({ models: ids(6), measure: "input" }, ctx)) })],
    ["PriceHistory x2", createElement(PriceHistoryFigure, { lang, data: ok(resolvePriceHistory({ models: ids(2), measure: "input" }, ctx)) })],
    ["PriceRanges", createElement(PriceRangesFigure, { lang, data: ok(resolvePriceRanges({ companies: companies.map((c) => c.id), measure: "input" }, ctx)) })],
    ["PriceRanges both", createElement(PriceRangesFigure, { lang, data: ok(resolvePriceRanges({ companies: ["lab-0", "lab-1"], measure: "input" }, ctx)), both: true })],
    ["ContextScale", createElement(ContextScaleFigure, { lang, data: ok(resolveContextScale({ models: ids(10), sort: "desc" }, ctx)) })],
    ["ReleaseTimeline", createElement(ReleaseTimelineFigure, { lang, data: ok(resolveReleaseTimeline({ models: models.slice(0, 40).filter((m) => ["lab-0", "lab-1"].includes(m.companyId)).map((m) => m.id) }, ctx)) })],
    ["ReleaseTimeline 40", createElement(ReleaseTimelineFigure, { lang, data: ok(resolveReleaseTimeline({ models: models.slice(0, 40).map((m) => m.id) }, { ...ctx, models: ctx.models, modelById: new Map(models.map((m) => [m.id, { ...m, companyId: "lab-0" }])) })) })],
    ["LifespanBars", createElement(LifespanFigure, { lang, subject: "Lab 1", data: ok(resolveLifespanBars({ models: models.slice(0, 30).map((m) => m.id) }, ctx)) })],
    ["ModalityMatrix", createElement(ModalityMatrixFigure, { lang, data: ok(resolveModalityMatrix({ models: ids(10) }, ctx)) })],
    ["Position", createElement(PositionFigure, { lang, model: priced[3]!, companyName: "Lab 3", siblings: priced.slice(0, 16) })],
    ["Lineup", createElement(LineupFigure, { lang, companyName: "Lab 3", models: priced.slice(0, 16) })],
    ["PricingOverview", createElement(PricingOverviewFigure, { lang, dataHref: "#t", groups: companies.map((c) => ({ name: c.name, models: priced.filter((m) => m.companyId === c.id) })) })],
    ["BarChart", createElement(DataFigure, { lang, kind: "BarChart", table: bar.table, unit: "score", caption: "Scores on a benchmark.", sources: src }, createElement("table"))],
    ["LineChart", createElement(DataFigure, { lang, kind: "LineChart", table: line.table, unit: "score", caption: "Scores over time.", sources: src }, createElement("table"))],
  ];
}

describe.each(["en", "tr"] as Lang[])("figures render as accessible static SVG (%s)", (lang) => {
  for (const [name, el] of figures(lang)) {
    it(`${name}: described drawing, caption, data, no inline style, within ${BUDGET / 1024} KB`, () => {
      const html = renderToStaticMarkup(el);
      const drawing = html.replace(/<details class="chart-data">[\s\S]*<\/details>/, "");
      // The pricing overview holds two alternative drawings (narrow and wide, one shown by CSS):
      // each is held to the budget of one drawing.
      const split = drawing.indexOf('<div class="chart-wide">');
      for (const [part, d] of split > 0 ? [["narrow", drawing.slice(0, split)], ["wide", drawing.slice(split)]] : [["drawing", drawing]]) {
        expect(d.length, `${name}: ${part} is ${d.length} bytes`).toBeLessThan(BUDGET);
      }
      expect(html.length, `${name}: figure with its data table is ${html.length} bytes`).toBeLessThan(TOTAL_BUDGET);
      expect(html).not.toMatch(/\sstyle="/);
      expect(html).not.toMatch(/<script/);
      expect(html).toMatch(/<figcaption>[^<]{10,}/);
      if (name === "ModalityMatrix") {
        expect(html).toMatch(/<table class="chart-matrix">/);
        return;
      }
      const img = /role="img" aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/.exec(html);
      expect(img).not.toBeNull();
      const title = new RegExp(`id="${img![1]}" hidden="">([^<]+)<`).exec(html)?.[1] ?? "";
      const desc = new RegExp(`id="${img![2]}" hidden="">([^<]+)<`).exec(html)?.[1] ?? "";
      expect(title.length).toBeGreaterThan(5);
      expect(desc.length).toBeGreaterThan(10);
      // The numbers are available as a real table (its own, the author's, or a link to the page's).
      expect(html).toMatch(/<table|href="#t"/);
    });
  }
});

describe("figures format numbers per language", () => {
  it("prices: $2.50 in English, the site's Turkish format in Turkish", () => {
    const data = ok(resolvePriceBars({ models: ids(2, 20), measure: "both", sort: "desc" }, ctx));
    const en = renderToStaticMarkup(createElement(PriceBarsFigure, { lang: "en", data }));
    const tr = renderToStaticMarkup(createElement(PriceBarsFigure, { lang: "tr", data }));
    expect(en).toMatch(/\$\d+\.\d{2}/);
    expect(tr).toMatch(/\d+,\d{2}/);
    expect(tr).toMatch(/Girdi/);
    expect(tr).toMatch(/<summary>Veriler<\/summary>/);
  });

  // A Turkish figure reads "1,20 $" in its labels, ticks and legend, as in the data table under it.
  const noSignFirst = (html: string) => expect(html, "no \"$1,20\" in a Turkish figure").not.toMatch(/\$\s?\d/);
  it("Turkish money: the sign after the number in every price figure", () => {
    const priced = models.filter((m) => m.pricing && m.status === "current");
    const groups = companies.map((c) => ({ name: c.name, models: priced.filter((m) => m.companyId === c.id) })).filter((g) => g.models.length > 0);
    const figures = [
      createElement(PriceBarsFigure, { lang: "tr", data: ok(resolvePriceBars({ models: ids(2, 20), measure: "both", sort: "desc" }, ctx)) }),
      createElement(PriceHistoryFigure, { lang: "tr", data: ok(resolvePriceHistory({ models: ids(2), measure: "input" }, ctx)) }),
      createElement(PriceRangesFigure, { lang: "tr", data: ok(resolvePriceRanges({ companies: companies.slice(0, 4).map((c) => c.id), measure: "input" }, ctx)) }),
      createElement(PricingOverviewFigure, { lang: "tr", dataHref: "#t", groups }),
    ];
    for (const f of figures) {
      const html = renderToStaticMarkup(f);
      noSignFirst(html);
      expect(html).toMatch(/\d\u00a0\$/);
    }
  });

  it("Turkish money in an author table drawn as a chart (unit usd-per-mtok)", () => {
    const parsed = parseDataTable("BarChart", [["Model", "Orta çaba", "En yüksek çaba"], ["GPT-6.3 Astra", "1,20 $", "8,06 $"], ["GPT-6 Luna", "0,05 $", "0,27 $"]], "tr", "usd-per-mtok");
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const html = renderToStaticMarkup(createElement(DataFigure, { lang: "tr", kind: "BarChart", table: parsed.table, unit: "usd-per-mtok", caption: "Maliyet.", sources: [] }, createElement("table")));
    noSignFirst(html);
    expect(html).toMatch(/1,20\u00a0\$/);
    expect(html).toMatch(/8,06\u00a0\$/);
    const en = renderToStaticMarkup(createElement(DataFigure, { lang: "en", kind: "BarChart", table: parsed.table, unit: "usd-per-mtok", caption: "Cost.", sources: [] }, createElement("table")));
    expect(en).toMatch(/\$1\.20/);
  });
});

describe("pricing overview on small screens", () => {
  it("draws one range row per lab for narrow figures and the per-model panels for wide ones, without script", () => {
    const priced = models.filter((m) => m.pricing && m.status === "current");
    const groups = companies.map((c) => ({ name: c.name, models: priced.filter((m) => m.companyId === c.id) })).filter((g) => g.models.length > 0);
    const html = renderToStaticMarkup(createElement(PricingOverviewFigure, { lang: "en", dataHref: "#t", groups }));
    const narrow = /<div class="chart-narrow">([\s\S]*?)<\/div><div class="chart-wide">/.exec(html)?.[1] ?? "";
    expect(narrow, "a narrow-only drawing comes first").not.toBe("");
    expect(narrow).toMatch(/chart-ranges/);
    // One row per lab, labelled with the lab's name; no per-model rows.
    const labels = [...narrow.matchAll(/<span class="chart-label">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(labels).toEqual(groups.map((g) => g.name));
    const wide = html.slice(html.indexOf('<div class="chart-wide">'));
    expect(wide).toMatch(/chart-multiples/);
    expect((wide.match(/class="chart-panel"/g) ?? []).length).toBe(groups.length);
    expect(html).not.toMatch(/<script/);
    // The data table (via the link to the page's table) is unchanged.
    expect(html).toMatch(/href="#t"/);
  });
});

describe("dense panels fall back to wrapping rows for long names", () => {
  it("a name wider than the label column is an HTML label (it wraps instead of clipping)", () => {
    const m = (name: string, p: number) => ({ ...models[1]!, id: name, name, pricing: { ...models[1]!.pricing!, inputPerMTok: p } }) as Model;
    const short = renderToStaticMarkup(createElement(PricingOverviewFigure, { lang: "tr", dataHref: "#t", groups: [{ name: "A", models: [m("Kısa", 1), m("Orta", 2)] }] }));
    expect(short).toMatch(/chart-dense/);
    const long = renderToStaticMarkup(
      createElement(PricingOverviewFigure, { lang: "tr", dataHref: "#t", groups: [{ name: "A", models: [m("Çok uzun bir model adı, önizleme sürümü", 1), m("Orta", 2)] }] }),
    );
    expect(long).not.toMatch(/chart-dense/);
    expect(long).toMatch(/<span class="chart-label">Çok uzun bir model adı, önizleme sürümü<\/span>/);
  });
});
