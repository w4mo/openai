// Builds one content tree into its own export folder, exactly like
// tests/edge/build-fixtures.mjs does (next build with CONTENT_DIR and
// NEXT_EXPORT_DIR, then the npm `postbuild` steps on that folder). Never
// touches out/. Builds share .next, so call it sequentially.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = (n) => path.join(WEB_DIR, "node_modules", ".bin", n);

/** Returns { exitCode, durationMs, output, steps: { prune, finalize404, og } }. */
export function buildExport({ contentDir, outDir, log, env = {} }) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const e = { ...process.env, CONTENT_DIR: contentDir, NEXT_EXPORT_DIR: path.relative(WEB_DIR, outDir), NEXT_TELEMETRY_DISABLED: "1", ...env };
  delete e.CONTENT_INCLUDE_DRAFTS;
  delete e.NODE_ENV;
  const started = Date.now();
  const r = spawnSync(bin("next"), ["build"], { cwd: WEB_DIR, env: e, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let output = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\nspawn error: ${r.error.message}` : ""}`;
  const steps = { prune: null, finalize404: null, og: null };
  if (r.status === 0) {
    const run = (name, cmd, args) => {
      const s = spawnSync(cmd, args, { cwd: WEB_DIR, env: e, encoding: "utf8" });
      output += `\n--- ${name} (exit ${s.status}) ---\n${s.stdout ?? ""}${s.stderr ?? ""}`;
      return s.status;
    };
    steps.prune = run("prune-placeholders", process.execPath, [path.join(WEB_DIR, "scripts", "prune-placeholders.mjs"), outDir]);
    steps.finalize404 = run("finalize-404", process.execPath, [path.join(WEB_DIR, "scripts", "finalize-404.mjs"), outDir]);
    steps.og = run("generate-og", bin("tsx"), ["scripts/generate-og.ts", outDir]);
  }
  fs.writeFileSync(log, output);
  const failedStep = Object.values(steps).some((s) => s !== null && s !== 0);
  return { exitCode: r.status === 0 && failedStep ? 1 : (r.status ?? -1), durationMs: Date.now() - started, output, steps };
}
