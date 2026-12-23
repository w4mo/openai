/**
 * Renders an `OgCard` to a 1200x630 PNG with satori (layout to SVG) and
 * resvg (SVG to PNG). Node only; imported by scripts/generate-og.ts, never by
 * the Next app.
 *
 * Fonts come from the installed `@fontsource/inter` and
 * `@fontsource/source-serif-4` packages (SIL OFL 1.1, latin + latin-ext so the
 * Turkish letters ı İ ş ğ ç ö ü â render), read from disk: no network.
 *
 * Text is wrapped here, not by satori: we measure glyph advances with the same
 * font files, pick the largest font size from a fixed ladder whose lines fit
 * the line budget, and emit each line as its own non-wrapping row. Nothing can
 * overflow or be clipped; at the smallest size an overlong title is cut at a
 * word boundary with an ellipsis.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import opentype from "opentype.js";
import satori from "satori";
import { OG_HEIGHT, OG_WIDTH } from "@/lib/og-paths";
import { stripUnsupportedOg } from "./glyphs";
import type { OgCard } from "./plan";

/** Bump when the layout changes so cached PNGs are rebuilt. */
export const OG_RENDER_VERSION = "1";

const INK = "#191919";
const SOFT = "#6B6B6B";
const RULE = "#D9D9D9";
const PAD = 80;
const CONTENT_W = OG_WIDTH - PAD * 2; // 1040
/** Measured widths exclude kerning and hinting; keep a margin so a line never reaches the right padding. */
const SAFETY = 0.97;

/* -------------------------------------------------------------------------- */
/* Fonts                                                                      */
/* -------------------------------------------------------------------------- */

type Family = "Inter" | "Source Serif 4";
/** `name` is what satori sees; the latin-ext face is registered as "<family> Ext" and chained via `fontFamily`. */
type FontSpec = { family: Family; name: string; weight: 400 | 600 | 700; pkg: string; file: string };
const require_ = createRequire(path.join(process.cwd(), "package.json"));

const FONT_SPECS: FontSpec[] = (["latin", "latin-ext"] as const).flatMap((subset) => {
  const ext = subset === "latin-ext" ? " Ext" : "";
  return [
    { family: "Inter", name: `Inter${ext}`, weight: 400, pkg: "@fontsource/inter", file: `inter-${subset}-400-normal.woff` },
    { family: "Inter", name: `Inter${ext}`, weight: 700, pkg: "@fontsource/inter", file: `inter-${subset}-700-normal.woff` },
    { family: "Source Serif 4", name: `Source Serif 4${ext}`, weight: 600, pkg: "@fontsource/source-serif-4", file: `source-serif-4-${subset}-600-normal.woff` },
  ] satisfies FontSpec[];
});

/** CSS font stack for satori: latin first, latin-ext for the glyphs it lacks (Turkish İ ş ğ). */
const stack = (family: Family) => `${family}, ${family} Ext`;

type LoadedFont = FontSpec & { data: Buffer; parsed: opentype.Font };
let loaded: LoadedFont[] | null = null;

function fonts(): LoadedFont[] {
  if (loaded) return loaded;
  loaded = FONT_SPECS.map((spec) => {
    const dir = path.dirname(require_.resolve(`${spec.pkg}/package.json`));
    const data = fs.readFileSync(path.join(dir, "files", spec.file));
    const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    return { ...spec, data, parsed: opentype.parse(ab) };
  });
  return loaded;
}

/** Hash of the font files, part of the cache key. */
export function fontsFingerprint(): string {
  const h = createHash("sha256");
  for (const f of fonts()) h.update(f.data);
  return h.digest("hex");
}

/* -------------------------------------------------------------------------- */
/* Measuring and fitting text                                                 */
/* -------------------------------------------------------------------------- */

type Face = { name: Family; weight: FontSpec["weight"] };
const INTER_BOLD: Face = { name: "Inter", weight: 700 };
const INTER_REG: Face = { name: "Inter", weight: 400 };

/** Width in px of `text` set in `face` at `size` with `tracking` (em, usually negative). */
function measure(text: string, face: Face, size: number, tracking = 0): number {
  const candidates = fonts().filter((f) => f.family === face.name && f.weight === face.weight);
  let width = 0;
  for (const ch of text) {
    let font = candidates[0];
    for (const c of candidates) {
      if (c.parsed.charToGlyphIndex(ch) > 0) {
        font = c;
        break;
      }
    }
    const glyph = font.parsed.charToGlyph(ch);
    width += ((glyph.advanceWidth ?? 0) * size) / font.parsed.unitsPerEm + tracking * size;
  }
  return width;
}

/** Greedy word wrap; a single word wider than the line is split between characters. */
function wrap(text: string, face: Face, size: number, tracking: number, maxWidth: number): string[] {
  const fits = (s: string) => measure(s, face, size, tracking) <= maxWidth;
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    let rest = word;
    while (!fits(rest)) {
      let n = rest.length - 1;
      while (n > 1 && !fits(rest.slice(0, n))) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

type Fitted = { size: number; lines: string[] };

/**
 * Largest size in `ladder` at which `text` fits in `maxLines`; every step
 * shrinks the type. If even the smallest size overflows, clamp to `maxLines`
 * with an ellipsis.
 */
function fit(text: string, face: Face, tracking: number, ladder: number[], maxLines: (size: number) => number, width: number): Fitted {
  const maxWidth = width * SAFETY;
  for (const size of ladder) {
    const lines = wrap(text, face, size, tracking, maxWidth);
    if (lines.length <= maxLines(size)) return { size, lines };
  }
  const size = ladder[ladder.length - 1];
  const n = maxLines(size);
  const lines = wrap(text, face, size, tracking, maxWidth).slice(0, n);
  let last = lines[n - 1].replace(/[\s.,;:·-]+$/, "");
  while (last.includes(" ") && measure(`${last}…`, face, size, tracking) > maxWidth) last = last.slice(0, last.lastIndexOf(" "));
  while (last.length > 1 && measure(`${last}…`, face, size, tracking) > maxWidth) last = last.slice(0, -1);
  lines[n - 1] = `${last}…`;
  return { size, lines };
}

/** First of `options` that fits on one line at `size`, else the last one clamped with an ellipsis. */
function fitOneLine(options: string[], face: Face, size: number, width: number): string {
  const maxWidth = width * SAFETY;
  for (const o of options) if (measure(o, face, size) <= maxWidth) return o;
  let s = options[options.length - 1];
  while (s.length > 1 && measure(`${s}…`, face, size) > maxWidth) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/* -------------------------------------------------------------------------- */
/* Layout                                                                     */
/* -------------------------------------------------------------------------- */

type Node = { type: string; props: { style?: Record<string, string | number>; children?: Node[] | string } };
const box = (style: Record<string, string | number>, children?: Node[] | string): Node => ({
  type: "div",
  props: { style: { display: "flex", ...style }, children },
});

const TITLE_LADDER = [80, 72, 64, 56, 50, 46, 42];
const TITLE_TRACKING = -0.03;
const TITLE_LH = 1.1;
const RULE_Y = 528;
const TITLE_TOP = 150;

function wordmark(size: number, top: number): Node {
  return box(
    { position: "absolute", left: PAD, top, fontFamily: stack("Source Serif 4"), fontWeight: 600, fontSize: size, color: INK, letterSpacing: -0.01 * size },
    "Model Ledger",
  );
}

function footer(meta: string | undefined): Node[] {
  const out: Node[] = [box({ position: "absolute", left: PAD, top: RULE_Y, width: CONTENT_W, height: 1, background: RULE })];
  if (meta) {
    out.push(
      box({ position: "absolute", left: PAD, top: RULE_Y + 28, fontFamily: stack("Inter"), fontWeight: 400, fontSize: 26, color: SOFT, whiteSpace: "nowrap" }, meta),
    );
  }
  return out;
}

function layout(card: OgCard): Node {
  const children: Node[] = [];
  const hasPrices = !!card.prices?.length;

  if (card.variant === "default") {
    children.push(
      box({ position: "absolute", left: PAD, top: 150, fontFamily: stack("Source Serif 4"), fontWeight: 600, fontSize: 112, color: INK, letterSpacing: -0.015 * 112, whiteSpace: "nowrap" }, card.title),
    );
    const sub = fit(card.subtitle ?? "", INTER_REG, 0, [34], () => 3, 900);
    sub.lines.forEach((line, i) =>
      children.push(
        box({ position: "absolute", left: PAD, top: 310 + i * 48, fontFamily: stack("Inter"), fontWeight: 400, fontSize: sub.size, color: SOFT, whiteSpace: "nowrap" }, line),
      ),
    );
    children.push(...footer(card.lang === "tr" ? "Türkçe" : "English"));
  } else {
    children.push(wordmark(34, 64));
    // Model pages with prices leave room for the price block: two title lines at most.
    const maxLines = (size: number) => (hasPrices ? 2 : size >= 56 ? 3 : 4);
    const title = fit(card.title, INTER_BOLD, TITLE_TRACKING, TITLE_LADDER, maxLines, CONTENT_W);
    const lh = Math.round(title.size * TITLE_LH);
    title.lines.forEach((line, i) =>
      children.push(
        box(
          { position: "absolute", left: PAD, top: TITLE_TOP + i * lh, height: lh, fontFamily: stack("Inter"), fontWeight: 700, fontSize: title.size, color: INK, letterSpacing: TITLE_TRACKING * title.size, whiteSpace: "nowrap" },
          line,
        ),
      ),
    );
    let y = TITLE_TOP + title.lines.length * lh;
    if (card.subtitle) {
      const sub = fitOneLine([card.subtitle], INTER_REG, 36, CONTENT_W);
      children.push(box({ position: "absolute", left: PAD, top: y + 20, fontFamily: stack("Inter"), fontWeight: 400, fontSize: 36, color: SOFT, whiteSpace: "nowrap" }, sub));
      y += 20 + 44;
    }
    if (hasPrices) {
      card.prices!.forEach((p, i) =>
        children.push(
          box({ position: "absolute", left: PAD + i * 360, top: 380, flexDirection: "column" }, [
            box({ fontFamily: stack("Inter"), fontWeight: 400, fontSize: 24, color: SOFT, whiteSpace: "nowrap" }, p.label),
            box({ marginTop: 8, fontFamily: stack("Inter"), fontWeight: 700, fontSize: 64, color: INK, letterSpacing: -0.03 * 64, whiteSpace: "nowrap" }, p.value),
          ]),
        ),
      );
    }
    const metaOptions = [card.meta, ...(card.metaShort ?? [])].filter((m): m is string => !!m);
    children.push(...footer(metaOptions.length ? fitOneLine(metaOptions, INTER_REG, 26, CONTENT_W) : undefined));
  }

  return box({ position: "relative", width: OG_WIDTH, height: OG_HEIGHT, background: "#FFFFFF" }, children);
}

/* -------------------------------------------------------------------------- */
/* Render                                                                     */
/* -------------------------------------------------------------------------- */

/** The card with every character the embedded fonts lack removed (satori has no fallback: they would be tofu). */
function drawable(card: OgCard): OgCard {
  const clean = (s: string) => stripUnsupportedOg(s);
  return {
    ...card,
    title: clean(card.title),
    ...(card.subtitle !== undefined ? { subtitle: clean(card.subtitle) } : {}),
    ...(card.meta !== undefined ? { meta: clean(card.meta) } : {}),
    ...(card.metaShort ? { metaShort: card.metaShort.map(clean) } : {}),
    ...(card.prices ? { prices: card.prices.map((p) => ({ label: clean(p.label), value: clean(p.value) })) } : {}),
  };
}

export async function renderCard(card: OgCard): Promise<Buffer> {
  const svg = await satori(layout(drawable(card)) as unknown as Parameters<typeof satori>[0], {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: fonts().map((f) => ({ name: f.name, data: f.data, weight: f.weight, style: "normal" as const })),
  });
  return new Resvg(svg, { fitTo: { mode: "width", value: OG_WIDTH }, font: { loadSystemFonts: false } }).render().asPng();
}
