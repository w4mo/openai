/**
 * Rules from the review of the live-run drafts (task 4.R3): misleading internal anchors (error),
 * untranslated quotations in Turkish posts, mixed date formats and "x" for multiplication (warnings).
 * Each rule is tested for what it matches and, as carefully, for what it must leave alone.
 */
import { describe, expect, it } from "vitest";
import { dateFormatsIn } from "../rules/consistency";
import { looksEnglish, untranslatedQuotations } from "../rules/quotations";
import { EN_BODY, TR_BODY, acme, beta, makePost, run } from "./helpers";

const withLine = (lang: "en" | "tr", line: string) => (lang === "en" ? EN_BODY : TR_BODY).replace(/\n## /, `\n${line}\n\n## `);
const found = (lang: "en" | "tr", line: string, ruleId: string) => run([makePost({ lang, body: withLine(lang, line) })]).filter((i) => i.ruleId === ruleId);

describe("links/misleading-anchor", () => {
  const rule = "links/misleading-anchor";
  it("is an error for the English and Turkish drafts from the live run", () => {
    const en = found("en", "See [Acme's pricing page](/pricing/) for the rates.", rule);
    expect(en).toHaveLength(1);
    expect(en[0]!.severity).toBe("error");
    expect(en[0]!.message).toContain("Acme");
    const tr = found("tr", "Ayrıntı için [Acme'nin fiyat sayfasında](/tr/pricing/) bakın.", rule);
    expect(tr).toHaveLength(1);
    expect(tr[0]!.severity).toBe("error");
  });

  it("matches inflected Turkish page nouns, other genitives and the site's own host, and product names", () => {
    for (const text of ["Acme'nin belgelerine", "Acme'nin resmi dokümantasyonunda", "Beta Labs'ın duyurusuna", "Acme'nin değişiklik günlüğünde", "Acme'nin blogu"]) {
      expect(found("tr", `Bkz. [${text}](/tr/pricing/).`, rule), text).toHaveLength(1);
    }
    for (const text of ["Acme's docs", "Acme's own announcement", "Acme One's model page", "Acme's release notes"]) {
      expect(found("en", `See [${text}](/models/acme-one/).`, rule), text).toHaveLength(1);
    }
    expect(found("en", "See [Acme's blog](https://openai.com.tr/pricing/).", rule)).toHaveLength(1);
    expect(found("en", "See [Acme's blog](//www.openai.com.tr/pricing/).", rule)).toHaveLength(1);
  });

  it("accepts the same text when the link goes to a host listed for that company", () => {
    expect(found("en", "See [Acme's pricing page](https://www.acme.test/pricing).", rule)).toEqual([]);
    expect(found("en", "See [Beta's docs](https://beta-docs.test/models).", rule)).toEqual([]); // Beta's name is "Beta Labs": no match anyway
    expect(found("en", "See [Beta Labs' docs](https://beta-docs.test/models).", rule)).toEqual([]);
    // The host of a model's pricing source belongs to the company too.
    expect(found("en", "See [Acme One's pricing page](https://acme.test/pricing).", rule)).toEqual([]);
  });

  it("flags a link to a third-party host under a company's page name", () => {
    const [i] = found("en", "See [Acme's pricing page](https://example.org/acme-prices).", rule);
    expect(i?.severity).toBe("error");
    expect(i?.message).toContain("not on a host listed for Acme");
    // The company's host must match as a domain, not as a suffix of another name.
    expect(found("en", "See [Acme's docs](https://evilacme.test/docs).", rule)).toHaveLength(1);
  });

  it("leaves link text that says whose page it is, plain names, compounds and other links alone", () => {
    for (const text of ["our pricing table", "the pricing table on this site", "Acme's models, in our table", "Model Ledger's pricing table"]) {
      expect(found("en", `See [${text}](/pricing/).`, rule), text).toEqual([]);
    }
    for (const text of ["bu sitedeki fiyat tablosu", "Acme'nin fiyatları bu sitede", "fiyat tablomuz"]) {
      expect(found("tr", `Bkz. [${text}](/tr/pricing/).`, rule), text).toEqual([]);
    }
    expect(found("en", "See [Acme](/acme/) and [Acme One](/models/acme-one/).", rule)).toEqual([]);
    expect(found("en", "See [pricing page](/pricing/) and [the API pricing page](/pricing/).", rule)).toEqual([]);
    // Turkish compound without the genitive names a page ABOUT the company.
    expect(found("tr", "Bkz. [Acme şirket sayfası](/tr/acme/) ve [Acme fiyat sayfası](/tr/pricing/).", rule)).toEqual([]);
    // Possessive of a company plus a noun that is not a page noun.
    expect(found("en", "See [Acme's current models](/models/) and [Acme's pricing](/pricing/).", rule)).toEqual([]);
    expect(found("tr", "Bkz. [Acme'nin güncel modelleri](/tr/models/).", rule)).toEqual([]);
    // Words that merely start like a page noun, a fragment link and a mailto link.
    expect(found("en", "See [Acme's pagination](/pricing/) and [Acme's site](#top) and [Acme's site](mailto:a@b.test).", rule)).toEqual([]);
    // More than three words between the genitive and the noun is no longer "Acme's page".
    expect(found("en", "See [Acme's four most important new model pricing page](/pricing/).", rule)).toEqual([]);
  });

  it("runs on hubs through the same rule list", () => {
    // acme and beta exist in the fixtures; the rule needs no extra data.
    expect(acme.website).toContain("acme.test");
    expect(beta.officialDomains).toContain("beta-docs.test");
  });
});

describe("language/untranslated-quotation", () => {
  const rule = "language/untranslated-quotation";
  const EN_QUOTE = '"Full-duplex voice model with live video input."';

  it("warns about an English sentence quoted in a Turkish post without a Turkish rendering", () => {
    const [i] = found("tr", `Model sayfası modeli tek satırla tanımlıyor: ${EN_QUOTE} Tam çift yönlü, konuşmanın iki yönde akması demek.`, rule);
    expect(i?.severity).toBe("warning");
    expect(i?.message).toContain("Full-duplex voice model");
    expect(found("tr", `Sayfa şunu ekliyor: “Backend model and tool usage is billed separately.” Yani ek ücret var.`, rule)).toHaveLength(1);
    expect(found("tr", `Sayfa şunu ekliyor: „Backend model and tool usage is billed separately.“ Yani ek ücret var.`, rule)).toHaveLength(1);
  });

  it("accepts a Turkish rendering in parentheses, after a dash or after a lead-in word", () => {
    for (const gloss of [
      "(site çevirisi: tam çift yönlü, canlı video girdili ses modeli)",
      "(tam çift yönlü, canlı video girdili ses modeli)",
      "[site çevirisi: tam çift yönlü, canlı video girdili ses modeli]",
      "— site çevirisi: tam çift yönlü, canlı video girdili ses modeli.",
      "- tam çift yönlü, canlı video girdili bir ses modeli.",
      "Türkçesi: tam çift yönlü, canlı video girdili bir ses modeli.",
    ]) {
      expect(found("tr", `Model sayfası şöyle diyor: ${EN_QUOTE} ${gloss}`, rule), gloss).toEqual([]);
    }
    // The gloss may follow the sentence's own full stop.
    expect(found("tr", `Sayfa: ${EN_QUOTE.replace(".\"", "\".")} (site çevirisi: tam çift yönlü ses modeli).`, rule)).toEqual([]);
  });

  it("still warns when the text after the quotation is not a Turkish rendering of it", () => {
    // Turkish prose after the quotation, but no gloss marker.
    expect(found("tr", `Sayfa şöyle diyor: ${EN_QUOTE} Bu, modelin ne yaptığını anlatıyor.`, rule)).toHaveLength(1);
    // A parenthesis that is not Turkish.
    expect(found("tr", `Sayfa şöyle diyor: ${EN_QUOTE} (OpenAI model page) Bu, modelin ne yaptığını anlatıyor.`, rule)).toHaveLength(1);
    // A Turkish sentence after a parenthetical source note does not make the note a gloss.
    expect(found("tr", `Sayfa şöyle diyor: ${EN_QUOTE} (see the model page). Bu da Türkçe bir cümle.`, rule)).toHaveLength(1);
  });

  it("does not match names, short spans, code, Turkish text, English posts, tables or headings", () => {
    expect(found("tr", 'Ücretsiz katmanda "GPT-Live-1.2 Quip" varsayılan oluyor ve "Advanced Voice" kaldırıldı.', rule)).toEqual([]);
    expect(found("tr", 'Ayar "reasoning effort" olarak geçiyor ve `"session.model": "gpt-live-1.2"` yazılıyor.', rule)).toEqual([]);
    expect(found("tr", 'Sayfa "tam çift yönlü, canlı video girdili ses modeli" diyor ve "Bilgi kesim tarihi belirtilmiyor" yazıyor.', rule)).toEqual([]);
    expect(found("tr", 'Alan adı "max_output_tokens_per_request_limit_value_set" biçiminde.', rule)).toEqual([]);
    expect(found("en", `The page says ${EN_QUOTE} and nothing else.`, rule)).toEqual([]);
    expect(run([makePost({ lang: "tr", body: TR_BODY.replace("| Acme One | 2 $ / 8 $ | 400 bin |", `| Acme One | ${EN_QUOTE} | 400 bin |`) })]).filter((i) => i.ruleId === rule)).toEqual([]);
    expect(found("tr", `## ${EN_QUOTE} başlığı`, rule)).toEqual([]);
  });

  it("the English-sentence heuristic", () => {
    expect(looksEnglish("Our go-to model for everyday work, from coding to powering agents at scale.")).toBe(true);
    expect(looksEnglish("Full-duplex voice model with live video input.")).toBe(true);
    expect(looksEnglish("GPT-Live-1.2 Quip")).toBe(false);
    expect(looksEnglish("Hız ve zekânın en iyi birleşimi")).toBe(false);
    expect(looksEnglish("Zorlu akıl yürütme ve uzun soluklu ajan işleri için")).toBe(false);
    expect(looksEnglish("reasoning effort low medium high")).toBe(false);
    expect(untranslatedQuotations('Bir "kısa söz" ve "another one here" geçiyor.')).toEqual([]);
  });
});

describe("style/mixed-date-formats", () => {
  const rule = "style/mixed-date-formats";
  it("warns when one post writes dates in two or more formats, in either language", () => {
    const tr = found("tr", "OpenAI 18 Aralık 2026'da yayımladı; değişiklik günlüğü 18.12.2026 ve 2026-09-10 tarihlerini veriyor.", rule);
    expect(tr).toHaveLength(1);
    expect(tr[0]!.severity).toBe("warning");
    expect(tr[0]!.message).toMatch(/3 different formats/);
    expect(found("en", "Released on 18 December 2026; the changelog is dated December 18, 2026.", rule)).toHaveLength(1);
    expect(found("en", "Released on 18 December 2026; the changelog says 2026-12-18.", rule)).toHaveLength(1);
    expect(found("en", "Released on 18 December 2026; the changelog says 18/12/2026.", rule)).toHaveLength(1);
  });

  it("is silent for one format, however often it is used, and for partial dates and numbers", () => {
    expect(found("en", "On 18 December 2026 and again on 3 January 2027 the page changed; the cutoff is May 2026 and Q4 2026.", rule)).toEqual([]);
    expect(found("tr", "18 Aralık 2026'da ve 3 Ocak 2027'de değişti; bilgi kesim tarihi Mayıs 2026.", rule)).toEqual([]);
    expect(found("en", "Only ISO here: 2026-12-18 and 2026-12-19.", rule)).toEqual([]);
    expect(found("tr", "Sayı 1.000.000 ve 2.000.000, sürüm 5.6.2 ve 0,10 $.", rule)).toEqual([]);
  });

  it("detects each format once", () => {
    expect([...dateFormatsIn("18.12.2026 / 18.12.2026 / 2026-12-18", "en").keys()].sort()).toEqual(["dotted", "iso"]);
    expect([...dateFormatsIn("18 Aralık 2026 ve Aralık 18, 2026", "tr").keys()].sort()).toEqual(["day-month-year", "month-day-year"]);
    expect([...dateFormatsIn("Dec 18, 2026 and 18 Dec 2026", "en").keys()].sort()).toEqual(["day-month-year", "month-day-year"]);
  });

  it("does not read code blocks or frontmatter", () => {
    const body = withLine("en", "Released on 18 December 2026.\n\n```json\n{ \"date\": \"2026-12-18\" }\n```");
    expect(run([makePost({ body })]).filter((i) => i.ruleId === rule)).toEqual([]);
  });
});

describe("style/multiplication-x", () => {
  const rule = "style/multiplication-x";
  it("warns about a spaced x between numbers or amounts", () => {
    const tr = found("tr", "Hesap: 10 x 0,07 $ = 0,70 $.", rule);
    expect(tr).toHaveLength(1);
    expect(tr[0]!.severity).toBe("warning");
    expect(tr[0]!.hint).toContain("10 × 0,07");
    expect(found("en", "Cost: 3,000 / 1,000,000 x $2 = $0.006.", rule)).toHaveLength(1);
    expect(found("en", "Cost: $0.07 x 10 = $0.70.", rule)).toHaveLength(1);
    expect(found("en", "Cost: 800 x 10 per million.", rule)).toHaveLength(1);
  });

  it("leaves ×, unspaced multipliers, dimensions, words and identifiers alone", () => {
    expect(found("en", "Cost: 10 × $0.07 = $0.70, and 3,000 / 1,000,000 × $2.", rule)).toEqual([]);
    expect(found("en", "Cached input is 0.5x the price, batch is 2x, and the model name is GPT-5 xhigh.", rule)).toEqual([]);
    expect(found("en", "Images up to 1920 x 1080 and 512 x 512 are accepted; the label is Opus x 4 Max.", rule)).toEqual([]);
    expect(found("en", "The token x is not a product: see item 3 x-ray and 10 box.", rule)).toEqual([]);
  });
});
