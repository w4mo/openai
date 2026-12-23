/**
 * Gate false positives and gaps reported by the wave-3 writers (findings3, items 8, 9, 11, 13, 17,
 * 22). Each block has the reported shapes (no finding) and the real problems the rule must still
 * catch. content/affiliation-claim cases live in agent/test/fixtures/affiliation-cases.json (shared
 * with the agent) and run in rules-affiliation.test.ts.
 */
import { describe, expect, it } from "vitest";
import type { Model } from "../../schemas";
import { compilePatterns, DATA, extractMoney, extractScaledNumbers, matchAll, requiredLiterals } from "../text";
import { dateFormatsIn } from "../rules/consistency";
import { EN_BODY, makePost, run, TR_BODY } from "./helpers";

const model = (id: string, name: string, input: number, output: number): Model => ({
  id,
  slug: id,
  name,
  aliases: [],
  companyId: "acme",
  status: "current",
  modalities: ["text"],
  pricing: { inputPerMTok: input, outputPerMTok: output, currency: "USD", asOf: "2026-12-20", sourceUrl: "https://acme.test/pricing" },
  priceHistory: [],
  summary: { en: `${name}.`, tr: `${name}.` },
});

const enWith = (s: string) => EN_BODY.replace("## A worked example", `## A worked example\n\n${s}\n`);
const trWith = (s: string) => TR_BODY.replace("## Çalışılmış örnek", `## Çalışılmış örnek\n\n${s}\n`);

/* ------------------------- one scale-aware number parser ------------------------- */

describe("table numbers and prose money share one scale-aware parser (items 8, 9, 13)", () => {
  it.each([
    ["$500 billion", "500 milyar dolar", 500e9],
    ["$1.5 billion", "1,5 milyar", 1.5e9],
    ["700 million", "700 milyon", 700e6],
    ["$13 billion", "13 milyar $", 13e9],
    ["2 trillion", "2 trilyon", 2e12],
    ["40 thousand", "40 bin", 40e3],
    ["$2.0bn", "2,0 milyar dolar", 2e9],
    ["$50B", "50 milyar $", 50e9],
    ["400K", "400 bin", 400e3],
  ])("table cell %s equals %s", (en, tr, value) => {
    expect(extractScaledNumbers(en)).toEqual([value]);
    expect(extractScaledNumbers(tr)).toEqual([value]);
  });

  it("prose money reads the same scales", () => {
    expect(extractMoney("$500 billion").map((m) => m.value)).toEqual([500e9]);
    expect(extractMoney("500 milyar dolar").map((m) => m.value)).toEqual([500e9]);
    expect(extractMoney("$1.5 Billion").map((m) => m.value)).toEqual([1.5e9]);
  });

  it("a per-million-token price stays unscaled in prose money, while a token count in a table is scaled", () => {
    expect(extractMoney("$2 million tokens").map((m) => m.value)).toEqual([2]);
    expect(extractScaledNumbers("1 million tokens")).toEqual([1e6]);
    expect(extractScaledNumbers("1 milyon token")).toEqual([1e6]);
  });

  const pair = (enCell: string, trCell: string) => {
    const enBody = EN_BODY.replace("| Acme One cached | n/a | 400K |", `| Acme One cached | n/a | 400K |\n| Acme funding | ${enCell} | n/a |`);
    const trBody = TR_BODY.replace("| Acme One önbellekli | yok | 400 bin |", `| Acme One önbellekli | yok | 400 bin |\n| Acme yatırımı | ${trCell} | yok |`);
    return run([makePost({ lang: "en", body: enBody }), makePost({ lang: "tr", slug: "acme-tr", body: trBody })]).filter((i) => i.ruleId === "translation/table-numbers-mismatch");
  };

  it.each([
    ["$500 billion", "500 milyar dolar"],
    ["$1.5 billion", "1,5 milyar dolar"],
    ["700 million", "700 milyon"],
  ])("no translation/table-numbers-mismatch: %s vs %s", (en, tr) => {
    expect(pair(en, tr)).toEqual([]);
  });

  it.each([
    ["$500 billion", "50 milyar dolar"],
    ["$1.5 billion", "1,5 milyon dolar"],
    ["700 million", "70 milyon"],
  ])("still a mismatch: %s vs %s", (en, tr) => {
    expect(pair(en, tr)).toHaveLength(1);
  });
});

/* ------------------------------ superlatives (TR, EN) ----------------------------- */

describe("claims/unsupported-superlative targets claims about models, products and companies (item 13)", () => {
  const supEn = (s: string) => run([makePost({ lang: "en", body: enWith(s) })]).filter((i) => i.ruleId === "claims/unsupported-superlative");
  const supTr = (s: string) => run([makePost({ lang: "tr", body: trWith(s) })]).filter((i) => i.ruleId === "claims/unsupported-superlative");

  it.each([
    "Eleştirinin en güçlü hâli şu: fiyatlar duyurulmadan değişiyor.",
    "Eleştirenlerin en güçlü noktası, değişikliklerin önceden duyurulmaması.",
    "Bu, itirazın en güçlü biçimi.",
    "En güçlü argüman, belgelerin eksik olması.",
    "Acme One, Acme'nin lisans testini geçiyor.",
    "Model, güvenlik değerlendirmesini geçti.",
  ])("no warning (tr): %s", (s) => {
    expect(supTr(s)).toEqual([]);
  });

  it.each(["Acme One en güçlü modeldir.", "Acme One en iyi seçenektir.", "Acme One, Beta Mini'yi geçiyor.", "Acme One rakiplerini geçti.", "Acme en güçlü şirkettir."])("still a warning (tr): %s", (s) => {
    expect(supTr(s)).toHaveLength(1);
  });

  it.each(["Data leaks are the best-documented harm in the record.", "The strongest argument against the change is the missing notice.", "The best evidence is the archived page.", "This is the best-known case."])(
    "no warning (en): %s",
    (s) => {
      expect(supEn(s)).toEqual([]);
    },
  );

  it.each(["Acme One is the best model for coding.", "Acme One outperforms Beta Mini.", "Acme is the best AI company."])("still a warning (en): %s", (s) => {
    expect(supEn(s)).toHaveLength(1);
  });
});

/* ------------------------------ mixed date formats ------------------------------ */

describe("style/mixed-date-formats ignores verbatim quotations and code spans (item 13)", () => {
  const mixed = (lang: "en" | "tr", s: string) =>
    run([makePost({ lang, body: (lang === "en" ? enWith : trWith)(s) })]).filter((i) => i.ruleId === "style/mixed-date-formats");

  it.each([
    'On 3 March 2026 the vendor wrote that the model "will be retired on March 3, 2027".',
    "The snapshot `gpt-4o-2024-08-06` was released on 6 August 2024.",
    "The pinned id `2024-08-06` dates from 6 August 2024.",
    "On 3 March 2026 the vendor posted:\n\n> The model will be retired on March 3, 2027.",
  ])("no warning (en): %s", (s) => {
    expect(mixed("en", s)).toEqual([]);
  });

  it("Turkish: a quoted English date and an id in backticks are ignored", () => {
    expect(mixed("tr", '3 Mart 2026\'da şirket modelin "will be retired on March 3, 2027" olduğunu yazdı; `2024-08-06` sürümü 6 Ağustos 2024 tarihli.')).toEqual([]);
  });

  it.each(["The model launched on 3 March 2026 and retires on March 3, 2027.", "The model launched on 3 March 2026 and retires on 2027-03-03."])("still a warning: %s", (s) => {
    expect(mixed("en", s)).toHaveLength(1);
  });

  it("dateFormatsIn itself is unchanged (prose only is the caller's job)", () => {
    expect([...dateFormatsIn("`2024-08-06`", "en").keys()]).toEqual(["iso"]);
  });
});

/* ------------------------------- price contradiction ------------------------------- */

describe("sourcing/price-contradiction: labelled second tiers and models merely named nearby (items 11, 17, 22)", () => {
  const LUNA = model("gpt-6-luna", "GPT-6 Luna", 0.1, 0.5);
  const FLASH = model("gemini-3-8-flash", "Gemini 3.8 Flash", 0.5, 3);
  const F5 = model("claude-fable-5", "Claude Fable 5", 10, 50);
  const F51 = model("claude-fable-5-1", "Claude Fable 5.1", 10, 50);
  const F52 = model("claude-fable-5-2", "Claude Fable 5.2", 5, 25);
  const MODELS = [LUNA, FLASH, F5, F51, F52];
  const contradictions = (lang: "en" | "tr", s: string) =>
    run([makePost({ lang, updatedAt: "2026-12-21", body: (lang === "en" ? enWith : trWith)(s), models: MODELS.map((m) => m.id) })], {}, { models: MODELS }).filter(
      (i) => i.ruleId === "sourcing/price-contradiction",
    );

  it.each([
    // long-prompt threshold tiers, in a table row and in prose
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50; above 272K tokens: $0.20 / $0.75 |"],
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50 (above 272K: $0.20 / $0.75) |"],
    ["en", "| Model | Standard | Long prompts |\n| --- | --- | --- |\n| GPT-6 Luna | $0.10 / $0.50 | above 272K: $0.20 / $0.75 |"],
    ["en", "| Model | Price | Note |\n| --- | --- | --- |\n| GPT-6 Luna | $0.10 / $0.50 | above 272K: $0.20 / $0.75 |"],
    ["en", "GPT-6 Luna costs $0.10 / $0.50; above 272K tokens: $0.20 / $0.75."],
    ["tr", "| Model | Milyon token başına fiyat |\n| --- | --- |\n| GPT-6 Luna | 0,10 $ / 0,50 $; 272 bin token üzeri: 0,20 $ / 0,75 $ |"],
    ["tr", "| Model | Fiyat | Not |\n| --- | --- | --- |\n| GPT-6 Luna | 0,10 $ / 0,50 $ | 272 binin üzerinde: 0,20 $ / 0,75 $ |"],
    // fast / high-speed variants, batch and cached rates
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50 (high-speed: $0.30 / $1.50) |"],
    ["en", "GPT-6 Luna costs $0.10 / $0.50, or $0.30 / $1.50 in its high-speed mode."],
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50; batch: $0.05 / $0.25 |"],
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50; cached input: $0.01 |"],
    ["tr", "GPT-6 Luna 0,10 $ / 0,50 $; hızlı sürümü 0,30 $ / 1,50 $."],
    // scheduled future prices with a date, in a row and in prose
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| Gemini 3.8 Flash | $0.50 / $3; $1.50 / $6 from 1 January 2027 |"],
    ["en", "Gemini 3.8 Flash costs $0.50 per million input tokens today, and Google lists $1.50 from 1 January 2027."],
    ["en", "Gemini 3.8 Flash input rises to $1.50 per million tokens from 1 January 2027."],
    ["tr", "Gemini 3.8 Flash'ın girdi fiyatı 1 Ocak 2027'den itibaren milyon token başına 1,50 $ olacak."],
    // a model named nearby, not the price's subject (item 22)
    ["en", "This is not always the lab's most expensive model: at $10 / $50, Claude Fable 5 and 5.1 cost more than their successor Claude Fable 5.2."],
    ["en", "Claude Fable 5 and 5.1 cost $10 / $50, more than their successor Claude Fable 5.2."],
    ["en", "At $10 / $50, Claude Fable 5 and Claude Fable 5.1 cost more than Claude Fable 5.2."],
    ["tr", "10 $ / 50 $ ile Claude Fable 5 ve 5.1, halefleri Claude Fable 5.2'den daha pahalı."],
  ] as const)("%s, no finding: %s", (lang, s) => {
    expect(contradictions(lang, s)).toEqual([]);
  });

  it.each([
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.20 / $0.75 |"],
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.10 / $0.50; also $0.20 / $0.75 |"],
    ["en", "GPT-6 Luna costs $0.20 / $0.75."],
    // a label alone does not make a price a second tier: the row or sentence must also give the standard price
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | fast: $0.30 / $1.50 |"],
    ["en", "| Model | Price per 1M tokens |\n| --- | --- |\n| GPT-6 Luna | $0.12 / $0.50; above 272K: $0.20 / $0.75 |"],
    ["en", "Price of GPT-6 Luna: $0.20 / $0.75."],
    ["en", "Claude Fable 5.2 costs $10 / $50, more than Claude Fable 5."],
    ["en", "At $5 / $25, Claude Fable 5 costs less than Claude Fable 5.2."],
    ["tr", "GPT-6 Luna 0,20 $ / 0,75 $ tutuyor."],
    ["en", "Gemini 3.8 Flash costs $1.50 per million input tokens."],
  ] as const)("%s, still a contradiction: %s", (lang, s) => {
    expect(contradictions(lang, s)).toHaveLength(1);
  });
});

/* ------------------------------ pattern pre-filter ------------------------------ */

describe("requiredLiterals: the cheap pre-check of a compiled pattern list (performance; results unchanged)", () => {
  it.each([
    ["en iyi", ["en iyi"]],
    ["says?", ["say"]],
    ["(?=geç)(?<=x\\s+)geç(?:ti|er)", ["geç"]],
    ["(?:\\d[\\d.,]*\\s)?(?:girdi\\s+|istem\\s+)?token\\p{L}*", ["token"]],
    ["(?<!bağlam[\\s-])pencere", ["pencere"]],
    ["[x×]\\s?0[.,]\\d+", ["x", "×"]],
    ["(?:above|over|beyond)\\s+\\d", ["above", "over", "beyond"]],
    ["%\\s?\\d+", ["%"]],
  ] as const)("%s -> %j", (src, want) => {
    expect(requiredLiterals(src)).toEqual(want);
  });

  it.each(["a|b", "(?:a\\s|b)x", "[^x]y", "[a-z]x", "\\d+"])("no literal: %s", (src) => {
    expect(requiredLiterals(src)).toBeNull();
  });

  it("a compiled list finds the same matches with and without the pre-check", () => {
    for (const pats of [DATA.tr.tierQualifiers, DATA.en.tierQualifiers, DATA.tr.superlatives, DATA.en.superlatives, DATA.tr.firstPerson, DATA.en.attribution]) {
      const re = compilePatterns(pats);
      const plain = new RegExp(re.source, re.flags);
      for (const t of ["272 bin token üzeri: 0,20 $", "önbellekli girdi", "x 0,5 ile", "%30 daha düşük", "hiçbiri yok", "bağlam penceresi", "above 272k tokens", "it is the best", "test ettik", "according to", "Beta Mini'yi geçiyor"]) {
        expect(matchAll(re, t)).toEqual(matchAll(plain, t));
      }
    }
  });
});
