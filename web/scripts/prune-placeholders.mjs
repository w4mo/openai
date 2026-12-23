// Deletes static-export output generated for the placeholder param that
// dynamic routes emit when their list is empty (see src/views/shared/params.ts
// and continuationParams in src/views/shared/pagination.tsx), then removes the
// directories this leaves empty (e.g. out/page/ when the home feed has a
// single page), so no empty route folder remains in the export.
import fs from "node:fs";
import path from "node:path";

const PLACEHOLDER = "__none__";
const outDir = path.resolve(process.argv[2] ?? "out");
if (!fs.existsSync(outDir)) process.exit(0);

let removed = 0;
function walk(dir) {
  let touched = false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.name.includes(PLACEHOLDER)) {
      fs.rmSync(abs, { recursive: true, force: true });
      removed++;
      touched = true;
    } else if (entry.isDirectory()) {
      if (walk(abs) && fs.readdirSync(abs).length === 0) {
        fs.rmdirSync(abs);
        removed++;
        touched = true;
      }
    }
  }
  return touched;
}
walk(outDir);
if (removed > 0) console.log(`prune-placeholders: removed ${removed} placeholder path(s) from ${outDir}`);
