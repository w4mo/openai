// `npm run test:seo` step 1: makes sure out/ is current (tests/scripts/ensure-build.mjs),
// then builds the SEO suite's fixture trees into build/seo/out/<name> (never
// out/) and writes build/seo/manifest.json. Never fails on a build result:
// the specs assert on the manifest, so every expectation is a named test.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as generators from "../fixtures/generators/seo.mjs";
import { buildExport } from "../support/fixture-build.mjs";
import { contentDirOf, FIXTURES_DIR, logOf, MANIFEST, outDirOf, SEO_DIR, SEO_FAILURES, SEO_FIXTURES, WEB_DIR } from "./fixtures.config.mjs";

const ensure = spawnSync(process.execPath, [path.join(WEB_DIR, "tests", "scripts", "ensure-build.mjs")], { cwd: WEB_DIR, stdio: "inherit" });
if (ensure.status !== 0) {
  console.error("seo: building the real site failed; see above");
  process.exit(ensure.status ?? 1);
}

fs.rmSync(SEO_DIR, { recursive: true, force: true });
fs.mkdirSync(SEO_DIR, { recursive: true });
const t0 = Date.now();
const manifest = { createdAt: new Date().toISOString(), fixtures: [], failures: [] };

function assemble(fx) {
  const dir = contentDirOf(fx.name);
  const src = path.join(FIXTURES_DIR, "content", fx.base);
  if (fx.entitiesOnly) fs.cpSync(path.join(src, "entities"), path.join(dir, "entities"), { recursive: true });
  else fs.cpSync(src, dir, { recursive: true });
  generators[fx.generate](dir);
  return dir;
}

for (const fx of SEO_FIXTURES) {
  const contentDir = assemble(fx);
  process.stdout.write(`seo: building fixture ${fx.name} ... `);
  const b = buildExport({ contentDir, outDir: outDirOf(fx.name), log: logOf(fx.name) });
  console.log(`${b.exitCode === 0 ? "ok" : `FAILED (exit ${b.exitCode}, see ${logOf(fx.name)})`} ${(b.durationMs / 1000).toFixed(1)}s`);
  manifest.fixtures.push({ name: fx.name, contentDir, outDir: outDirOf(fx.name), exitCode: b.exitCode, durationMs: b.durationMs, log: logOf(fx.name), tail: b.exitCode === 0 ? "" : b.output.slice(-4000) });
}

for (const fx of SEO_FAILURES) {
  const contentDir = assemble(fx);
  process.stdout.write(`seo: building failing case ${fx.name} ... `);
  const b = buildExport({ contentDir, outDir: outDirOf(fx.name), log: logOf(fx.name) });
  console.log(`${b.exitCode === 0 ? "BUILD SUCCEEDED (expected failure)" : `failed as expected (exit ${b.exitCode})`} ${(b.durationMs / 1000).toFixed(1)}s`);
  manifest.failures.push({ name: fx.name, contentDir, exitCode: b.exitCode, durationMs: b.durationMs, log: logOf(fx.name), output: b.output.slice(-30000) });
}

manifest.totalBuildMs = Date.now() - t0;
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`seo: ${manifest.fixtures.length} fixture build(s), ${manifest.failures.length} failing case(s) in ${(manifest.totalBuildMs / 1000).toFixed(1)}s`);
