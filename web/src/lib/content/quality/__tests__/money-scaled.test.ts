/**
 * Scaled currency amounts ("$13 billion", "13 milyar dolar", "$250B", "6,6 milyar dolar") in
 * extractMoney and the rules that use it: translation/prose-money-mismatch must read the English
 * and the Turkish form as the same amount, and sourcing/price-contradiction must never take an
 * investment figure for a per-million-token price.
 */
import { describe, expect, it } from "vitest";
import { extractMoney } from "../text";
import { EN_BODY, TR_BODY, makePost, only, run } from "./helpers";

const values = (s: string) => extractMoney(s).map((m) => m.value);

describe("extractMoney: scale words and suffixes", () => {
  it.each([
    ["$1 billion", 1e9],
    ["$13 billion", 13e9],
    ["$250B", 250e9],
    ["$6.6bn", 6.6e9],
    ["$6.6 bn", 6.6e9],
    ["$500 million", 500e6],
    ["$500M", 500e6],
    ["$20 mn", 20e6],
    ["$1.25 trillion", 1.25e12],
    ["$1.25T", 1.25e12],
    ["$1.25 tn", 1.25e12],
    ["$500 thousand", 500e3],
    ["$500K", 500e3],
    ["a $13-billion deal", 13e9],
    ["13 billion dollars", 13e9],
    ["1.25 trillion dollars", 1.25e12],
    ["500 dollars", 500],
    ["1,200 dollars", 1200],
    ["13 billion US dollars", 13e9],
  ])("en %s", (s, v) => {
    expect(values(s)).toEqual([v]);
  });

  it.each([
    ["1 milyar dolar", 1e9],
    ["13 milyar dolar", 13e9],
    ["250 milyar dolar", 250e9],
    ["6,6 milyar dolar", 6.6e9],
    ["500 milyon dolar", 500e6],
    ["1,25 trilyon dolar", 1.25e12],
    ["500 bin dolar", 500e3],
    ["1 milyar $", 1e9],
    ["$1 milyar", 1e9],
    ["$6,6 milyar", 6.6e9],
    ["13 milyar ABD doları", 13e9],
    ["13 milyar ABD dolarlık yatırım", 13e9],
    ["13 milyar dolarlık yatırım", 13e9],
    ["$13 milyarlık yatırım", 13e9],
    ["1.200 milyon dolar", 1200e6],
  ])("tr %s", (s, v) => {
    expect(values(s)).toEqual([v]);
  });

  it("per-token prices read exactly as before", () => {
    expect(values("$8 / $40")).toEqual([8, 40]);
    expect(values("0,60 $")).toEqual([0.6]);
    expect(values("$0.10 / $0.50 and $1,200")).toEqual([0.1, 0.5, 1200]);
    expect(values("0,10 $ / 0,50 $ ve 1.200 $")).toEqual([0.1, 0.5, 1200]);
    expect(values("$2 per 1M tokens, $2/M, $2 / 1M")).toEqual([2, 2, 2]);
    expect(values("1 milyon token başına 2 $")).toEqual([2]);
    expect(values("milyon girdi tokeni için 2,50 $")).toEqual([2.5]);
    expect(values("Girdi: $2.50 milyon token")).toEqual([2.5]);
    expect(values("$2 million tokens, $2M tokens")).toEqual([2, 2]);
    expect(extractMoney("$8 / $40").every((m) => m.scale === 1)).toBe(true);
  });

  it("marks scaled amounts with their scale and keeps the raw span", () => {
    const [m] = extractMoney("Microsoft invested $13 billion in OpenAI.");
    expect(m).toMatchObject({ value: 13e9, scale: 1e9, raw: "$13 billion" });
  });

  it("a single-letter suffix must touch the number, and words are not suffixes", () => {
    expect(extractMoney("$5 M tokens")[0]).toMatchObject({ value: 5, scale: 1 });
    expect(extractMoney("$5 mini")[0]).toMatchObject({ value: 5, scale: 1 });
    expect(extractMoney("$5 by default")[0]).toMatchObject({ value: 5, scale: 1 });
    expect(extractMoney("$5 to $10")[0]).toMatchObject({ value: 5, scale: 1 });
    expect(extractMoney("$5 binary")[0]).toMatchObject({ value: 5, scale: 1 });
  });

  it("ranges are left as they were (the end without a currency sign is not an amount)", () => {
    expect(values("$10–20")).toEqual([10]);
  });
});

describe("translation/prose-money-mismatch with scaled amounts", () => {
  const enWith = (s: string) => makePost({ lang: "en", body: EN_BODY.replace("## A worked example", `## A worked example\n\n${s}\n`) });
  const trWith = (s: string) => makePost({ lang: "tr", body: TR_BODY.replace("## Çalışılmış örnek", `## Çalışılmış örnek\n\n${s}\n`) });
  const mismatch = (enS: string, trS: string) => only(run([enWith(enS), trWith(trS)]), "translation/prose-money-mismatch");

  it.each([
    ["Microsoft invested $1 billion in Acme in 2019.", "Microsoft, 2019'da Acme'ye 1 milyar dolar yatırdı."],
    ["Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye 13 milyar dolar yatırdı."],
    ["Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye 13 milyar ABD doları yatırdı."],
    ["Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye 13 milyar dolarlık yatırım yaptı."],
    ["Acme committed $250B to the cloud.", "Acme buluta 250 milyar dolar ayırdı."],
    ["Acme raised $6.6bn.", "Acme 6,6 milyar dolar topladı."],
    ["Acme raised $500 million.", "Acme 500 milyon dolar topladı."],
    ["Acme plans $1.25 trillion of spending.", "Acme 1,25 trilyon dolarlık harcama planlıyor."],
    ["Microsoft invested $1 billion.", "Microsoft 1 milyar $ yatırdı."],
    ["Microsoft invested $1 billion.", "Microsoft $1 milyar yatırdı."],
    ["Microsoft invested 13 billion dollars.", "Microsoft 13 milyar dolar yatırdı."],
  ])("matches: %s | %s", (enS, trS) => {
    expect(mismatch(enS, trS)).toEqual([]);
  });

  it("still reports a real mismatch, with scaled values in the message", () => {
    const [issue] = mismatch("Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye 10 milyar dolar yatırdı.");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/only in en \[13000000000\]/);
    expect(issue?.message).toMatch(/only in tr \[10000000000\]/);
  });

  it("an amount in one language only is still reported", () => {
    expect(mismatch("Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye yatırım yaptı.")).toHaveLength(1);
    expect(mismatch("Microsoft invested in Acme.", "Microsoft, Acme'ye 13 milyar dolar yatırdı.")).toHaveLength(1);
  });

  it("$13 billion is not $13", () => {
    expect(mismatch("Microsoft invested $13 billion in Acme.", "Microsoft, Acme'ye 13 $ yatırdı.")).toHaveLength(1);
  });
});

describe("sourcing/price-contradiction ignores scaled amounts", () => {
  const contradictions = (lang: "en" | "tr", s: string) =>
    run([makePost({ lang, body: (lang === "en" ? EN_BODY : TR_BODY).replace(lang === "en" ? "## A worked example" : "## Çalışılmış örnek", (m) => `${m}\n\n${s}\n`) })]).filter(
      (i) => i.ruleId === "sourcing/price-contradiction",
    );

  it.each([
    ["en", "Acme One's maker raised $6.6B / $157B in its last round."],
    ["en", "Acme One input: $13 billion of compute was committed by Microsoft."],
    ["en", "Acme One output is backed by a $13 billion input from Microsoft."],
    ["tr", "Acme One'ın üreticisi 6,6 milyar $ / 157 milyar $ topladı."],
    ["tr", "Acme One girdi fiyatı değil, 13 milyar dolar yatırım."],
  ] as const)("%s: %s", (lang, s) => {
    expect(contradictions(lang, s)).toEqual([]);
  });

  it("a wrong per-token price in the same sentence is still caught", () => {
    expect(contradictions("en", "Backed by $13 billion from Microsoft, Acme One costs $3 / $8.")).toHaveLength(1);
    expect(contradictions("tr", "Microsoft'un 13 milyar dolarlık desteğiyle Acme One 3 $ / 8 $ tutuyor.")).toHaveLength(1);
  });
});
