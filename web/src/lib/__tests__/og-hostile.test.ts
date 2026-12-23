/**
 * B: share images of hostile and extreme text (tests/fixtures/generators/seo.mjs
 * `writeHostilePosts` on top of the edge-cases fixture, plus the real content).
 *
 * satori is replaced by a recorder, so the test sees exactly the text rows the
 * renderer lays out (the renderer wraps and fits text itself, then hands one
 * non-wrapping row per line to satori). It asserts, per card:
 *   - no tofu: every visible character of every row has a glyph in one of the
 *     embedded fonts (Inter / Source Serif 4, latin + latin-ext); satori has
 *     no fallback font, so a missing glyph renders as an empty box or nothing;
 *   - no silent truncation of titles: every title up to the 110-character
 *     schema limit appears in full (no "…");
 *   - every row fits the 1040 px content width at its font size.
 * The real renderer (no mock) is exercised by the export checks
 * (scripts/check-html.mjs, tests/seo/metadata.spec.ts: 1200x630 PNG per page).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import opentype from "opentype.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { LANGS } from "@/lib/content/config";
import { createContentStore } from "@/lib/content/store";
import { planOgImages, type OgCard } from "@/lib/og/plan";
import { writeHostilePosts } from "../../../tests/fixtures/generators/seo.mjs";

type Row = { text: string; fontFamily: string; fontWeight: number; fontSize: number; left: number; letterSpacing: number };
const recorded: Row[][] = [];

vi.mock("satori", () => ({
  default: async (tree: unknown) => {
    const rows: Row[] = [];
    const walk = (n: { props?: { style?: Record<string, unknown>; children?: unknown } }) => {
      const kids = n?.props?.children;
      const style = n?.props?.style ?? {};
      if (typeof kids === "string") {
        rows.push({ text: kids, fontFamily: String(style.fontFamily ?? ""), fontWeight: Number(style.fontWeight ?? 400), fontSize: Number(style.fontSize ?? 0), left: Number(style.left ?? 0), letterSpacing: Number(style.letterSpacing ?? 0) });
      } else if (Array.isArray(kids)) kids.forEach(walk);
    };
    walk(tree as never);
    recorded.push(rows);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"></svg>';
  },
}));

const { renderCard } = await import("@/lib/og/render");

const WEB = path.resolve(__dirname, "../../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "og-hostile-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
fs.cpSync(path.join(WEB, "tests/fixtures/content/edge-cases"), tmp, { recursive: true });
writeHostilePosts(tmp);

const req = createRequire(path.join(WEB, "package.json"));
const fontFile = (pkg: string, file: string) => {
  const buf = fs.readFileSync(path.join(path.dirname(req.resolve(`${pkg}/package.json`)), "files", file));
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
};
const FONTS: Record<string, opentype.Font[]> = {
  "Inter:400": ["latin", "latin-ext"].map((s) => fontFile("@fontsource/inter", `inter-${s}-400-normal.woff`)),
  "Inter:700": ["latin", "latin-ext"].map((s) => fontFile("@fontsource/inter", `inter-${s}-700-normal.woff`)),
  "Source Serif 4:600": ["latin", "latin-ext"].map((s) => fontFile("@fontsource/source-serif-4", `source-serif-4-${s}-600-normal.woff`)),
};
const facesOf = (r: Row) => FONTS[`${r.fontFamily.split(",")[0].trim()}:${r.fontWeight}`] ?? [];
/** Characters that draw nothing (spaces, bidi and other format controls) cannot be tofu. */
const INVISIBLE = /[\s\p{Cf}]/u;

function missingGlyphs(r: Row): string[] {
  const faces = facesOf(r);
  return [...new Set([...r.text].filter((ch) => !INVISIBLE.test(ch) && !faces.some((f) => f.charToGlyphIndex(ch) > 0)))];
}
function width(r: Row): number {
  const faces = facesOf(r);
  let w = 0;
  for (const ch of r.text) {
    const f = faces.find((x) => x.charToGlyphIndex(ch) > 0) ?? faces[0];
    w += ((f.charToGlyph(ch).advanceWidth ?? 0) * r.fontSize) / f.unitsPerEm + r.letterSpacing;
  }
  return w;
}

async function rowsOf(card: OgCard): Promise<Row[]> {
  const png = await renderCard(card);
  expect(png.readUInt32BE(16), "PNG width").toBe(1200);
  expect(png.readUInt32BE(20), "PNG height").toBe(630);
  return recorded.at(-1)!;
}

const squash = (s: string) => s.replace(/\s+/g, "");

for (const [label, root] of [
  ["hostile fixture", tmp],
  ["real content", undefined],
] as const) {
  // The real library has ~470 share cards (3-4 s per test alone, more on a loaded machine): an
  // explicit timeout instead of vitest's 5 s default.
  describe(`share images: ${label}`, { timeout: 60_000 }, () => {
    const cards = planOgImages(createContentStore(root ? { root } : {}), LANGS);

    it("every character of every text row has a glyph in the embedded fonts (no tofu)", async () => {
      const bad: string[] = [];
      for (const card of cards) {
        for (const r of await rowsOf(card)) {
          const miss = missingGlyphs(r);
          if (miss.length) bad.push(`${card.path}: no glyph for ${miss.map((c) => `"${c}" U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(", ")} in "${r.text}"`);
        }
      }
      expect(bad).toEqual([]);
    });

    it("titles up to the 110-character limit are never truncated, and every row fits the content width", async () => {
      const bad: string[] = [];
      for (const card of cards.filter((c) => c.variant === "page")) {
        const rows = await rowsOf(card);
        // Title rows: bold Inter placed at the left padding (price values sit in a column box without `left`).
        const titleRows = rows.filter((r) => r.fontWeight === 700 && r.left === 80 && r.fontFamily.startsWith("Inter"));
        const shown = titleRows.map((r) => r.text).join(" ");
        if (shown.includes("…") || squash(shown) !== squash(card.title)) bad.push(`${card.path}: title "${card.title}" rendered as "${shown}"`);
        for (const r of rows) if (width(r) > 1040 + 1 && r.left >= 80) bad.push(`${card.path}: row "${r.text}" is ${Math.round(width(r))} px wide (max 1040)`);
      }
      expect(bad).toEqual([]);
    });
  });
}
