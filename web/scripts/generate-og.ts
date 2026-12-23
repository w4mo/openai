/**
 * Writes the social share images (1200x630 PNG) of the exported site.
 *
 *   tsx scripts/generate-og.ts [outDir]     (npm `postbuild` runs it after `next build`)
 *
 * outDir defaults to NEXT_EXPORT_DIR, else `out`. Content comes from the same
 * CONTENT_DIR the build used, so fixture builds get fixture images in their own
 * output folder; nothing is ever written to `public/`.
 *
 * Output is deterministic (same content, same bytes). Rendered PNGs are cached
 * in `.og-cache/` keyed by a hash of the card, the layout version, the font
 * files and the renderer versions, so unchanged pages are not re-rendered.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LANGS } from "@/lib/content/config";
import { createContentStore } from "@/lib/content/store";
import { OG_MAX_BYTES } from "@/lib/og-paths";
import { planOgImages } from "@/lib/og/plan";
import { fontsFingerprint, OG_RENDER_VERSION, renderCard } from "@/lib/og/render";

const outDir = path.resolve(process.argv[2] ?? process.env.NEXT_EXPORT_DIR ?? "out");
const cacheDir = path.resolve(process.env.OG_CACHE_DIR ?? ".og-cache");

if (!fs.existsSync(outDir)) {
  console.error(`generate-og: ${outDir} does not exist; run \`next build\` first`);
  process.exit(1);
}

const pkgVersion = (name: string) =>
  (JSON.parse(fs.readFileSync(path.resolve("node_modules", name, "package.json"), "utf8")) as { version: string }).version;

const started = Date.now();
const cards = planOgImages(createContentStore(), LANGS);
const salt = createHash("sha256")
  .update([OG_RENDER_VERSION, fontsFingerprint(), pkgVersion("satori"), pkgVersion("@resvg/resvg-js")].join("|"))
  .digest("hex");

fs.mkdirSync(cacheDir, { recursive: true });
let rendered = 0;
let written = 0;
let bytes = 0;
for (const card of cards) {
  const key = createHash("sha256").update(salt).update(JSON.stringify(card)).digest("hex").slice(0, 32);
  const cached = path.join(cacheDir, `${key}.png`);
  let png: Buffer;
  if (fs.existsSync(cached)) {
    png = fs.readFileSync(cached);
  } else {
    png = await renderCard(card);
    fs.writeFileSync(cached, png);
    rendered++;
  }
  if (png.length > OG_MAX_BYTES) throw new Error(`generate-og: ${card.path} is ${png.length} bytes (budget ${OG_MAX_BYTES})`);
  const target = path.join(outDir, card.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(png)) {
    fs.writeFileSync(target, png);
    written++;
  }
  bytes += png.length;
}

// Drop cache entries no current card uses, so the cache cannot grow without bound.
const keep = new Set(
  cards.map((c) => `${createHash("sha256").update(salt).update(JSON.stringify(c)).digest("hex").slice(0, 32)}.png`),
);
if (!process.env.CONTENT_DIR) {
  for (const f of fs.readdirSync(cacheDir)) if (!keep.has(f)) fs.rmSync(path.join(cacheDir, f), { force: true });
}

console.log(
  `generate-og: ${cards.length} image(s), ${(bytes / 1024).toFixed(0)} KB, ${rendered} rendered, ${cards.length - rendered} from cache, ` +
    `${written} written to ${path.relative(process.cwd(), outDir) || "."} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
);
