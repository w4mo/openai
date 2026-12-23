/**
 * False positives writers reported (they had to distort correct text):
 *  - sourcing/price-contradiction: a scheduled future price ("2027'den itibaren", "1 Ocak 2027
 *    itibarıyla", "yürürlüğe girecek", "from 1 January 2027", "effective January 1, 2027", "as of
 *    January 2027") is not the model's current price, wherever the date phrase sits in the clause;
 *    a date on or before the post's `updatedAt` is not a schedule.
 *  - claims/unsupported-superlative: Turkish "geçti/geçiyor/geçecek" means "switched/moves to" after a
 *    dative ("GPT-6 Luna'ya geçti"); only the comparative sense with an object ("Beta Mini'yi geçiyor",
 *    "rakiplerini geçti") is a superiority claim.
 *  - model mentions: a model id inside a longer API id (`kimi-k3.1-pro-highspeed`) is not that model.
 */
import { describe, expect, it } from "vitest";
import type { Model } from "../../schemas";
import { acmeOne, betaMini, EN_BODY, makePost, run, TR_BODY } from "./helpers";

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

describe("scheduled prices (sourcing/price-contradiction)", () => {
  const MODELS = [acmeOne, betaMini, model("gpt-6-2-sol", "GPT-6.2 Sol", 2, 10)];
  const IDS = MODELS.map((m) => m.id);
  const contradictions = (lang: "en" | "tr", s: string) =>
    run([makePost({ lang, updatedAt: "2026-12-21", body: (lang === "en" ? EN_BODY : TR_BODY).replace(lang === "en" ? "## A worked example" : "## Çalışılmış örnek", (m) => `${m}\n\n${s}\n`), models: IDS })], {}, { models: MODELS }).filter(
      (i) => i.ruleId === "sourcing/price-contradiction",
    );

  it.each([
    ["tr", "GPT-6.2 Sol 2027'den itibaren 3 $ / 12 $ olacak."],
    ["tr", "1 Ocak 2027'den itibaren GPT-6.2 Sol 3 $ / 12 $ tutacak."],
    ["tr", "1 Ocak 2027 itibarıyla GPT-6.2 Sol 3 $ / 12 $ olacak."],
    ["tr", "GPT-6.2 Sol için 3 $ / 12 $ fiyatı 1 Ocak 2027'de yürürlüğe girecek."],
    ["tr", "GPT-6.2 Sol, 3 $ / 12 $ fiyatına 1 Ocak 2027'den itibaren geçiyor."],
    ["tr", "Ocak 2027'den itibaren GPT-6.2 Sol'un fiyatı 3 $ / 12 $."],
    ["en", "From 1 January 2027, GPT-6.2 Sol costs $3 / $12."],
    ["en", "Effective January 1, 2027, GPT-6.2 Sol is $3 / $12."],
    ["en", "As of January 2027, GPT-6.2 Sol will cost $3 / $12."],
    ["en", "GPT-6.2 Sol moves to $3 / $12 from 1 January 2027."],
    ["en", "GPT-6.2 Sol will cost $3 / $12 starting in 2027."],
  ] as const)("%s, no error: %s", (lang, s) => {
    expect(contradictions(lang, s)).toEqual([]);
  });

  it.each([
    ["en", "As of December 2026, GPT-6.2 Sol costs $3 / $12."],
    ["en", "Effective 1 December 2026, GPT-6.2 Sol is $3 / $12."],
    ["tr", "1 Aralık 2026 itibarıyla GPT-6.2 Sol 3 $ / 12 $ tutuyor."],
    ["tr", "GPT-6.2 Sol 3 $ / 12 $ tutuyor; 2027'den itibaren 4 $ / 16 $ olacak."],
    ["en", "GPT-6.2 Sol costs $3 / $12, but from 1 January 2027 it will cost $4 / $16."],
    ["en", "GPT-6.2 Sol costs $3 / $12 today."],
  ] as const)("%s, still an error: %s", (lang, s) => {
    expect(contradictions(lang, s)).toHaveLength(1);
  });
});

describe("Turkish 'geçti' (claims/unsupported-superlative)", () => {
  const sup = (s: string) =>
    run([makePost({ lang: "tr", body: TR_BODY.replace("## Çalışılmış örnek", `## Çalışılmış örnek\n\n${s}\n`) })]).filter((i) => i.ruleId === "claims/unsupported-superlative");

  it.each([
    "ChatGPT'de varsayılan model GPT-6 Luna'ya geçti.",
    "Ücretsiz plan 7 Ekim'de Acme One'a geçti.",
    "Acme, Ocak ayında yeni fiyatlandırmaya geçiyor.",
    "API kullanıcıları 2027'de Acme One'a geçecek.",
    "Eski model Acme One'ın yerine geçti.",
    "Ayar belgelerde \"reasoning effort\" olarak geçiyor.",
  ])("no warning: %s", (s) => {
    expect(sup(s)).toEqual([]);
  });

  it.each(["Acme One, Beta Mini'yi geçiyor.", "Acme One rakiplerini geçti.", "Acme One testlerde Beta Mini'yi açıkça geçiyor.", "Acme One onu geçecek."])("still a warning: %s", (s) => {
    expect(sup(s)).toHaveLength(1);
  });
});

describe("model mentions inside longer API ids", () => {
  const kimi = model("kimi-k3", "Kimi K3", 1, 5);
  const MODELS = [acmeOne, betaMini, kimi];
  const contradictions = (s: string) =>
    run([makePost({ body: EN_BODY.replace("## A worked example", `## A worked example\n\n${s}\n`), models: MODELS.map((m) => m.id) })], {}, { models: MODELS }).filter(
      (i) => i.ruleId === "sourcing/price-contradiction",
    );

  it.each([
    "The `kimi-k3.1-pro-highspeed` model costs $4 / $20.",
    "The kimi-k3.1-pro-highspeed model costs $4 / $20.",
    "The kimi-k3-turbo-preview id costs $4 / $20.",
    "Next to Kimi K3, the kimi-k3.1-pro-highspeed id costs $4 / $20.",
  ])("not Kimi K3: %s", (s) => {
    expect(contradictions(s)).toEqual([]);
  });

  it.each(["The `kimi-k3` model costs $4 / $20.", "Kimi K3 costs $4 / $20.", "kimi-k3 costs $4 / $20.", "Kimi K3's price is $4 / $20."])("still Kimi K3: %s", (s) => {
    expect(contradictions(s)).toHaveLength(1);
  });
});
