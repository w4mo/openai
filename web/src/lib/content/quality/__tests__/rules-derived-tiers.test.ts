/**
 * sourcing/price-contradiction and derived/discounted price tiers.
 *
 * The rows and sentences below are the real text of a writer draft from the agent's live run
 * "run B" (2026-12-22, OpenAI background completion windows): the first gate run rejected
 * every computed 2-hour / 8-hour window price as a contradiction of the models' standard
 * price, and the writer then replaced the computed prices with "30% below Standard" in every
 * cell. A derived price next to a tier qualifier is not the model's standard price; a wrong
 * standard price must still be caught.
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

const MODELS = [
  acmeOne,
  betaMini,
  model("gpt-6-3-astra", "GPT-6.3 Astra", 8, 40),
  model("gpt-6-2-sol", "GPT-6.2 Sol", 2, 10),
  model("gpt-6-1-terra", "GPT-6.1 Terra", 1, 5),
  model("gpt-6-luna", "GPT-6 Luna", 0.1, 0.5),
];

const contradictions = (lang: "en" | "tr", body: string) =>
  run([makePost({ lang, body, models: ["acme-one", "beta-mini", "gpt-6-3-astra", "gpt-6-2-sol", "gpt-6-1-terra", "gpt-6-luna"] })], {}, { models: MODELS }).filter(
    (i) => i.ruleId === "sourcing/price-contradiction",
  );

// Run B, round 1, English draft (lines 95-100 of openai-current-api-models-explained.mdx).
const EN_TABLE = `| Model | Standard input / output | 2-hour window (Standard x 0.70) | 8-hour window (Standard x 0.60) | Batch input / output |
| --- | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra | $8 / $40 | 2-hour: $5.60 / $28 | 8-hour: $4.80 / $24 | batch: $4 / $20 |
| GPT-6.2 Sol | $2 / $10 | 2-hour: $1.40 / $7 | 8-hour: $1.20 / $6 | batch: $1 / $5 |
| GPT-6.1 Terra | $1 / $5 | 2-hour: $0.70 / $3.50 | 8-hour: $0.60 / $3 | batch: $0.50 / $2.50 |
| GPT-6 Luna | $0.10 / $0.50 | 2-hour: $0.07 / $0.35 | 8-hour: $0.06 / $0.30 | batch: $0.05 / $0.25 |`;

// Run B, round 1, Turkish draft (lines 94-99 of openai-guncel-api-modelleri-aciklandi.mdx).
const TR_TABLE = `| Model | Standard girdi / çıktı | 2 saatlik pencere (Standard x 0,70) | 8 saatlik pencere (Standard x 0,60) | Toplu işlem girdi / çıktı |
| --- | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra | 8 $ / 40 $ | 2 saatlik: 5,60 $ / 28 $ | 8 saatlik: 4,80 $ / 24 $ | batch: 4 $ / 20 $ |
| GPT-6.2 Sol | 2 $ / 10 $ | 2 saatlik: 1,40 $ / 7 $ | 8 saatlik: 1,20 $ / 6 $ | batch: 1 $ / 5 $ |
| GPT-6.1 Terra | 1 $ / 5 $ | 2 saatlik: 0,70 $ / 3,50 $ | 8 saatlik: 0,60 $ / 3 $ | batch: 0,50 $ / 2,50 $ |
| GPT-6 Luna | 0,10 $ / 0,50 $ | 2 saatlik: 0,07 $ / 0,35 $ | 8 saatlik: 0,06 $ / 0,30 $ | batch: 0,05 $ / 0,25 $ |`;

const enBody = (extra: string) => `OpenAI sells the same models at several processing tiers. Standard is the reference rate; the other tiers are defined as fractions or multiples of it.

## Background completion windows

The pricing page states the discount as a percentage and publishes no separate rate rows, so the table below applies 30% and 40% to the Standard input and output rates.

${extra}

The Standard and Batch columns are read from the pricing page; the two window columns are this article's arithmetic on the percentages OpenAI states.
`;

const trBody = (extra: string) => `OpenAI aynı modelleri birkaç işleme katmanında satıyor. Standard referans oran; diğer katmanlar onun kesri ya da katı olarak tanımlanıyor.

## Arka plan tamamlama pencereleri

İndirim yüzde olarak veriliyor ve ayrı fiyat satırı yayımlanmıyor; bu yüzden aşağıdaki tablo %30 ve %40'ı Standard girdi ve çıktı oranlarına uyguluyor.

${extra}

Standard ve toplu işlem sütunları fiyat sayfasından okundu; iki pencere sütunu, OpenAI'ın verdiği yüzdeler üzerinden bu yazının yaptığı hesaptır.
`;

describe("price contradictions: derived window, batch and percentage tiers (run B text)", () => {
  it("accepts the run B English table with computed 2-hour and 8-hour window prices", () => {
    expect(contradictions("en", enBody(EN_TABLE))).toEqual([]);
  });

  it("accepts the run B Turkish table with computed 2 saatlik / 8 saatlik pencere prices", () => {
    expect(contradictions("tr", trBody(TR_TABLE))).toEqual([]);
  });

  it("accepts the window columns when only the header names the tier (no prefix in the cell)", () => {
    const en = EN_TABLE.replace(/(?:2|8)-hour: |batch: /g, "");
    expect(contradictions("en", enBody(en))).toEqual([]);
    const tr = TR_TABLE.replace(/(?:2|8) saatlik: |batch: /g, "");
    expect(contradictions("tr", trBody(tr))).toEqual([]);
  });

  it("still rejects a wrong STANDARD price in the same table (negative control)", () => {
    const en = EN_TABLE.replace("| GPT-6.2 Sol | $2 / $10 |", "| GPT-6.2 Sol | $3 / $10 |");
    const issues = contradictions("en", enBody(en));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toMatch(/\$3 \/ \$10 for "GPT-6\.2 Sol"/);
    const tr = TR_TABLE.replace("| GPT-6.1 Terra | 1 $ / 5 $ |", "| GPT-6.1 Terra | 1,50 $ / 5 $ |");
    const trIssues = contradictions("tr", trBody(tr));
    expect(trIssues).toHaveLength(1);
    expect(trIssues[0]!.message).toMatch(/"GPT-6\.1 Terra"/);
  });

  it("still rejects a wrong standard price when a context window is mentioned in the row or sentence", () => {
    const row = `| Model | Input / output per 1M tokens | Context window |
| --- | --- | --- |
| GPT-6.2 Sol | $3 / $10 | 1.05M |`;
    expect(contradictions("en", enBody(row))).toHaveLength(1);
    expect(contradictions("en", enBody("GPT-6.2 Sol's input price is $3 per million tokens and its context window is 1.05M tokens."))).toHaveLength(1);
    expect(contradictions("tr", trBody("GPT-6.2 Sol için girdi fiyatı 3 $; bağlam penceresi 1,05 milyon token."))).toHaveLength(1);
  });

  it("accepts derived prices in prose next to window, background, percentage-off and multiplier phrasing", () => {
    const ok = [
      "With the 2-hour background window, GPT-6.2 Sol costs $1.40 / $7 per million tokens.",
      "GPT-6.2 Sol in an eight-hour completion window: $1.20 / $6.",
      "At 30% below Standard, GPT-6.3 Astra comes to $5.60 / $28.",
      "GPT-6.3 Astra is 40% lower in the 8-hour window, at $4.80 / $24.",
      "Standard x 0.70 for GPT-6.1 Terra is $0.70 / $3.50.",
      "With data residency, GPT-6.2 Sol is $2.20 / $11.",
      "GPT-6 Luna's Long rates are $0.20 / $1.",
    ];
    for (const s of ok) expect(contradictions("en", enBody(s)), s).toEqual([]);
    const trOk = [
      "2 saatlik arka plan penceresinde GPT-6.2 Sol 1,40 $ / 7 $ tutuyor.",
      "Standard'dan %30 daha düşük oranla GPT-6.3 Astra 5,60 $ / 28 $.",
      "%30 veya %40 altında: GPT-6.1 Terra 0,70 $ / 3,50 $.",
      "Önbellekli girdide GPT-6 Luna 0,01 $ / 0,50 $.",
    ];
    for (const s of trOk) expect(contradictions("tr", trBody(s)), s).toEqual([]);
  });

  it("still rejects a wrong standard price in prose that has no tier qualifier", () => {
    expect(contradictions("en", enBody("GPT-6.3 Astra costs $5.60 / $28 per million tokens."))).toHaveLength(1);
    expect(contradictions("tr", trBody("GPT-6.3 Astra milyon token başına 5,60 $ / 28 $ tutuyor."))).toHaveLength(1);
    // A broad word ("from") far before the pair does not qualify it: only tier words reach across the clause.
    expect(contradictions("en", enBody("According to the figures from the official pricing page, GPT-6.2 Sol costs $3 / $10."))).toHaveLength(1);
    // A tier qualifier in an earlier clause or attached to an earlier pair does not carry over.
    expect(contradictions("en", enBody("Batch halves the rate; GPT-6.2 Sol costs $3 / $10."))).toHaveLength(1);
    expect(contradictions("en", enBody("In the 2-hour window GPT-6.2 Sol is $1.40 / $7 and GPT-6.3 Astra is $9 / $40."))).toHaveLength(1);
  });
});
