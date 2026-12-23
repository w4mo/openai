/** The hard-coded glyph ranges in og/glyphs.ts must equal what the embedded fonts really cover. */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import opentype from "opentype.js";
import { describe, expect, it } from "vitest";
import { hasOgGlyph, stripUnsupportedOg, unsupportedOgChars } from "@/lib/og/glyphs";

const req = createRequire(path.resolve(__dirname, "../../../package.json"));
const load = (file: string) => {
  const dir = path.dirname(req.resolve("@fontsource/inter/package.json"));
  const buf = fs.readFileSync(path.join(dir, "files", file));
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
};

describe("share-image glyph set", () => {
  it("matches the code points present in both weights of Inter (latin + latin-ext)", () => {
    const fonts = (w: number) => ["latin", "latin-ext"].map((s) => load(`inter-${s}-${w}-normal.woff`));
    const [r, b] = [fonts(400), fonts(700)];
    const has = (list: opentype.Font[], ch: string) => list.some((f) => f.charToGlyphIndex(ch) > 0);
    const wrong: string[] = [];
    for (let cp = 0x20; cp < 0x3000; cp++) {
      const ch = String.fromCodePoint(cp);
      if ((has(r, ch) && has(b, ch)) !== hasOgGlyph(ch)) wrong.push(cp.toString(16));
    }
    expect(wrong).toEqual([]);
  });

  it("strips emoji, Hebrew and Arabic but keeps Turkish letters and punctuation", () => {
    expect(stripUnsupportedOg("GPT 🚀 שלום مرحبا İstanbul ışğ — fiyatı")).toBe("GPT İstanbul ışğ — fiyatı");
    expect(unsupportedOgChars("a 👨‍👩‍👧 שלום")).toContain("שׁ".normalize("NFC")[0] ?? "ש");
    expect(unsupportedOgChars("Normal Türkçe başlık")).toEqual([]);
  });
});
