/**
 * Suite B, build results: fixture builds succeed, leave no placeholder output
 * and never touch out/; every bad-content case fails with a message that names
 * the file and the problem.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { WEB_DIR } from "./fixtures.config.mjs";
import { FAILURE_CASES, manifest, QUALITY_FAILURE_CASES, SUCCESS_FIXTURES } from "./site";

test("fixture builds never modify the real out/ folder", () => {
  expect(manifest.realOutAfter, "fingerprint of out/ after all fixture builds").toBe(manifest.realOutBefore);
});

for (const fx of SUCCESS_FIXTURES) {
  test(`fixture ${fx.name} builds successfully (${fx.covers})`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, `next build exit code for ${fx.name}; log: ${b.log}\n${b.tail}`).toBe(0);
  });

  test(`fixture ${fx.name} leaves no __none__ placeholder in the output after the postbuild prune`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, "build succeeded").toBe(0);
    expect(b.pruneExit, "prune-placeholders exit code").toBe(0);
    expect(b.placeholdersAfterPrune, "placeholder paths left in the export").toEqual([]);
  });

  test(`fixture ${fx.name} gets a Turkish 404 document (out/tr/404.html) from the postbuild step`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, "build succeeded").toBe(0);
    expect(b.finalize404Exit, "finalize-404 exit code").toBe(0);
    expect(fs.existsSync(path.join(b.outDir, "tr", "404.html")), "out/tr/404.html exists").toBe(true);
  });

  test(`fixture ${fx.name} gets share images in its own output folder (1200x630 PNG, default per language)`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, "build succeeded").toBe(0);
    expect(b.ogExit, "generate-og exit code").toBe(0);
    for (const lang of ["en", "tr"]) {
      const file = path.join(b.outDir, "og", lang, "default.png");
      expect(fs.existsSync(file), `${file} exists`).toBe(true);
      const png = fs.readFileSync(file);
      expect(png.subarray(1, 4).toString(), "PNG signature").toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], "size").toEqual([1200, 630]);
    }
    // Fixture content must never leak into the real public/ folder.
    expect(fs.existsSync(path.join(WEB_DIR, "public", "og")), "public/og must not exist").toBe(false);
  });
}

test("content quality gate: the quality-base tree passes content:check with no errors", () => {
  expect(manifest.qualityBase?.exitCode, manifest.qualityBase?.output).toBe(0);
});

for (const qc of QUALITY_FAILURE_CASES) {
  test(`quality gate "${qc.name}" fails content:check naming ${qc.file}`, () => {
    const r = manifest.qualityFailures?.find((f) => f.name === qc.name);
    expect(r, "case ran").toBeTruthy();
    expect(r!.exitCode, `exit code of content:check for ${qc.name}\n${r!.output}`).not.toBe(0);
    const line = r!.output
      .split("\n")
      .find((l) => l.startsWith("ERROR ") && l.includes(qc.file.split("/").join(path.sep)) && l.includes(qc.message) && l.includes(`(rule: ${qc.rule})`));
    expect(line, `an "ERROR <file>: ${qc.message} (rule: ${qc.rule})" line naming ${qc.file}\n${r!.output}`).toBeTruthy();
  });
}

test("content quality gate stays fast on the 60-post volume fixture (120 posts)", () => {
  const v = manifest.qualityVolume!;
  test.info().annotations.push({ type: "quality-volume", description: JSON.stringify(v) });
  expect(v.posts, "posts read").toBe(120);
  // The gate itself takes tens of milliseconds; the cap only catches an accidental quadratic blow-up.
  expect(v.gateMs, "in-process milliseconds for the whole run").toBeLessThan(5000);
});

for (const fc of FAILURE_CASES) {
  test(`bad content "${fc.name}" fails the build naming ${fc.file}`, () => {
    const b = manifest.failures.find((f) => f.name === fc.name)!;
    expect(b.exitCode, `exit code of next build for ${fc.name} (log: ${b.log})`).not.toBe(0);
    const out = b.output;
    expect(out, "build output reports content validation").toContain("Content validation failed");
    const fileLine = out.split("\n").find((l) => l.includes("ERROR") && l.includes(fc.file.split("/").join(path.sep)) && l.includes(fc.message));
    expect(fileLine, `an "ERROR <file>: <message>" line naming ${fc.file} with "${fc.message}" (log: ${b.log})`).toBeTruthy();
  });
}
