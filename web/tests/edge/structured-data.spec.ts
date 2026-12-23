/**
 * Suite B, structured data: every fixture export (110-char titles, Turkish
 * text, one-language posts, a thin model, empty registries, 60 posts per
 * language) passes the same JSON-LD rules as the real build
 * (scripts/check-structured-data.mjs), and hostile-looking text stays inside
 * the JSON-LD block.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { checkStructuredData } from "../../scripts/check-structured-data.mjs";
import { manifest, SUCCESS_FIXTURES } from "./site";

const ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://openai.com.tr").replace(/\/+$/, "");

function htmlFiles(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "_next") htmlFiles(abs, acc);
    } else if (e.name.endsWith(".html")) acc.push(abs);
  }
  return acc.sort();
}

for (const fx of SUCCESS_FIXTURES) {
  test(`fixture ${fx.name}: JSON-LD passes every structured-data rule`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, "build succeeded").toBe(0);
    const files = htmlFiles(b.outDir);
    const { errors, graphs } = checkStructuredData(b.outDir, files, ORIGIN) as { errors: Map<string, string[]>; graphs: number };
    const report = [...errors].flatMap(([rel, errs]) => errs.map((e) => `${rel}: ${e}`));
    expect(report, "structured-data errors").toEqual([]);
    expect(graphs, "pages with a graph").toBeGreaterThan(0);
  });

  test(`fixture ${fx.name}: every JSON-LD block is a single escaped data block`, () => {
    const b = manifest.fixtures.find((f) => f.name === fx.name)!;
    expect(b.exitCode, "build succeeded").toBe(0);
    for (const file of htmlFiles(b.outDir)) {
      const html = fs.readFileSync(file, "utf8");
      for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
        expect(m[1], `${file}: no raw < > & in JSON-LD`).not.toMatch(/[<>&\u2028\u2029]/);
      }
    }
  });
}
