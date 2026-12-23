/**
 * Task 4.T1 (Phase 4 edge cases), area 9: the derived-tier qualifier rules of
 * sourcing/price-contradiction (c490b64) and originality/constant-column (afa1f1a).
 *
 * Every "must still error" case below is a WRONG standard price: the fixture model GPT-6.2 Sol
 * costs $2 / $10 (input / output per 1M tokens). Tests named P4-nn document gate defects and are
 * marked `it.fails`: they flip (and fail loudly) once the defect is fixed.
 */
import { describe, expect, it } from "vitest";
import type { Model } from "../../schemas";
import { acmeOne, betaMini, makePost, run } from "./helpers";

const model = (id: string, name: string, input: number, output: number): Model => ({
  id,
  slug: id,
  name,
  aliases: [],
  companyId: "acme",
  status: "current",
  modalities: ["text"],
  pricing: { inputPerMTok: input, outputPerMTok: output, currency: "USD", asOf: "2026-12-22", sourceUrl: "https://acme.test/pricing" },
  priceHistory: [],
  summary: { en: `${name}.`, tr: `${name}.` },
});

const MODELS = [acmeOne, betaMini, model("gpt-6-2-sol", "GPT-6.2 Sol", 2, 10), model("gpt-6-3-astra", "GPT-6.3 Astra", 8, 40), model("gpt-6-1-terra", "GPT-6.1 Terra", 1, 5)];
const IDS = MODELS.map((m) => m.id);

const body = (lang: "en" | "tr", extra: string) =>
  lang === "en"
    ? `OpenAI sells the same models at several processing tiers, and this post compares them.\n\n## Rates\n\n${extra}\n\n## Notes\n\nThe Standard column is read from the pricing page; the other columns are this article's arithmetic.\n`
    : `OpenAI aynı modelleri birkaç işleme katmanında satıyor ve bu yazı onları karşılaştırıyor.\n\n## Fiyatlar\n\n${extra}\n\n## Notlar\n\nStandard sütunu fiyat sayfasından okundu; diğer sütunlar bu yazının hesabıdır.\n`;

const contradictions = (lang: "en" | "tr", extra: string, over: Record<string, unknown> = {}) =>
  run([makePost({ lang, body: body(lang, extra), models: IDS, ...over })], {}, { models: MODELS }).filter((i) => i.ruleId === "sourcing/price-contradiction");

const table = (header: string[], rows: string[][]) => [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

describe("P4 area 9: derived-tier prices qualify (no error)", () => {
  it.each([
    ["en", "GPT-6.2 Sol batch price is $1 / $5 per million tokens."],
    ["en", "Cached input for GPT-6.2 Sol: $0.20 / $10."],
    ["en", "GPT-6.2 Sol costs $1 / $5 with the Batch API, half the standard rate."],
    ["en", "For prompts over 272K tokens (long-context), GPT-6.2 Sol is $4 / $15."],
    ["en", "With a 50% discount, GPT-6.2 Sol comes to $1 / $5."],
    ["en", "GPT-6.2 Sol is 50 percent cheaper in batch: $1 / $5."],
    ["tr", "Toplu işlemde GPT-6.2 Sol 1 $ / 5 $ tutuyor."],
    ["tr", "Önbellekli girdide GPT-6.2 Sol 0,20 $ / 10 $."],
    ["tr", "%50 indirim ile GPT-6.2 Sol 1 $ / 5 $ tutuyor."],
    ["tr", "Uzun bağlam için GPT-6.2 Sol 4 $ / 15 $."],
  ] as const)("%s prose: %s", (lang, s) => {
    expect(contradictions(lang, s)).toEqual([]);
  });

  it("P4-95: Turkish qualifiers are matched case-sensitively for dotted capital İ ('İndirim ile ...' at the start of a sentence)", () => {
    // data/tr.ts says TR patterns are matched against text lowercased with the Turkish locale; checkPrices never lowercases,
    // and /iu does not fold U+0130 to 'i'. A correct discounted price then fails the gate (false error, repair round).
    expect(contradictions("tr", "İndirim ile GPT-6.2 Sol 1 $ / 5 $ tutuyor.")).toEqual([]);
  });

  it("P4-96: inflected Turkish qualifiers are not recognised (önbelleğe, indirimli/indirimle, uzun bağlamda, toplu işlemli is fine)", () => {
    // "önbellek*" misses the k->ğ softening; "indirim" and "uzun bağlam" have no stem marker, so suffixes break the word boundary.
    for (const s of ["Önbelleğe alınmış girdide GPT-6.2 Sol 0,20 $ / 10 $.", "Bu indirimli fiyatla GPT-6.2 Sol 1 $ / 5 $.", "%50 indirimle GPT-6.2 Sol 1 $ / 5 $ tutuyor.", "Bu uzun bağlamda GPT-6.2 Sol 4 $ / 15 $."]) {
      expect.soft(contradictions("tr", s), s).toEqual([]);
    }
  });

  it("qualifier in the column header covers every cell of that column (EN and TR)", () => {
    const en = table(["Model", "Standard", "Batch input / output", "Cached input / output"], [["GPT-6.2 Sol", "$2 / $10", "$1 / $5", "$0.20 / $10"], ["GPT-6.3 Astra", "$8 / $40", "$4 / $20", "$0.80 / $40"]]);
    expect(contradictions("en", en)).toEqual([]);
    const tr = table(["Model", "Standart", "Toplu işlem girdi / çıktı", "Önbellekli girdi / çıktı"], [["GPT-6.2 Sol", "2 $ / 10 $", "1 $ / 5 $", "0,20 $ / 10 $"], ["GPT-6.3 Astra", "8 $ / 40 $", "4 $ / 20 $", "0,80 $ / 40 $"]]);
    expect(contradictions("tr", tr)).toEqual([]);
  });

  it("qualifier inside the cell only (neutral header) qualifies that cell", () => {
    const en = table(["Model", "Price A", "Price B"], [["GPT-6.2 Sol", "$2 / $10", "batch: $1 / $5"]]);
    expect(contradictions("en", en)).toEqual([]);
    const tr = table(["Model", "Fiyat A", "Fiyat B"], [["GPT-6.2 Sol", "2 $ / 10 $", "toplu: 1 $ / 5 $"]]);
    expect(contradictions("tr", tr)).toEqual([]);
  });
});

describe("P4 area 9: a wrong standard price must still error", () => {
  it("in a cell whose header has no qualifier, while the NEIGHBOURING column header says batch", () => {
    const en = table(["Model", "Standard input / output", "Batch input / output"], [["GPT-6.2 Sol", "$3 / $10", "$1 / $5"]]);
    expect(contradictions("en", en)).toHaveLength(1);
    const tr = table(["Model", "Standart girdi / çıktı", "Toplu işlem girdi / çıktı"], [["GPT-6.2 Sol", "3 $ / 10 $", "1 $ / 5 $"]]);
    expect(contradictions("tr", tr)).toHaveLength(1);
  });

  it("in a clause after a ';' that follows a batch clause (EN and TR)", () => {
    expect(contradictions("en", "Batch halves the bill; GPT-6.2 Sol costs $3 / $10 per million tokens.")).toHaveLength(1);
    expect(contradictions("tr", "Toplu işlem faturayı yarıya indiriyor; GPT-6.2 Sol milyon token başına 3 $ / 10 $ tutuyor.")).toHaveLength(1);
  });

  it("a second pair after a qualified pair, in the same sentence", () => {
    expect(contradictions("en", "In batch GPT-6.2 Sol is $1 / $5 and GPT-6.3 Astra is $9 / $40.")).toHaveLength(1);
  });

  it("'context window' is not a completion window (when 'context' is more than 40 characters before the price)", () => {
    expect(contradictions("en", "GPT-6.2 Sol has a 400K context window and costs $3 / $10.")).toHaveLength(1);
    expect(contradictions("tr", "GPT-6.2 Sol bağlam penceresi büyük ve fiyatı 3 $ / 10 $.")).toHaveLength(1);
  });

  it("P4-97: the 40-character look-back cuts 'context'/'bağlam' in half, so 'context window' becomes a completion-window qualifier", () => {
    // near = text.slice(x.index - 40, x.index) starts inside "bağlam" ("ğlam penceresi ..."), so the (?<!bağlam\\s) look-behind no longer sees it.
    expect.soft(contradictions("tr", "GPT-6.2 Sol bağlam penceresi 400 bin token ve fiyatı 3 $ / 10 $.")).toHaveLength(1);
    const head = "GPT-6.2 Sol has a 400K context window";
    const filler = " and is billed per token at "; // 28 characters: the 40-character slice starts at "ntext window"
    const s = `${head}${filler}$3 / $10.`;
    expect(s.slice(s.indexOf("$3") - 40, s.indexOf("$3")).startsWith("ntext window")).toBe(true);
    expect.soft(contradictions("en", s)).toHaveLength(1);
  });

  it("a ', and' before the pair ends the clause; a fronted phrase before a comma still attaches ('At 30% below Standard, X comes to ...')", () => {
    // Changed in 4.R1: the old expectation ([]) documented the permissive behaviour. ", and" starts a new
    // clause, so the batch remark no longer qualifies the standard price after it.
    expect(contradictions("en", "Batch halves the bill, and GPT-6.2 Sol costs $3 / $10.")).toHaveLength(1);
    expect(contradictions("en", "Batch halves the bill, GPT-6.2 Sol costs $3 / $10.")).toHaveLength(1);
    expect(contradictions("tr", "Toplu işlem faturayı yarıya indiriyor, GPT-6.2 Sol 3 $ / 10 $ tutuyor.")).toHaveLength(1);
    expect(contradictions("en", "At 50% below Standard, GPT-6.2 Sol comes to $1 / $5.")).toEqual([]);
    expect(contradictions("tr", "Toplu işlemde, GPT-6.2 Sol 1 $ / 5 $ tutuyor.")).toEqual([]);
  });

  it("P4-90: a tier word in an earlier clause qualifies a price explicitly labelled standard ('..., but at standard rates X costs $3 / $10')", () => {
    expect(contradictions("en", "Batch processing halves the bill, but at standard rates GPT-6.2 Sol costs $3 / $10.")).toHaveLength(1);
    expect(contradictions("tr", "Toplu işlem faturayı yarıya indiriyor, ama standart fiyatla GPT-6.2 Sol 3 $ / 10 $ tutuyor.")).toHaveLength(1);
  });

  it("P4-91: a broad qualifier word ('over', 'from', 'tier') anywhere in the 40 characters before a pair skips the check", () => {
    // tierQualifiers' doc says the broad words qualify "only right before" the price; the code uses a 40-character window.
    expect(contradictions("en", "Over the past year GPT-6.2 Sol cost $3 / $10.")).toHaveLength(1);
  });

  it("P4-92: a broad qualifier ANYWHERE in a sentence disables every single-price check in it", () => {
    // "write" / "tier" / "from" / "batch" in another clause skip "input price is $3".
    expect(contradictions("en", "Batch is cheaper, but GPT-6.2 Sol's input price is $3 per million tokens.")).toHaveLength(1);
  });

  it("P4-93: a column header with a broad qualifier word ('tier', 'from') exempts the whole standard-price column", () => {
    const en = table(["Model", "Standard tier (input / output)", "Context"], [["GPT-6.2 Sol", "$3 / $10", "400K"]]);
    expect(contradictions("en", en)).toHaveLength(1);
    const enFrom = table(["Model", "Price from 1 Dec (input / output)", "Context"], [["GPT-6.2 Sol", "$3 / $10", "400K"]]);
    expect(contradictions("en", enFrom)).toHaveLength(1);
    const tr = table(["Model", "Standart katman (girdi / çıktı)", "Bağlam"], [["GPT-6.2 Sol", "3 $ / 10 $", "400 bin"]]);
    expect(contradictions("tr", tr)).toHaveLength(1);
  });

  it("P4-94: a pricing table with separate Input and Output columns is never compared with the entity price", () => {
    const en = table(["Model", "Input ($ per 1M tokens)", "Output ($ per 1M tokens)"], [["GPT-6.2 Sol", "$3", "$10"], ["GPT-6.3 Astra", "$8", "$40"]]);
    expect(contradictions("en", en)).toHaveLength(1);
    const tr = table(["Model", "Girdi (1M token başına)", "Çıktı (1M token başına)"], [["GPT-6.2 Sol", "3 $", "10 $"], ["GPT-6.3 Astra", "8 $", "40 $"]]);
    expect(contradictions("tr", tr)).toHaveLength(1);
  });
});

describe("4.R1: qualifier grammar, near misses", () => {
  it.each([
    // Correct Turkish prose about discounted and derived tiers (inflected, capitalised, dotted İ / undotted I).
    ["tr", "İndirimli toplu işlemde GPT-6.2 Sol 1 $ / 5 $ tutuyor."],
    ["tr", "Önbelleğe alınan girdide GPT-6.2 Sol 0,20 $ / 10 $."],
    ["tr", "%50 indirimle GPT-6.2 Sol 1 $ / 5 $ tutuyor."],
    ["tr", "TOPLU İŞLEMDE GPT-6.2 Sol 1 $ / 5 $."],
    ["tr", "Toplu işlemde, GPT-6.2 Sol 1 $ / 5 $ tutuyor."],
    ["tr", "GPT-6.3 Astra'da 272.000 girdi tokenını aşan istekler, tüm istek için 16 $ girdi ve 60 $ çıktı oranıyla faturalanır."],
    ["tr", "GPT-6.2 Sol standart fiyatla 2 $ / 10 $, toplu işlemde 1 $ / 5 $ tutuyor."],
    // English: fronted phrases, prompt-size tiers, a standard pair followed by a batch pair.
    ["en", "On GPT-6.3 Astra, requests above 272,000 input tokens are billed at $16 input and $60 output for the whole request, instead of $8 and $40."],
    ["en", "GPT-6.2 Sol is $2 / $10 at standard rates and $1 / $5 in batch."],
    ["en", "Cached input for GPT-6.2 Sol is $0.20 per million input tokens."],
    ["en", "In batch, GPT-6.2 Sol is $1 input and $5 output per million tokens."],
    ["en", "GPT-6.2 Sol costs $2 / $10 at the standard rate, and batch halves it."],
    ["en", "GPT-6.2 Sol's standard input price is $2 per million tokens."],
  ] as const)("no error: %s %s", (lang, s) => {
    expect(contradictions(lang, s)).toEqual([]);
  });

  it.each([
    // A standard label closer to the price than the tier word wins.
    ["en", "In batch mode the standard price of GPT-6.2 Sol is $3 / $10."],
    ["tr", "Toplu işlemde değil, standart fiyatla GPT-6.2 Sol 3 $ / 10 $ tutuyor."],
    // Negated tier words do not qualify.
    ["en", "GPT-6.2 Sol costs $3 / $10 without the batch discount."],
    ["en", "With the Batch API disabled, GPT-6.2 Sol costs $3 / $10."],
    ["tr", "İndirimsiz GPT-6.2 Sol 3 $ / 10 $ tutuyor."],
    // A broad word is not adjacent across the model name, and never qualifies from a header.
    ["en", "Prices from the vendor page: GPT-6.2 Sol costs $3 / $10."],
    // A contrastive word starts a new clause, with or without a comma.
    ["en", "Batch is cheaper but GPT-6.2 Sol costs $3 / $10."],
    ["tr", "Toplu işlem daha ucuz ama GPT-6.2 Sol 3 $ / 10 $ tutuyor."],
  ] as const)("still an error: %s %s", (lang, s) => {
    expect(contradictions(lang, s)).toHaveLength(1);
  });

  it("separate Input / Cached input / Output columns: the cached column is qualified, a wrong output is caught", () => {
    const ok = table(["Model", "Input", "Cached input", "Output"], [["GPT-6.2 Sol", "$2", "$0.20", "$10"]]);
    expect(contradictions("en", ok)).toEqual([]);
    const wrong = table(["Model", "Input", "Cached input", "Output"], [["GPT-6.2 Sol", "$2", "$0.20", "$12"]]);
    expect(contradictions("en", wrong)).toHaveLength(1);
    const trOk = table(["Model", "Girdi", "Önbellekli girdi", "Çıktı"], [["GPT-6.2 Sol", "2 $", "0,20 $", "10 $"]]);
    expect(contradictions("tr", trOk)).toEqual([]);
  });

  it("separate Input and Output columns priced per 1K tokens are not compared with per-million prices", () => {
    const t = table(["Model", "Input (per 1K tokens)", "Output (per 1K tokens)"], [["GPT-6.2 Sol", "$0.002", "$0.01"]]);
    expect(contradictions("en", t)).toEqual([]);
  });

  it("a header naming a specific tier still exempts its column; a header with only broad words does not", () => {
    expect(contradictions("en", table(["Model", "Priority tier (input / output)"], [["GPT-6.2 Sol", "$4 / $20"]]))).toEqual([]);
    expect(contradictions("en", table(["Model", "Price up to 1 Dec (input / output)"], [["GPT-6.2 Sol", "$3 / $10"]]))).toHaveLength(1);
  });
});

describe("P4 area 9: originality/constant-column", () => {
  const warn = (b: string) => run([makePost({ body: body("en", b) })]).filter((i) => i.ruleId === "originality/constant-column");

  it("true positive: a 'Provider' column reading OpenAI in all 3+ rows, and a column of 'Yes'", () => {
    const t = table(["Model", "Provider", "Tools", "Price"], [["A", "OpenAI", "Yes", "$1"], ["B", "OpenAI", "yes", "$2"], ["C", "openai", "Yes", "$3"]]);
    const found = warn(t);
    expect(found.map((f) => f.message.match(/column "([^"]+)"/)?.[1]).sort()).toEqual(["Provider", "Tools"]);
    expect(found.every((f) => f.severity === "warning")).toBe(true);
  });

  it("silent for a 2-row table and for the first (label) column", () => {
    expect(warn(table(["Model", "Provider"], [["A", "OpenAI"], ["B", "OpenAI"]]))).toEqual([]);
    expect(warn(table(["Model", "Price"], [["Same", "$1"], ["Same", "$2"], ["Same", "$3"]]))).toEqual([]);
  });

  it("silent when values differ only by more than case or spacing", () => {
    expect(warn(table(["Model", "Context"], [["A", "128K"], ["B", "128K"], ["C", "200K"]]))).toEqual([]);
  });

  it("P4-98: false positive: a 'Source' column whose link texts match but whose link targets differ is called constant", () => {
    // The cells are compared after links are reduced to their text, so three different pricing pages read as one value.
    const t = table(["Model", "Price", "Source"], [["A", "$1", "[pricing page](https://a.test/p)"], ["B", "$2", "[pricing page](https://b.test/p)"], ["C", "$3", "[pricing page](https://c.test/p)"]]);
    expect(warn(t)).toEqual([]);
  });

  it("4.R1 near miss: the same link text AND the same target in every row is still constant", () => {
    const t = table(["Model", "Price", "Source"], [["A", "$1", "[pricing page](https://a.test/p)"], ["B", "$2", "[pricing page](https://a.test/p)"], ["C", "$3", "[pricing page](https://a.test/p)"]]);
    expect(warn(t)).toHaveLength(1);
  });

  it("a warning never fails the post on its own", () => {
    const t = table(["Model", "Provider", "Price"], [["A", "OpenAI", "$1"], ["B", "OpenAI", "$2"], ["C", "OpenAI", "$3"]]);
    const all = run([makePost({ body: body("en", t) })]);
    expect(all.filter((i) => i.ruleId === "originality/constant-column" && i.severity === "error")).toEqual([]);
  });
});
