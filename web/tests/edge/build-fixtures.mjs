// Builds every edge-case fixture with `next build` into build/edge/out/<name>
// (never into out/), then writes build/edge/manifest.json for the specs.
//
// How the output is kept apart from out/: next.config.ts reads NEXT_EXPORT_DIR
// into `distDir`. With `output: "export"`, Next 16 treats a custom distDir as
// the export destination (build artifacts still go to .next), so each fixture
// exports to its own folder. Because .next is shared, builds run one at a time.
// After each successful build the same prune step as npm `postbuild` runs on
// that folder. Content comes from CONTENT_DIR (assembled under build/edge/content).
//
// This script never fails on a build result (exit 0); the specs assert on the
// manifest, so every expectation shows up as a named test.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateVolumePosts } from "../fixtures/generators/volume.mjs";
import {
  contentDirOf,
  EDGE_DIR,
  FAILURE_CASES,
  FIXTURES_DIR,
  logOf,
  MANIFEST,
  outDirOf,
  QUALITY_FAILURE_CASES,
  SUCCESS_FIXTURES,
  WEB_DIR,
} from "./fixtures.config.mjs";

const GENERATORS = { volume: generateVolumePosts };
const NEXT_BIN = path.join(WEB_DIR, "node_modules", ".bin", "next");
const REAL_OUT = path.join(WEB_DIR, "out");

function walkFiles(dir, base = dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(abs, base, acc);
    else acc.push(path.relative(base, abs));
  }
  return acc;
}

/** Fingerprint of out/ (paths, sizes, mtimes) to prove the edge builds never touch it. */
function fingerprint(dir) {
  if (!fs.existsSync(dir)) return null;
  const h = crypto.createHash("sha1");
  for (const rel of walkFiles(dir).sort()) {
    const st = fs.statSync(path.join(dir, rel));
    h.update(`${rel}\0${st.size}\0${st.mtimeMs}\n`);
  }
  return h.digest("hex");
}

function findPlaceholders(dir) {
  return walkFiles(dir).filter((rel) => rel.includes("__none__"));
}

function runBuild(name, contentDir) {
  const outDir = outDirOf(name);
  fs.rmSync(outDir, { recursive: true, force: true });
  const env = { ...process.env, CONTENT_DIR: contentDir, NEXT_EXPORT_DIR: path.relative(WEB_DIR, outDir), NEXT_TELEMETRY_DISABLED: "1" };
  delete env.CONTENT_INCLUDE_DRAFTS; // production behaviour: drafts excluded
  delete env.NODE_ENV;
  const started = Date.now();
  const r = spawnSync(NEXT_BIN, ["build"], { cwd: WEB_DIR, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\nspawn error: ${r.error.message}` : ""}`;
  fs.writeFileSync(logOf(name), output);
  return { exitCode: r.status ?? -1, durationMs: Date.now() - started, outDir, log: logOf(name), output };
}

fs.rmSync(EDGE_DIR, { recursive: true, force: true });
for (const d of ["out", "content", "logs"]) fs.mkdirSync(path.join(EDGE_DIR, d), { recursive: true });

const realOutBefore = fingerprint(REAL_OUT);
const manifest = { createdAt: new Date().toISOString(), realOutBefore, fixtures: [], failures: [] };
const t0 = Date.now();

for (const fx of SUCCESS_FIXTURES) {
  const contentDir = contentDirOf(fx.name);
  fs.cpSync(path.join(FIXTURES_DIR, "content", fx.name), contentDir, { recursive: true });
  if (fx.generate) GENERATORS[fx.generate](contentDir);
  process.stdout.write(`edge: building fixture ${fx.name} ... `);
  const b = runBuild(fx.name, contentDir);
  const placeholdersBeforePrune = b.exitCode === 0 ? findPlaceholders(b.outDir) : [];
  let pruneExit = null;
  let finalize404Exit = null;
  let ogExit = null;
  if (b.exitCode === 0) {
    const p = spawnSync(process.execPath, [path.join(WEB_DIR, "scripts", "prune-placeholders.mjs"), b.outDir], { encoding: "utf8" });
    pruneExit = p.status;
    // Same as npm `postbuild`: out/tr/404/index.html -> out/tr/404.html.
    const f = spawnSync(process.execPath, [path.join(WEB_DIR, "scripts", "finalize-404.mjs"), b.outDir], { encoding: "utf8" });
    finalize404Exit = f.status;
    fs.appendFileSync(b.log, `\n--- finalize-404 (exit ${f.status}) ---\n${f.stdout ?? ""}${f.stderr ?? ""}`);
    // Same as npm `postbuild`: share images for this fixture's content, into its own out dir (never public/).
    const og = spawnSync(path.join(WEB_DIR, "node_modules", ".bin", "tsx"), ["scripts/generate-og.ts", b.outDir], {
      cwd: WEB_DIR,
      env: { ...process.env, CONTENT_DIR: contentDir },
      encoding: "utf8",
    });
    ogExit = og.status;
    fs.appendFileSync(b.log, `\n--- generate-og (exit ${og.status}) ---\n${og.stdout ?? ""}${og.stderr ?? ""}`);
  }
  const placeholdersAfterPrune = b.exitCode === 0 ? findPlaceholders(b.outDir) : [];
  console.log(`${b.exitCode === 0 ? "ok" : `FAILED (exit ${b.exitCode}, see ${b.log})`} ${(b.durationMs / 1000).toFixed(1)}s`);
  manifest.fixtures.push({
    name: fx.name,
    port: fx.port,
    contentDir,
    outDir: b.outDir,
    exitCode: b.exitCode,
    durationMs: b.durationMs,
    log: b.log,
    tail: b.exitCode === 0 ? "" : b.output.slice(-4000),
    placeholdersBeforePrune,
    pruneExit,
    finalize404Exit,
    ogExit,
    placeholdersAfterPrune,
  });
}

for (const fc of FAILURE_CASES) {
  const name = `fail-${fc.name}`;
  const contentDir = contentDirOf(name);
  fs.cpSync(path.join(FIXTURES_DIR, "content", "fail-base"), contentDir, { recursive: true });
  fs.cpSync(path.join(FIXTURES_DIR, "failures", fc.name), contentDir, { recursive: true });
  process.stdout.write(`edge: building failing case ${fc.name} ... `);
  const b = runBuild(name, contentDir);
  console.log(`${b.exitCode === 0 ? "BUILD SUCCEEDED (expected failure)" : `failed as expected (exit ${b.exitCode})`} ${(b.durationMs / 1000).toFixed(1)}s`);
  manifest.failures.push({ name: fc.name, contentDir, exitCode: b.exitCode, durationMs: b.durationMs, log: b.log, output: b.output.slice(-20000) });
}

// Quality gate (`npm run content:check`): the base tree must pass; each overlay must fail with its message.
function runContentCheck(contentDir, extraArgs = []) {
  const started = Date.now();
  const r = spawnSync(path.join(WEB_DIR, "node_modules", ".bin", "tsx"), ["src/lib/content/check-cli.ts", contentDir, ...extraArgs], {
    cwd: WEB_DIR,
    env: { ...process.env, NODE_ENV: undefined },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { exitCode: r.status ?? -1, wallMs: Date.now() - started, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const qualityBaseDir = contentDirOf("quality-base");
fs.cpSync(path.join(FIXTURES_DIR, "content", "quality-base"), qualityBaseDir, { recursive: true });
process.stdout.write("edge: content:check on quality-base ... ");
const qb = runContentCheck(qualityBaseDir);
console.log(qb.exitCode === 0 ? "ok" : `FAILED (exit ${qb.exitCode})`);
manifest.qualityBase = { exitCode: qb.exitCode, output: `${qb.stderr}${qb.stdout}`.slice(-8000) };

manifest.qualityFailures = [];
for (const qc of QUALITY_FAILURE_CASES) {
  const contentDir = contentDirOf(qc.name);
  fs.cpSync(path.join(FIXTURES_DIR, "content", "quality-base"), contentDir, { recursive: true });
  fs.cpSync(path.join(FIXTURES_DIR, "failures", qc.name), contentDir, { recursive: true });
  process.stdout.write(`edge: content:check on ${qc.name} ... `);
  const r = runContentCheck(contentDir);
  console.log(r.exitCode === 0 ? "PASSED (expected failure)" : `failed as expected (exit ${r.exitCode})`);
  manifest.qualityFailures.push({ name: qc.name, contentDir, exitCode: r.exitCode, durationMs: r.wallMs, output: `${r.stderr}${r.stdout}`.slice(-20000) });
}

// Timing of the whole gate on the 60-post (x2 languages) volume fixture; reported, asserted only against a generous cap.
{
  const volumeDir = contentDirOf("volume");
  process.stdout.write("edge: content:check --json on volume ... ");
  const r = runContentCheck(volumeDir, ["--json"]);
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  manifest.qualityVolume = {
    posts: report?.stats?.posts ?? 0,
    exitCode: r.exitCode,
    wallMs: r.wallMs,
    gateMs: report?.stats?.durationMs ?? null,
    errors: report?.counts?.errors ?? -1,
    warnings: report?.counts?.warnings ?? -1,
  };
  console.log(`${manifest.qualityVolume.posts} posts, wall ${r.wallMs} ms, in-process ${manifest.qualityVolume.gateMs} ms`);
}

manifest.realOutAfter = fingerprint(REAL_OUT);
manifest.totalBuildMs = Date.now() - t0;
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`edge: ${manifest.fixtures.length} fixture build(s), ${manifest.failures.length} failing case(s) in ${(manifest.totalBuildMs / 1000).toFixed(1)}s; manifest ${path.relative(WEB_DIR, MANIFEST)}`);
