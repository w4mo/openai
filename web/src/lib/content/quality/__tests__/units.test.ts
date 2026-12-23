import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeBody } from "../analyze";
import { DEFAULT_QUALITY_CONFIG, mergeConfig } from "../config";
import { hostMatches, isOfficialUrl, normaliseUrl, officialDomainsOf } from "../domains";
import { bodyLanguageProblem, fieldLanguageProblem } from "../rules/language";
import { extractMoney, extractNumbers, jaccard, shingles, splitSentences } from "../text";
import { validateContent } from "../../repository";

describe("analyzeBody", () => {
  const body = `Lead paragraph here.

## One

Text with [a link](https://a.test/x) and [internal](/openai/) and **bold** words.[^n]

| a | b | c |
| - | - | - |
| 1 | 2 | 3 |

> Quoted text.

### Sub

- first
- second

[^n]: Note.
`;
  const a = analyzeBody(body, 10);

  it("finds headings with file line numbers, the lead, tables, lists, links and bold spans", () => {
    expect(a.headings.map((h) => [h.depth, h.text, h.line])).toEqual([
      [2, "One", 13],
      [3, "Sub", 23],
    ]);
    expect(a.lead?.text).toBe("Lead paragraph here.");
    expect(a.tables).toHaveLength(1);
    expect(a.tables[0]).toMatchObject({ columns: 3, dataRows: 1, source: "gfm" });
    expect(a.lists[0]!.items.map((i) => i.text)).toEqual(["first", "second"]);
    expect(a.links.map((l) => l.url)).toEqual(["https://a.test/x", "/openai/"]);
    expect(a.strongSpans.map((s) => s.text)).toEqual(["bold"]);
    expect(a.hasFootnotes).toBe(true);
    expect(a.blocks.find((b) => b.text === "Quoted text.")?.inQuote).toBe(true);
    expect(a.blocks.find((b) => b.text.startsWith("Text with"))?.hasCitation).toBe(true);
  });

  it("reads DataTable columns and rows from the literal props", () => {
    const t = analyzeBody(`Lead.\n\n<DataTable caption="c" columns={[{ key: "a", label: "A" }, { key: "b", label: "B" }]} rows={[{ a: "x", b: "1" }, { a: "y", b: "2" }]} />\n`);
    expect(t.tables[0]).toMatchObject({ source: "DataTable", columns: 2, dataRows: 2, header: ["A", "B"] });
    expect(t.tables[0]!.rows).toEqual([["x", "1"], ["y", "2"]]);
  });

  it("returns an empty analysis for unparsable MDX instead of throwing", () => {
    expect(analyzeBody("{ unclosed").headings).toEqual([]);
  });
});

describe("text helpers", () => {
  it("reads numbers in English and Turkish notation", () => {
    expect(extractNumbers("1.05M and 272,000 and 0.10")).toEqual([1.05, 272000, 0.1]);
    expect(extractNumbers("1,05 milyon ve 272.000 ve 0,10 ve 22.12.2026")).toEqual([1.05, 272000, 0.1, 22, 12, 2026]);
  });

  it("extracts money in both notations", () => {
    expect(extractMoney("$0.10 / $0.50 and $1,200").map((m) => m.value)).toEqual([0.1, 0.5, 1200]);
    expect(extractMoney("0,10 $ / 0,50 $ ve 1.200 $").map((m) => m.value)).toEqual([0.1, 0.5, 1200]);
    // 4.R1: a leading 0 is never a thousands group ("0,056 $" was read as 56).
    expect(extractMoney("0,056 $ ve 0,014 $ ve 0.056 $").map((m) => m.value)).toEqual([0.056, 0.014, 0.056]);
    expect(extractNumbers("1,050 and 0,050")).toEqual([1050, 0.05]);
  });

  it("splits sentences without breaking on decimals", () => {
    expect(splitSentences("It costs $0.10 / $0.50 per token. Next one is 5.6 times more! Yes.").map((s) => s.text.trim())).toEqual([
      "It costs $0.10 / $0.50 per token.",
      "Next one is 5.6 times more!",
      "Yes.",
    ]);
  });

  it("jaccard and shingles", () => {
    const a = shingles("one two three four five six seven eight", "en", 3);
    expect(jaccard(a, a)).toBe(1);
    expect(jaccard(a, shingles("completely different words in this other text here", "en", 3))).toBe(0);
  });
});

describe("domains", () => {
  it("matches hosts and subdomains, defaults to the website host", () => {
    expect(hostMatches("developers.openai.com", "openai.com")).toBe(true);
    expect(hostMatches("notopenai.com", "openai.com")).toBe(false);
    expect(officialDomainsOf({ website: "https://www.anthropic.com" })).toEqual(["anthropic.com"]);
    expect(officialDomainsOf({ website: "https://x.com", officialDomains: ["a.com"] })).toEqual(["a.com"]);
    expect(isOfficialUrl({ website: "https://openai.com" }, "https://platform.openai.com/docs")).toBe(true);
    expect(isOfficialUrl({ website: "https://openai.com" }, "https://evil-openai.com/docs")).toBe(false);
  });
  it("normalises URLs for duplicate detection", () => {
    expect(normaliseUrl("https://www.A.test/x/?utm_source=z#top")).toBe(normaliseUrl("https://a.test/x"));
  });
});

describe("language detection", () => {
  const en = "The price of the model is set by the vendor and it is listed on the page for each of the tiers that are available to the users of the API today.";
  const tr = "Modelin fiyatı sağlayıcı tarafından belirlenir ve her bir katman için sayfada listelenir; bu bilgi API kullanıcıları için bugün geçerli olan değerleri gösterir.";
  it("separates English from Turkish", () => {
    expect(bodyLanguageProblem(en.repeat(3), "en", 0.08, 1.5)).toBeNull();
    expect(bodyLanguageProblem(tr.repeat(3), "tr", 0.08, 1.5)).toBeNull();
    expect(bodyLanguageProblem(en.repeat(3), "tr", 0.08, 1.5)).toMatch(/English/);
    expect(bodyLanguageProblem(tr.repeat(3), "en", 0.08, 1.5)).toMatch(/Turkish/);
  });
  it("short fields", () => {
    expect(fieldLanguageProblem("Orbit 2 fiyatları ve bağlam penceresi", "en")).not.toBeNull();
    expect(fieldLanguageProblem("The price of the model and the context window", "tr")).not.toBeNull();
    expect(fieldLanguageProblem("OpenAI API fiyatları", "tr")).toBeNull();
    expect(fieldLanguageProblem("OpenAI API prices", "en")).toBeNull();
  });
});

describe("config", () => {
  it("merges partial overrides deeply", () => {
    const c = mergeConfig(DEFAULT_QUALITY_CONFIG, { words: { min: { guide: 10 } }, links: { minInternal: 5 } });
    expect(c.words.min.guide).toBe(10);
    expect(c.words.min.analysis).toBe(500);
    expect(c.links.minInternal).toBe(5);
    expect(c.links.severity).toBe("error");
  });
});

describe("validateContent wiring", () => {
  // Wiring only, so it runs on the two-post quality-base fixture: four validations of the real
  // library (80+ posts) took ~18 s under a loaded suite. The real library is checked whole by
  // repository.test.ts ("the real content/ folder has no errors") and `npm run content:check`.
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../../tests/fixtures/content/quality-base");
  const posts = ["en", "tr"].flatMap((l) => fs.readdirSync(path.join(root, "posts", l)).filter((f) => f.endsWith(".mdx"))).length;

  it("includes quality issues by default and skips them with quality: false", () => {
    expect(posts).toBeGreaterThanOrEqual(2);
    const withQ = validateContent({ root });
    const without = validateContent({ root, quality: false });
    // The fixture passes every quality error rule (incl. links/internal-min).
    expect(withQ.filter((i) => i.severity === "error")).toEqual([]);
    // An options object tunes the gate; an impossible minimum makes it report on every post.
    const strict = validateContent({ root, quality: { config: { links: { minInternal: 99 } } } });
    expect(strict.filter((i) => i.message.includes("resolved internal link")).length).toBe(posts);
    expect(strict.length).toBeGreaterThan(without.length);
    expect(validateContent({ root, quality: { config: { links: { minInternal: 99 } } } }).length).toBe(strict.length);
  }, 30_000);
});
