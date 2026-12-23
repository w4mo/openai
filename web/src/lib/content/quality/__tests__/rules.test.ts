import { describe, expect, it } from "vitest";
import { DEFAULT_QUALITY_CONFIG } from "../config";
import { RULE_DOCS } from "..";
import type { Post } from "../../repository";
import { buildSiteIndex } from "../../site-index";
import { EN_BODY, TR_BODY, acme, acmeOne, beta, betaMini, ids, makePost, only, run } from "./helpers";

const en = (o = {}) => makePost({ lang: "en", ...o });
const tr = (o = {}) => makePost({ lang: "tr", ...o });
const has = (issues: { ruleId: string }[], id: string) => ids(issues as never).includes(id);

describe("1. structure", () => {
  it("word count: too short fails, per type, in both languages", () => {
    const body = "Short lead paragraph that states the point in a few words only.\n\n## One\n\nText.\n\n## Two\n\nText.\n";
    const strict = { config: { words: { min: { analysis: 500, comparison: 500, explainer: 500, guide: 500, benchmark: 350, timeline: 350 } } } };
    expect(has(run([en({ body })], strict), "structure/word-count-min")).toBe(true);
    expect(has(run([tr({ body })], strict), "structure/word-count-min")).toBe(true);
    expect(has(run([en()], strict), "structure/word-count-min")).toBe(true); // sample is short on purpose
    expect(has(run([en()]), "structure/word-count-min")).toBe(false);
  });

  it("word count: Turkish minimum is scaled by the language factor", () => {
    const f = DEFAULT_QUALITY_CONFIG.words.langFactor.tr;
    const post = tr({ wordCount: Math.round(500 * f) });
    const strict = { config: { words: { min: { analysis: 500 } } } };
    expect(has(run([post], strict), "structure/word-count-min")).toBe(false);
    expect(has(run([tr({ wordCount: Math.round(500 * f) - 1 })], strict), "structure/word-count-min")).toBe(true);
  });

  it("word count: hard maximum is an error, soft maximum a warning", () => {
    expect(run([en({ wordCount: 4500 })]).find((i) => i.ruleId === "structure/word-count-max")?.severity).toBe("error");
    expect(run([en({ wordCount: 3000 })]).find((i) => i.ruleId === "structure/word-count-long")?.severity).toBe("warning");
  });

  it("requires two ## sections", () => {
    const body = "A lead paragraph that is long enough to state the point of this post clearly.\n\n## Only one\n\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |\n";
    expect(has(run([en({ body })]), "structure/sections-min")).toBe(true);
    expect(has(run([tr({ body: body.replace("Only one", "Tek bölüm") })]), "structure/sections-min")).toBe(true);
    expect(has(run([en()]), "structure/sections-min")).toBe(false);
  });

  it("flags heading level skips, including a first heading below h2", () => {
    const skip = EN_BODY.replace("## A worked example", "#### A worked example");
    const issue = run([en({ body: skip })]).find((i) => i.ruleId === "structure/heading-skip");
    expect(issue?.message).toMatch(/jumps from level 2 to 4/);
    expect(issue?.line).toBeGreaterThan(0);
    const first = EN_BODY.replace("## What the pages list", "### What the pages list");
    expect(has(run([en({ body: first })]), "structure/heading-skip")).toBe(true);
    expect(has(run([en()]), "structure/heading-skip")).toBe(false);
  });

  it("requires a lead paragraph before the first heading, of reasonable length", () => {
    const noLead = EN_BODY.slice(EN_BODY.indexOf("## What"));
    expect(run([en({ body: noLead })]).find((i) => i.ruleId === "structure/lead-missing")?.severity).toBe("error");
    expect(has(run([tr({ body: TR_BODY.slice(TR_BODY.indexOf("## Say")) })]), "structure/lead-missing")).toBe(true);
    const tiny = EN_BODY.replace(/^[^\n]+/, "Too short.");
    expect(has(run([en({ body: tiny })]), "structure/lead-length")).toBe(true);
    const huge = EN_BODY.replace(/^[^\n]+/, "word ".repeat(200).trim() + ".");
    expect(has(run([en({ body: huge })]), "structure/lead-length")).toBe(true);
  });

  it("warns when a summary bullet is copied verbatim into the body", () => {
    const summary = ["Acme One lists two dollars input and eight dollars output per million tokens.", "Beta Mini is much cheaper than Acme One."];
    const body = EN_BODY.replace("## A worked example", `## A worked example\n\n${summary[0]}\n`);
    expect(has(run([en({ summary, body })]), "structure/summary-duplicated")).toBe(true);
    expect(has(run([en({ summary })]), "structure/summary-duplicated")).toBe(false);
  });

  it("flags empty sections but allows a heading followed by a sub-heading", () => {
    const empty = EN_BODY.replace("## A worked example\n", "## A worked example\n\n## Extra\n\nSome words here.\n");
    const removed = empty.replace(/A request with[^\n]+\n/, "");
    expect(has(run([en({ body: removed })]), "structure/empty-section")).toBe(true);
    const nested = EN_BODY.replace("## A worked example\n", "## A worked example\n\n### Detail\n\nSome words here.\n");
    expect(has(run([en({ body: nested })]), "structure/empty-section")).toBe(false);
  });
});

describe("2. original contribution", () => {
  const plain = "A lead paragraph that is long enough to state the point of this post clearly.\n\n## First\n\nPlain prose only with nothing else inside it.\n\n## Second\n\nMore prose without any table, calculation or dated list.\n";

  it("errors when no table, calculation or timeline is present (en and tr)", () => {
    expect(run([en({ body: plain })]).find((i) => i.ruleId === "originality/missing")?.severity).toBe("error");
    expect(has(run([tr({ body: plain })]), "originality/missing")).toBe(true);
  });

  it("accepts a GFM table with >= 3 data rows and >= 3 columns, rejects smaller ones", () => {
    const table = (rows: number, cols: number) => {
      const head = `| ${Array.from({ length: cols }, (_, i) => `c${i}`).join(" | ")} |\n| ${Array(cols).fill("---").join(" | ")} |\n`;
      return head + Array.from({ length: rows }, (_, r) => `| ${Array.from({ length: cols }, (_, c) => `${r}${c}`).join(" | ")} |`).join("\n") + "\n";
    };
    expect(has(run([en({ body: plain + "\n" + table(3, 3) })]), "originality/missing")).toBe(false);
    expect(has(run([en({ body: plain + "\n" + table(2, 3) })]), "originality/missing")).toBe(true);
    expect(has(run([en({ body: plain + "\n" + table(3, 2) })]), "originality/missing")).toBe(true);
  });

  it("accepts a DataTable component with enough rows and columns", () => {
    const dt = `\n<DataTable caption="Prices" columns={[{ key: "a", label: "Model" }, { key: "b", label: "In" }, { key: "c", label: "Out" }]} rows={[{ a: "Acme One", b: "$2", c: "$8" }, { a: "Beta Mini", b: "$0.10", c: "$0.50" }, { a: "X", b: "1", c: "2" }]} />\n`;
    expect(has(run([en({ body: plain + dt })]), "originality/missing")).toBe(false);
    const small = dt.replace(', { a: "X", b: "1", c: "2" }', "");
    expect(has(run([en({ body: plain + small })]), "originality/missing")).toBe(true);
  });

  it("accepts a worked calculation (en and tr formats) but not bare numbers", () => {
    expect(has(run([en({ body: plain + "\nThe request costs 3,000 / 1,000,000 x $2 = $0.006 in total.\n" })]), "originality/missing")).toBe(false);
    expect(has(run([tr({ body: plain + "\nİstek 3.000 / 1.000.000 x 2 $ = 0,006 $ tutuyor.\n" })]), "originality/missing")).toBe(false);
    expect(has(run([en({ body: plain + "\nThe price is $2 and the limit is 128K tokens.\n" })]), "originality/missing")).toBe(true);
  });

  it("accepts a dated timeline list of >= 3 items (en and tr dates)", () => {
    const enList = "\n- Dec 11, 2026: Astra released\n- Nov 17, 2026: Sol released\n- 2026-10-26: Terra released\n";
    const trList = "\n- 11 Aralık 2026: Astra yayımlandı\n- 17 Kasım 2026: Sol yayımlandı\n- 26 Ekim 2026: Terra yayımlandı\n";
    expect(has(run([en({ body: plain + enList })]), "originality/missing")).toBe(false);
    expect(has(run([tr({ body: plain + trList })]), "originality/missing")).toBe(false);
    expect(has(run([en({ body: plain + "\n- Dec 11, 2026: Astra released\n- some item\n- other item\n" })]), "originality/missing")).toBe(true);
  });

  it("a comparison needs a table that names at least two tracked entities", () => {
    expect(has(run([en({ type: "comparison" })]), "originality/comparison-table")).toBe(false);
    const noEntities = EN_BODY.replace(/Acme One/g, "The first").replace(/Beta Mini/g, "The second");
    const issue = run([en({ type: "comparison", body: noEntities })]).find((i) => i.ruleId === "originality/comparison-table");
    expect(issue?.severity).toBe("error");
    expect(has(run([tr({ type: "comparison", body: TR_BODY.replace(/Acme One/g, "Birinci").replace(/Beta Mini/g, "İkinci") })]), "originality/comparison-table")).toBe(true);
  });
});

describe("3. sourcing", () => {
  it("rejects duplicate source URLs (also with fragment, www and trailing slash differences)", () => {
    const sources = [
      { title: "A", url: "https://acme.test/pricing", retrievedAt: "2026-12-21" },
      { title: "B", url: "https://www.acme.test/pricing/#top", retrievedAt: "2026-12-21" },
    ];
    expect(run([en({ sources })]).find((i) => i.ruleId === "sourcing/duplicate-url")?.severity).toBe("error");
  });

  it("warns when a listed company has no source on its official domain; officialDomains and default host both work", () => {
    const sources = [
      { title: "A", url: "https://acme.test/pricing", retrievedAt: "2026-12-21" },
      { title: "B", url: "https://blog.example.org/beta", retrievedAt: "2026-12-21" },
    ];
    const issues = run([en({ sources })]);
    const w = issues.filter((i) => i.ruleId === "sourcing/official-source-missing");
    expect(w).toHaveLength(1);
    expect(w[0]!.message).toMatch(/Beta Labs/);
    expect(w[0]!.severity).toBe("warning");
    // acme's default domain is the website host without www.; a docs subdomain counts
    expect(has(run([en({ sources: [{ title: "A", url: "https://docs.acme.test/x", retrievedAt: "2026-12-21" }, sources[1]!] })]), "sourcing/official-source-missing")).toBe(true); // still beta
    expect(only(run([en()]), "sourcing/official")).toHaveLength(0);
  });

  it("retrievedAt after updatedAt is an error; far before it is a warning", () => {
    const after = [
      { title: "A", url: "https://acme.test/pricing", retrievedAt: "2026-12-22" },
      { title: "B", url: "https://beta.test/models", retrievedAt: "2026-12-21" },
    ];
    expect(run([en({ sources: after })]).find((i) => i.ruleId === "sourcing/retrieved-after-updated")?.severity).toBe("error");
    const old = [
      { title: "A", url: "https://acme.test/pricing", retrievedAt: "2026-10-01" },
      { title: "B", url: "https://beta.test/models", retrievedAt: "2026-12-21" },
    ];
    expect(run([en({ sources: old })]).find((i) => i.ruleId === "sourcing/retrieved-stale")?.severity).toBe("warning");
  });

  it("price contradicting the entity data is an error naming the entity file (table row, en)", () => {
    const body = EN_BODY.replace("| Beta Mini | $0.10 / $0.50 | 128K |", "| Beta Mini | $0.20 / $0.50 | 128K |");
    const issue = run([en({ body })]).find((i) => i.ruleId === "sourcing/price-contradiction");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/entities\/models\/beta-mini\.json/);
    expect(issue?.message).toMatch(/\$0\.2/);
  });

  it("price contradiction in a sentence (en) and in Turkish text", () => {
    const body = EN_BODY.replace("$0.10 / $0.50, according", "$0.20 / $0.50, according");
    expect(has(run([en({ body })]), "sourcing/price-contradiction")).toBe(true);
    const trBody = TR_BODY.replace("0,10 $ / 0,50 $ ile", "0,20 $ / 0,50 $ ile");
    expect(has(run([tr({ body: trBody })]), "sourcing/price-contradiction")).toBe(true);
    const trTable = TR_BODY.replace("| Acme One | 2 $ / 8 $ | 400 bin |", "| Acme One | 3 $ / 8 $ | 400 bin |");
    expect(has(run([tr({ body: trTable })]), "sourcing/price-contradiction")).toBe(true);
  });

  it("checks explicit per-million input and output prices, but not cached or batch rates", () => {
    const wrong = EN_BODY.replace("Acme One costs $2 per million input tokens", "Acme One costs $3 per million input tokens");
    expect(has(run([en({ body: wrong })]), "sourcing/price-contradiction")).toBe(true);
    const cached = EN_BODY.replace("## A worked example", "## A worked example\n\nAcme One cached input is $0.50 per million input tokens.\n");
    expect(has(run([en({ body: cached })]), "sourcing/price-contradiction")).toBe(false);
    const wrongOut = EN_BODY.replace("$8 per million output tokens", "$9 per million output tokens");
    expect(has(run([en({ body: wrongOut })]), "sourcing/price-contradiction")).toBe(true);
  });

  it("assigns a price to the model right next to it, not to every model in the sentence", () => {
    const ok = EN_BODY.replace("## A worked example", "## A worked example\n\nBeta Mini is $0.10 / $0.50 while Acme One is $2 / $8.\n");
    expect(has(run([en({ body: ok })]), "sourcing/price-contradiction")).toBe(false);
    const swapped = EN_BODY.replace("## A worked example", "## A worked example\n\nBeta Mini is $2 / $8 while Acme One is $2 / $8.\n");
    expect(has(run([en({ body: swapped })]), "sourcing/price-contradiction")).toBe(true);
    const after = EN_BODY.replace("## A worked example", "## A worked example\n\nAcme One sits above the $0.10 / $0.50 step ($0.10 / $0.50 for Beta Mini).\n");
    expect(has(run([en({ body: after })]), "sourcing/price-contradiction")).toBe(false);
  });

  it("price history values count as known prices", () => {
    const withHistory = { ...betaMini, priceHistory: [{ date: "2026-10-01", inputPerMTok: 0.2, outputPerMTok: 0.5, sourceUrl: "https://beta.test/pricing" }] };
    const body = EN_BODY.replace("$0.10 / $0.50, according", "$0.20 / $0.50, according");
    expect(has(run([en({ body })], {}, { models: [acmeOne, withHistory] }), "sourcing/price-contradiction")).toBe(false);
  });

  it("checks the description and summary too (they are public)", () => {
    const summary = ["Beta Mini is priced at $0.30 / $0.50 per million tokens.", "Acme One lists $2 / $8 per million tokens."];
    expect(has(run([en({ summary })]), "sourcing/price-contradiction")).toBe(true);
  });

  it("warns on a figure attached to a rumour word (en and tr)", () => {
    const rumour = EN_BODY.replace("## A worked example", "## A worked example\n\nAcme One reportedly will cost $1 per million tokens next year.\n");
    expect(run([en({ body: rumour })]).find((i) => i.ruleId === "sourcing/hedged-figure")?.severity).toBe("warning");
    const trRumour = TR_BODY.replace("## Çalışılmış örnek", "## Çalışılmış örnek\n\nİddiaya göre Acme One gelecek yıl milyon token başına 1 $ olacak.\n");
    expect(has(run([tr({ body: trRumour })]), "sourcing/hedged-figure")).toBe(true);
  });
});

describe("4. claims the site promised not to make", () => {
  // Inserts a paragraph right after the lead paragraph.
  const add = (text: string, body = EN_BODY) => body.replace("\n\n", `\n\n${text}\n\n`);

  it("warns on benchmark superlatives without a citation (en)", () => {
    for (const s of ["Acme One is the best model for coding.", "Acme One is the fastest option here.", "Acme One outperforms Beta Mini.", "Acme One is state of the art.", "Acme One beats Beta Mini on quality."]) {
      const issue = run([en({ body: add(s) })]).find((i) => i.ruleId === "claims/unsupported-superlative");
      expect(issue?.severity, s).toBe("warning");
    }
  });

  it("warns on Turkish superlatives (tr)", () => {
    for (const s of ["Acme One en iyi modeldir.", "Acme One en hızlı seçenektir.", "Acme One, Beta Mini'yi geçiyor.", "Acme One daha üstün bir modeldir."]) {
      expect(has(run([tr({ body: add(s, TR_BODY) })]), "claims/unsupported-superlative"), s).toBe(true);
    }
  });

  it("does not warn when cited, attributed, quoted, or in a block quotation", () => {
    expect(has(run([en({ body: add("Acme One is the best model, per [Acme's page](https://acme.test/pricing).") })]), "claims/unsupported-superlative")).toBe(false);
    expect(has(run([en({ body: add("Acme describes Acme One as the best model for coding.") })]), "claims/unsupported-superlative")).toBe(false);
    expect(has(run([en({ body: add('The vendor page reads "the best model for coding" in full.') })]), "claims/unsupported-superlative")).toBe(false);
    expect(has(run([en({ body: add("> The fastest model we have shipped.\n>\n> Acme page") })]), "claims/unsupported-superlative")).toBe(false);
    expect(has(run([en({ body: add("Follow best practices when budgeting.") })]), "claims/unsupported-superlative")).toBe(false);
    expect(has(run([tr({ body: add("Acme, Acme One'ı en iyi model olarak tanımlıyor.", TR_BODY) })]), "claims/unsupported-superlative")).toBe(false);
  });

  it("verdict language in a comparison is an error; elsewhere it is not checked; negations are allowed", () => {
    const winner = add("The winner is Acme One.");
    expect(run([en({ type: "comparison", body: winner })]).find((i) => i.ruleId === "claims/winner-verdict")?.severity).toBe("error");
    expect(has(run([en({ type: "analysis", body: winner })]), "claims/winner-verdict")).toBe(false);
    expect(has(run([en({ type: "comparison", body: add("This comparison declares no winner.") })]), "claims/winner-verdict")).toBe(false);
    const trWin = add("Kazanan Acme One.", TR_BODY);
    expect(has(run([tr({ type: "comparison", body: trWin })]), "claims/winner-verdict")).toBe(true);
    const trNo = add("Bu yazı kazanan ilan etmiyor.", TR_BODY);
    expect(has(run([tr({ type: "comparison", body: trNo })]), "claims/winner-verdict")).toBe(false);
  });

  it("first-person testing claims are errors in both languages", () => {
    for (const s of ["We tested both models for a week.", "In our tests Acme One was stable.", "I tried the API myself.", "In our testing, latency was low."]) {
      expect(run([en({ body: add(s) })]).find((i) => i.ruleId === "claims/first-person-experience")?.severity, s).toBe("error");
    }
    for (const s of ["İki modeli bir hafta boyunca test ettik.", "Denedik ve sonuç iyiydi.", "Testlerimizde gecikme düşüktü."]) {
      expect(has(run([tr({ body: add(s, TR_BODY) })]), "claims/first-person-experience"), s).toBe(true);
    }
    expect(has(run([en({ body: add("We cite the vendor's pricing page for every figure.") })]), "claims/first-person-experience")).toBe(false);
  });
});

describe("5. AI-writing tells", () => {
  // Inserts a paragraph right after the lead paragraph.
  const add = (text: string, body = EN_BODY) => body.replace("\n\n", `\n\n${text}\n\n`);

  it("flags stock openers and closers as warnings (en)", () => {
    for (const s of ["In today's fast-paced world, pricing matters.", "It's worth noting that prices change.", "Let's delve into the numbers.", "In conclusion, prices vary."]) {
      expect(run([en({ body: add(s) })]).find((i) => i.ruleId === "tells/phrase")?.severity, s).toBe("warning");
    }
  });

  it("flags Turkish stock phrases; 'Sonuç olarak' only as an opener", () => {
    const withTr = (s: string) => add(s, TR_BODY);
    expect(has(run([tr({ body: withTr("Günümüzün hızla değişen dünyasında fiyatlar önemlidir.") })]), "tells/phrase")).toBe(true);
    expect(has(run([tr({ body: withTr("Sonuç olarak fiyatlar değişir.") })]), "tells/phrase")).toBe(true);
    expect(has(run([tr({ body: withTr("Tablo, fiyatların sonuç olarak aynı kaldığını gösteriyor.") })]), "tells/phrase")).toBe(false);
  });

  it("flags rhetorical question headings but allows searchable questions", () => {
    expect(has(run([en({ body: EN_BODY.replace("## A worked example", "## Ready to dive in?") })]), "tells/rhetorical-heading")).toBe(true);
    expect(has(run([en({ body: EN_BODY.replace("## A worked example", "## What is a token?") })]), "tells/rhetorical-heading")).toBe(false);
    expect(has(run([tr({ body: TR_BODY.replace("## Çalışılmış örnek", "## Hazır mısınız?") })]), "tells/rhetorical-heading")).toBe(true);
  });

  it("flags emoji, exclamation marks and excessive bold", () => {
    expect(has(run([en({ body: add("Great news ✅ for everyone.") })]), "tells/emoji")).toBe(true);
    expect(has(run([en({ body: add("Prices dropped!") })]), "tells/exclamation")).toBe(true);
    const bold = add(Array.from({ length: 20 }, (_, i) => `**word${i}**`).join(" ") + " done.");
    expect(has(run([en({ body: bold })]), "tells/excess-bold")).toBe(true);
    expect(has(run([en()]), "tells/exclamation")).toBe(false);
  });

  it("turns into an error when tells per 1,000 words exceed the threshold", () => {
    const slop = add("In today's fast-paced world, prices matter. It's worth noting that this changes. In conclusion, we delve in. Let's explore it!");
    const issues = run([en({ body: slop })]);
    expect(issues.find((i) => i.ruleId === "tells/density")?.severity).toBe("error");
    // the same tells in a long text stay below the density limit
    const long = slop + "\n" + "Plain factual sentence about prices and context windows. ".repeat(400);
    expect(has(run([en({ body: long, wordCount: 3000 })]), "tells/density")).toBe(false);
  });
});

describe("6. language integrity", () => {
  it("an English body in a tr post is an error, and the reverse", () => {
    const issue = run([tr({ body: EN_BODY })]).find((i) => i.ruleId === "language/body-mismatch");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/English/);
    expect(has(run([en({ body: TR_BODY })]), "language/body-mismatch")).toBe(true);
    expect(has(run([en(), tr()]), "language/body-mismatch")).toBe(false);
  });

  it("title, description and summary must be in the post's language", () => {
    expect(has(run([en({ title: "Acme One ve Beta Mini için fiyatlar ve bağlam penceresi karşılaştırması" })]), "language/field-mismatch")).toBe(true);
    expect(has(run([tr({ description: "A sourced side-by-side of the prices and the context windows that the vendors publish for the models." })]), "language/field-mismatch")).toBe(true);
    expect(has(run([tr({ summary: ["The price is the same for the input and the output of this model.", "Acme One ve Beta Mini fiyatları farklıdır."] })]), "language/field-mismatch")).toBe(true);
  });

  describe("translation pairs", () => {
    const pair = (trOverrides = {}, enOverrides = {}) => [en(enOverrides), tr(trOverrides)];

    it("a consistent pair passes", () => {
      expect(only(run(pair()), "translation/")).toEqual([]);
    });

    it("a different price in a Turkish table is an error naming both files", () => {
      const body = TR_BODY.replace("| Beta Mini | 0,10 $ / 0,50 $ | 128 bin |", "| Beta Mini | 0,12 $ / 0,50 $ | 128 bin |");
      const issue = run(pair({ body })).find((i) => i.ruleId === "translation/table-numbers-mismatch");
      expect(issue?.severity).toBe("error");
      expect(issue?.message).toMatch(/0\.1\b/);
      expect(issue?.file).toMatch(/posts\/tr\//);
      expect(issue?.message).toMatch(/posts\/en\//);
    });

    it("decimal comma, thousands dot and 'bin'/'milyon' units do not cause mismatches", () => {
      const enBody = EN_BODY.replace("| 400K |", "| 1.05M |").replace("| 400K |", "| 272,000 |");
      const trBody = TR_BODY.replace("| 400 bin |", "| 1,05 milyon |").replace("| 400 bin |", "| 272.000 |");
      expect(only(run(pair({ body: trBody }, { body: enBody })), "translation/")).toEqual([]);
    });

    it("different companies, models, type or sources are errors", () => {
      expect(has(run(pair({ companies: ["acme"] })), "translation/companies-mismatch")).toBe(true);
      expect(has(run(pair({ models: ["acme-one"] })), "translation/models-mismatch")).toBe(true);
      expect(has(run(pair({ type: "guide" })), "translation/type-mismatch")).toBe(true);
      const sources = [
        { title: "Acme pricing", url: "https://acme.test/pricing", retrievedAt: "2026-12-21" },
        { title: "Other", url: "https://beta.test/other", retrievedAt: "2026-12-21" },
      ];
      expect(has(run(pair({ sources })), "translation/sources-mismatch")).toBe(true);
    });

    it("section counts may differ within tolerance only", () => {
      const fewer = TR_BODY.replace(/## Bu yazının[\s\S]*$/, "");
      expect(has(run(pair({ body: fewer })), "translation/section-count")).toBe(false); // 3 vs 4 sections: within 1
      const much = TR_BODY.replace(/## Çalışılmış[\s\S]*$/, "");
      expect(has(run(pair({ body: much })), "translation/section-count")).toBe(true); // 4 vs 2
    });
  });
});

describe("7. duplication and cannibalisation", () => {
  const second = (o = {}) => en({ slug: "second-acme-post", translationKey: "second", title: "Acme One and Beta Mini rates reviewed", description: "A different description that explains the second post about Acme One and Beta Mini rates, written for the test fixtures.", ...o });

  it("near-identical bodies in the same language are an error on the newer file", () => {
    const issues = run([en(), second({ publishedAt: "2026-12-21", body: EN_BODY.replace("far cheaper", "much cheaper") })]);
    const dup = issues.find((i) => i.ruleId === "duplication/near-duplicate");
    expect(dup?.severity).toBe("error");
    expect(dup?.file).toMatch(/second-acme-post/);
    expect(dup?.related?.[0]).toMatch(/acme-one-beta-mini-api-prices/);
  });

  it("works in Turkish and ignores the en/tr translation pair itself", () => {
    const trA = tr();
    const trB = tr({ slug: "ikinci-yazi", translationKey: "second", title: "Acme One ve Beta Mini oranları gözden geçirildi", description: "İkinci yazıyı anlatan farklı bir açıklama; Acme One ve Beta Mini oranları hakkında, test verileri için yazıldı ve yeterince uzun." });
    expect(has(run([trA, trB]), "duplication/near-duplicate")).toBe(true);
    expect(has(run([en(), trA]), "duplication/near-duplicate")).toBe(false);
  });

  it("different posts do not trigger", () => {
    const other = second({
      body: "A completely different lead paragraph about something else entirely, which has nothing in common.\n\n## History\n\nThe lab was founded in a garage and grew slowly over many years of steady work.\n\n## Table\n\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |\n",
    });
    expect(only(run([en(), other]), "duplication/")).toEqual([]);
  });

  it("identical description or seoTitle across posts is an error", () => {
    const base = en({ seoTitle: "Acme One vs Beta Mini prices" });
    const issues = run([base, second({ description: base.description, seoTitle: base.seoTitle, body: "Totally different.\n\n## A\n\nx\n" })]);
    expect(issues.find((i) => i.ruleId === "duplication/identical-description")?.severity).toBe("error");
    expect(issues.find((i) => i.ruleId === "duplication/identical-seo-title")?.severity).toBe("error");
  });

  it("similar titles for the same company and type close in time warn", () => {
    const issues = run([en(), second({ title: "Acme One and Beta Mini API prices explained", body: "Different body text for this post about other things.\n\n## A\n\nx y z\n" })]);
    const w = issues.find((i) => i.ruleId === "duplication/cannibalisation" || i.ruleId === "duplication/similar-title");
    expect(w?.severity).toBe("warning");
  });
});

describe("8. metadata", () => {
  it("title over 60 characters needs a seoTitle (error); with seoTitle it passes", () => {
    const title = "Acme One and Beta Mini API prices compared across every published tier";
    expect(run([en({ title })]).find((i) => i.ruleId === "meta/seo-title-required")?.severity).toBe("error");
    expect(has(run([en({ title, seoTitle: "Acme One vs Beta Mini API prices" })]), "meta/seo-title-required")).toBe(false);
    expect(has(run([en()]), "meta/seo-title-required")).toBe(false);
  });

  it("description length: error outside 110 to 160, warning from 110 to 119", () => {
    const d = (n: number) => ("Acme One and Beta Mini API prices as published. ".repeat(10) + "x".repeat(200)).slice(0, n).trimEnd().replace(/ $/, "x");
    expect(run([en({ description: d(100) })]).find((i) => i.ruleId === "meta/description-length")?.severity).toBe("error");
    expect(run([en({ description: d(165) })]).find((i) => i.ruleId === "meta/description-length")?.severity).toBe("error");
    expect(run([en({ description: d(115) })]).find((i) => i.ruleId === "meta/description-short")?.severity).toBe("warning");
    expect(only(run([en({ description: d(140) })]), "meta/description")).toEqual([]);
    expect(has(run([tr({ description: d(100) })]), "meta/description-length")).toBe(true);
  });

  it("slug length and title match", () => {
    expect(has(run([en({ slug: "a".repeat(80) })]), "meta/slug-length")).toBe(true);
    expect(has(run([en({ slug: "zzz-qqq-www-ppp" })]), "meta/slug-title-mismatch")).toBe(true);
    expect(has(run([en()]), "meta/slug-title-mismatch")).toBe(false);
    // Turkish title with ş/ı/ğ and a transliterated slug
    expect(has(run([tr({ slug: "acme-one-beta-mini-api-fiyatlari-karsilastirmasi" })]), "meta/slug-title-mismatch")).toBe(false);
  });

  it("summary items have length bounds", () => {
    expect(run([en({ summary: ["Too short.", "Acme One lists $2 input and $8 output per million tokens."] })]).find((i) => i.ruleId === "meta/summary-item-short")?.severity).toBe("error");
    expect(has(run([en({ summary: ["Acme One lists $2 input and $8 output per million tokens. " + "More words here. ".repeat(15), "Beta Mini is priced at $0.10 input and $0.50 output."] })]), "meta/summary-item-long")).toBe(true);
  });
});

describe("9. internal links", () => {
  // A site index without company/model pages: no automatic entity links, so only manual links count.
  const noEntityPages = (posts: Post[]) => ({ siteIndex: buildSiteIndex({ posts, companies: [], models: [], topics: [{ slug: "pricing", name: { en: "Pricing", tr: "Fiyatlandırma" } }], comparisons: [] }) });

  it("counts automatic entity links (the resolver is listInternalLinks)", () => {
    // The fixture body mentions Acme, Beta Labs, Acme One and Beta Mini without a single manual link.
    expect(EN_BODY).not.toMatch(/\]\(\//);
    expect(has(run([en()]), "links/internal-min")).toBe(false);
  });

  it("errors without internal links; counts only links that resolve to indexable pages", () => {
    const bare = en();
    const issue = run([bare], {}, noEntityPages([bare])).find((i) => i.ruleId === "links/internal-min");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/has 0 resolved internal link/);
    const body = EN_BODY.replace("## A worked example", "## A worked example\n\nSee [prices](/pricing/), [the topic](/topics/pricing/) and [nothing](/models/ghost/).\n");
    const two = en({ body });
    expect(has(run([two], {}, noEntityPages([two])), "links/internal-min")).toBe(false);
    const onlyOneBody = EN_BODY.replace("## A worked example", "## A worked example\n\nSee [prices](/pricing/) and [nothing](/models/ghost/) and [x](https://acme.test/) and [Turkish](/tr/pricing/).\n");
    const one = en({ body: onlyOneBody });
    expect(run([one], {}, noEntityPages([one])).find((i) => i.ruleId === "links/internal-min")?.message).toMatch(/has 1 resolved/);
  });

  it("resolves Turkish /tr links and post links per language", () => {
    const body = TR_BODY.replace("## Çalışılmış örnek", "## Çalışılmış örnek\n\n[Fiyatlar](/tr/pricing/) ve [konu](/tr/topics/pricing/) bağlantıları.\n");
    const p = tr({ body });
    expect(has(run([p], {}, noEntityPages([p])), "links/internal-min")).toBe(false);
    const english = tr({ body: TR_BODY.replace("## Çalışılmış örnek", "## Çalışılmış örnek\n\n[Fiyatlar](/pricing/) ve [konu](/topics/pricing/).\n") });
    expect(has(run([english], {}, noEntityPages([english])), "links/internal-min")).toBe(true);
  });

  it("accepts a custom resolver and a configurable severity", () => {
    const bare = en();
    expect(has(run([bare], { resolveInternalLinks: () => ["/a/", "/b/"] }, noEntityPages([bare])), "links/internal-min")).toBe(false);
    const sev = run([bare], { config: { links: { severity: "warning" } } }, noEntityPages([bare])).find((i) => i.ruleId === "links/internal-min")?.severity;
    expect(sev).toBe("warning");
  });
});

describe("10. entities", () => {
  const withModel = (m: object) => ({ models: [acmeOne, { ...betaMini, ...m }] });

  it("pricing source must be on the company's official domain (error)", () => {
    const issues = run([en()], {}, withModel({ pricing: { ...betaMini.pricing!, sourceUrl: "https://random-blog.test/prices" } }));
    const e = issues.find((i) => i.ruleId === "entities/pricing-source-not-official");
    expect(e?.severity).toBe("error");
    expect(e?.file).toMatch(/entities\/models\/beta-mini\.json/);
    // listed officialDomains and subdomains pass
    expect(has(run([en()], {}, withModel({ pricing: { ...betaMini.pricing!, sourceUrl: "https://docs.beta-docs.test/p" } })), "entities/pricing-source-not-official")).toBe(false);
  });

  it("price history must end at the current price, with dates not after asOf", () => {
    const hist = (inputPerMTok: number, date = "2026-12-01") => ({ priceHistory: [{ date, inputPerMTok, outputPerMTok: 0.5, sourceUrl: "https://beta.test/pricing" }] });
    expect(has(run([en()], {}, withModel(hist(0.1))), "entities/price-history-inconsistent")).toBe(false);
    expect(run([en()], {}, withModel(hist(0.3))).find((i) => i.ruleId === "entities/price-history-inconsistent")?.severity).toBe("error");
    expect(has(run([en()], {}, withModel(hist(0.1, "2026-12-21"))), "entities/price-history-inconsistent")).toBe(true);
  });

  it("stale pricing warns and names what to re-check", () => {
    const w = run([en()], {}, withModel({ pricing: { ...betaMini.pricing!, asOf: "2026-09-01" } })).find((i) => i.ruleId === "entities/pricing-stale");
    expect(w?.severity).toBe("warning");
    expect(w?.hint).toMatch(/https:\/\/beta\.test\/pricing/);
    expect(has(run([en()]), "entities/pricing-stale")).toBe(false);
  });

  it("company descriptions identical across languages warn", () => {
    const same = { ...beta, description: { en: "Same text in both.", tr: "Same text in both." } };
    const w = run([en()], {}, { companies: [acme, same] }).find((i) => i.ruleId === "entities/company-description-identical");
    expect(w?.severity).toBe("warning");
    expect(w?.file).toMatch(/entities\/companies\/beta\.json/);
  });
});

describe("rule registry", () => {
  it("every emitted rule id is documented, with unique ids", () => {
    const docs = RULE_DOCS.map((r) => r.id);
    expect(new Set(docs).size).toBe(docs.length);
    const emitted = run([en({ body: "x" }), tr({ body: EN_BODY, slug: "tr-x", translationKey: "k2" })]);
    for (const i of emitted) expect(docs, i.ruleId).toContain(i.ruleId);
  });

  it("every issue carries a hint, a message and a severity", () => {
    for (const i of run([en({ body: "x" })])) {
      expect(i.hint.length).toBeGreaterThan(10);
      expect(["error", "warning"]).toContain(i.severity);
    }
  });
});
