import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS, pageType, parseRange } from "../../../../scripts/check-budget.mjs";

const FONTS = path.resolve(__dirname, "../fonts");
const source = fs.readFileSync(path.resolve(__dirname, "../fonts.ts"), "utf8");

describe("Turkish latin-ext subsets", () => {
  it("are tiny (the full latin-ext files are 42-85 KB each and must not load on Turkish pages)", () => {
    for (const f of ["inter-latin-ext-tr.woff2", "source-serif-4-latin-ext-tr.woff2"]) {
      expect(fs.statSync(path.join(FONTS, f)).size).toBeLessThan(8 * 1024);
    }
  });

  it("are declared after the full latin-ext face, so they win for Ğ ğ İ Ş ş ₺", () => {
    for (const [full, tr] of [
      ["interLatinExt = ", "interLatinExtTr = "],
      ["serifLatinExt = ", "serifLatinExtTr = "],
    ]) {
      expect(source.indexOf(full)).toBeGreaterThan(-1);
      expect(source.indexOf(tr)).toBeGreaterThan(source.indexOf(full));
    }
    const ranges = [...source.matchAll(/unicode-range", value: "(U\+011E[^"]*)"/g)].map((m) => m[1]);
    expect(ranges).toHaveLength(2);
    for (const r of ranges) {
      const cps = parseRange(r).flatMap(([lo, hi]: number[]) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i));
      for (const ch of "ĞğİŞş₺") expect(cps).toContain(ch.codePointAt(0));
    }
  });
});

describe("build budget helpers", () => {
  it("parses unicode-range forms, including wildcards", () => {
    expect(parseRange("U+0-FF, U+131, U+1F??")).toEqual([[0, 255], [0x131, 0x131], [0x1f00, 0x1fff]]);
  });

  it("classifies page types", () => {
    expect(pageType("/")).toBe("home");
    expect(pageType("/tr/page/2")).toBe("home");
    expect(pageType("/tr/openai")).toBe("hub");
    expect(pageType("/openai/page/2")).toBe("hub");
    expect(pageType("/blog/some-post")).toBe("article");
    expect(pageType("/tr/models/gpt-5")).toBe("model");
    expect(pageType("/compare")).toBe("compare");
    expect(pageType("/pricing")).toBe("other");
    expect(Object.keys(BUDGETS)).toContain("hub");
  });
});
