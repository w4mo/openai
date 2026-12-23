// Turns the rendered Turkish not-found page into the Turkish 404 document.
//
// A static export emits a single 404 (app/global-not-found.tsx -> out/404.html).
// The Turkish one is rendered as the ordinary page src/app/tr/404/page.tsx
// (Turkish root layout, so <html lang="tr">, noindex). This step moves its HTML
// to out/tr/404.html, which nginx serves for unknown URLs under /tr/, and
// removes the route's directory (HTML and RSC payloads) so /tr/404/ is not a
// 200 URL. Run by `postbuild`, after prune-placeholders.
//
//   node scripts/finalize-404.mjs [outDir]
import fs from "node:fs";
import path from "node:path";

const outDir = path.resolve(process.argv[2] ?? "out");
if (!fs.existsSync(outDir)) process.exit(0);

const dir = path.join(outDir, "tr", "404");
const src = path.join(dir, "index.html");
const dest = path.join(outDir, "tr", "404.html");
if (!fs.existsSync(src)) {
  if (fs.existsSync(dest)) process.exit(0); // already finalized
  console.error(`finalize-404: ${path.relative(process.cwd(), src)} is missing; src/app/tr/404/page.tsx did not export`);
  process.exit(1);
}
fs.copyFileSync(src, dest);
fs.rmSync(dir, { recursive: true, force: true });
console.log(`finalize-404: wrote ${path.relative(process.cwd(), dest)}`);
