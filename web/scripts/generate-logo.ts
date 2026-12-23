/**
 * Renders the publisher logo used in structured data (`Organization.logo`):
 * a square serif "Model Ledger" wordmark on white, the same face and ink as
 * the share images' wordmark (src/lib/og/render.ts).
 *
 *   npx tsx scripts/generate-logo.ts            (writes public/logo.png)
 *
 * The PNG is committed; run this again only if the design changes. Google's
 * logo guidelines: at least 112x112 px, crawlable, a supported image format,
 * and it must read correctly on a plain white background.
 * https://developers.google.com/search/docs/appearance/structured-data/organization
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { LOGO_PATH, LOGO_SIZE } from "@/lib/structured-data/schema";

const require_ = createRequire(path.join(process.cwd(), "package.json"));
const fontDir = path.join(path.dirname(require_.resolve("@fontsource/source-serif-4/package.json")), "files");
const serif = fs.readFileSync(path.join(fontDir, "source-serif-4-latin-600-normal.woff"));

const SIZE = LOGO_SIZE;
const line = (text: string) => ({
  type: "div",
  props: { style: { display: "flex", fontSize: 150, lineHeight: 1.02, letterSpacing: -2.5 }, children: text },
});

const tree = {
  type: "div",
  props: {
    style: {
      display: "flex",
      flexDirection: "column",
      justifyContent: "center",
      alignItems: "flex-start",
      width: SIZE,
      height: SIZE,
      paddingLeft: 70,
      background: "#FFFFFF",
      color: "#191919",
      fontFamily: "Source Serif 4",
      fontWeight: 600,
    },
    children: [line("Model"), line("Ledger")],
  },
};

const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
  width: SIZE,
  height: SIZE,
  fonts: [{ name: "Source Serif 4", data: serif, weight: 600, style: "normal" }],
});
const png = new Resvg(svg, { fitTo: { mode: "width", value: SIZE }, font: { loadSystemFonts: false } }).render().asPng();
const target = path.resolve("public", LOGO_PATH.replace(/^\//, ""));
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, png);
console.log(`generate-logo: wrote ${path.relative(process.cwd(), target)} (${SIZE}x${SIZE}, ${png.length} bytes)`);
