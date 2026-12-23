import { describe, expect, it } from "vitest";
import { dictionaries } from "../dictionaries";
import { firstInRange, firstWithin, META_DESCRIPTION_MAX, META_DESCRIPTION_MIN, META_TITLE_MAX } from "../fit";

describe("fit helpers", () => {
  it("firstWithin returns the first candidate that fits, else the shortest", () => {
    expect(firstWithin(["aaaa", "bb", "c"], 2)).toBe("bb");
    expect(firstWithin(["aaaa", "bbb"], 2)).toBe("bbb");
    expect(() => firstWithin([], 2)).toThrow();
  });

  it("firstInRange prefers an in-range candidate, then the longest under max, then the shortest", () => {
    expect(firstInRange(["aaaaaa", "aaaa", "aaa"], 3, 4)).toBe("aaaa");
    expect(firstInRange(["aaaaaa", "a", "aa"], 3, 4)).toBe("aa");
    expect(firstInRange(["aaaaaaa", "aaaaaa"], 3, 4)).toBe("aaaaaa");
  });
});

/**
 * Rule: a generated comparison title fits the 60-character `<title>` limit and
 * its meta description fits 120-160, whatever the entity names (from "o1" to
 * long multi-word names), in both languages and for both kinds. Different
 * pairs get different titles.
 */
describe("generated comparison metadata", () => {
  const names = ["o1", "o3", "GPT-5", "Meta", "OpenAI", "Kimi K3.1 Pro", "Claude Haiku 5.5", "Gemini 3.8 Flash-Lite", "Claude Sonnet 5.6 Preview"];
  const pairs = names.flatMap((a) => names.filter((b) => b !== a).map((b) => [a, b] as const));

  for (const lang of ["en", "tr"] as const) {
    const t = dictionaries[lang].pages;
    for (const kind of ["companies", "models"] as const) {
      it(`${lang} ${kind}: titles <= ${META_TITLE_MAX}, descriptions ${META_DESCRIPTION_MIN}-${META_DESCRIPTION_MAX}, titles unique`, () => {
        const titles = new Set<string>();
        for (const [a, b] of pairs) {
          const title = t.compare.title(a, b, kind);
          expect(title.length, title).toBeLessThanOrEqual(META_TITLE_MAX);
          expect(title.startsWith(a), title).toBe(true);
          titles.add(title);
          const d = t.compare.description({ a, b, kind, aModels: 14, bModels: 3 });
          expect(d.length, d).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN);
          expect(d.length, d).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
        }
        expect(titles.size).toBe(pairs.length);
      });
    }

    it(`${lang}: the comparisons index description fits for any count and does not depend on titles`, () => {
      for (const [companies, models] of [[0, 0], [1, 0], [0, 1], [11, 14], [120, 340]]) {
        const d = t.compareIndex.description({ companies, models });
        expect(d.length, d).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN);
        expect(d.length, d).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
      }
    });
  }

  it("uses the descriptive variant when the names leave room", () => {
    expect(dictionaries.en.pages.compare.title("o3", "GPT-5", "models")).toBe("o3 vs GPT-5: prices, context windows and specs");
    expect(dictionaries.tr.pages.compare.title("OpenAI", "Meta", "companies")).toBe("OpenAI ile Meta: modeller ve API fiyatları");
  });
});
