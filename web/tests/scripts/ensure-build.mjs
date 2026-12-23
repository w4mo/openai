// Builds the real site (`npm run build`) when out/ is missing or older than
// any input (src/, content/, public/, scripts/, configs). Used by test:smoke.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const contentRoot = process.env.CONTENT_DIR ? path.resolve(WEB, process.env.CONTENT_DIR) : path.resolve(WEB, "../content");
const stamp = path.join(WEB, "out", "index.html");
const inputs = ["src", "public", "scripts", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json"].map((p) => path.join(WEB, p));
inputs.push(contentRoot);

function newest(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  let max = st.mtimeMs;
  for (const e of fs.readdirSync(p)) max = Math.max(max, newest(path.join(p, e)));
  return max;
}

let reason = null;
if (!fs.existsSync(stamp)) reason = "out/ is missing";
else {
  const built = fs.statSync(stamp).mtimeMs;
  const stale = inputs.find((p) => newest(p) > built);
  if (stale) reason = `${path.relative(WEB, stale) || stale} changed after the last build`;
}

if (!reason) {
  console.log("ensure-build: out/ is up to date");
  process.exit(0);
}
console.log(`ensure-build: building because ${reason}`);
const r = spawnSync("npm", ["run", "build"], { cwd: WEB, stdio: "inherit" });
process.exit(r.status ?? 1);
