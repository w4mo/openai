import { describe, expect, it } from "vitest";
import { EN_BODY, TR_BODY, ids, makePost, run } from "./helpers";

const en = (o = {}) => makePost({ lang: "en", ...o });
const tr = (o = {}) => makePost({ lang: "tr", ...o });
const has = (issues: { ruleId: string }[], id: string) => ids(issues as never).includes(id);
const trWith = (para: string) => tr({ body: TR_BODY.replace("## Çalışılmış örnek", `## Çalışılmış örnek\n\n${para}\n`) });

describe("price contradictions: Turkish phrasings and which model owns a price", () => {
  it("flags a wrong per-million price written as 'milyon girdi tokeni için X $'", () => {
    expect(has(run([trWith("Acme One'ın fiyatı milyon girdi tokeni için 2,50 $.")]), "sourcing/price-contradiction")).toBe(true);
    expect(has(run([trWith("Acme One'ın fiyatı milyon çıktı tokeni başına 9 $.")]), "sourcing/price-contradiction")).toBe(true);
    expect(has(run([trWith("Acme One'ın fiyatı milyon girdi tokeni için 2 $.")]), "sourcing/price-contradiction")).toBe(false);
  });

  it("keeps a pair with the model it follows when the next clause names another model", () => {
    // Beta Mini is 0,10 / 0,50: a correct pair must not be charged to Acme One or the reverse.
    const ok = trWith("Beta Mini için 0,10 $ / 0,50 $; Acme One için 2 $ / 8 $.");
    expect(has(run([ok]), "sourcing/price-contradiction")).toBe(false);
    const wrong = trWith("Beta Mini için 0,10 $ / 0,50 $; Acme One için 3 $ / 8 $.");
    const issue = run([wrong]).find((i) => i.ruleId === "sourcing/price-contradiction");
    expect(issue?.message).toMatch(/"Acme One"/);
  });

  it("assigns a pair written before its model across clauses to the model after it", () => {
    const body = EN_BODY.replace("## A worked example", "## A worked example\n\n$2 / $8 for Acme One; $0.10 / $0.50 for Beta Mini.\n");
    expect(has(run([en({ body })]), "sourcing/price-contradiction")).toBe(false);
    const wrong = EN_BODY.replace("## A worked example", "## A worked example\n\n$2 / $8 for Acme One; $0.30 / $0.50 for Beta Mini.\n");
    expect(run([en({ body: wrong })]).find((i) => i.ruleId === "sourcing/price-contradiction")?.message).toMatch(/"Beta Mini"/);
  });
});

describe("verdict negation", () => {
  const cmp = (lang: "en" | "tr", para: string) => makePost({ lang, type: "comparison", body: (lang === "en" ? EN_BODY : TR_BODY) + `\n${para}\n` });
  it("accepts negations of leader/winner language, inflected Turkish verbs included", () => {
    expect(has(run([cmp("en", "There is no clear leader on these pages.")]), "claims/winner-verdict")).toBe(false);
    expect(has(run([cmp("tr", "Bu karşılaştırma bir kazanan seçmiyor.")]), "claims/winner-verdict")).toBe(false);
    expect(has(run([cmp("tr", "Bu sayfa kazanan ilan etmemektedir.")]), "claims/winner-verdict")).toBe(false);
  });
  it("still flags real verdicts", () => {
    expect(has(run([cmp("en", "Acme One is the clear winner.")]), "claims/winner-verdict")).toBe(true);
    expect(has(run([cmp("tr", "Kazanan Acme One.")]), "claims/winner-verdict")).toBe(true);
  });
});
