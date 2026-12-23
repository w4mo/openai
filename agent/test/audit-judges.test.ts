/**
 * The judges' import closure (audit/judges.ts, 5.R1 / P5-08): every file a judge imports,
 * computed from the base tree, is protected like the judge itself.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closureMatcher, importsOf, isJudgeRoot, judgeClosure } from "../src/audit/judges.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "judges-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe("imports of a judge", () => {
  it("static, re-export, dynamic literal, require, vi.mock; a non-literal import is reported", () => {
    const src = 'import a from "./a";\nexport { b } from "@/lib/b";\nconst c = await import("../c.js");\nconst d = require("./d");\nvi.mock("./e");\nimport type { T } from "./types-only";\n';
    const got = importsOf("web/tests/x.spec.ts", src);
    expect(got.dynamic).toBe(false);
    expect([...got.specs].sort()).toEqual(["../c.js", "./a", "./d", "./e", "./types-only", "@/lib/b"]);
    expect(importsOf("web/tests/x.spec.ts", "const m = await import(name);\n").dynamic).toBe(true);
  });
  it("roots: tests, scripts, specs, quality rules, the gate CLI, configs; not ordinary site code", () => {
    for (const p of ["web/tests/smoke/a.spec.ts", "web/scripts/check-html.mjs", "web/src/lib/__tests__/x.test.ts", "web/src/lib/content/quality/rules/links.ts", "web/src/lib/content/check-cli.ts", "web/playwright.smoke.config.ts"]) expect(isJudgeRoot(p), p).toBe(true);
    for (const p of ["web/src/lib/routes.ts", "web/src/app/(en)/page.tsx", "web/src/site.json"]) expect(isJudgeRoot(p), p).toBe(false);
  });
});

describe("the closure", () => {
  it("follows relative and @/ imports transitively with extension and index resolution; stops at packages", () => {
    // store.ts: an ordinary site module a judge imports (repository.ts itself is statically protected since B9).
    const root = tree({
      "web/src/lib/content/check-cli.ts": 'import { readContent } from "./store";\nimport z from "zod";\n',
      "web/src/lib/content/store.ts": 'import { CONTENT } from "@/lib/content/config";\nexport const readContent = () => CONTENT;\n',
      "web/src/lib/content/config/index.ts": 'export { CONTENT } from "./values.js";\n',
      "web/src/lib/content/config/values.ts": "export const CONTENT = [];\n",
      "web/src/lib/routes.ts": "export const r = 1;\n",
      "web/tests/smoke/pages.spec.ts": 'import { t } from "../support/site";\n',
      "web/tests/support/site.ts": 'import { dict } from "@/lib/i18n/dictionaries";\nexport const t = dict;\n',
      "web/src/lib/i18n/dictionaries.ts": "export const dict = {};\n",
    });
    const c = judgeClosure(root);
    expect(c.files).toEqual(expect.arrayContaining(["web/src/lib/content/store.ts", "web/src/lib/content/config/index.ts", "web/src/lib/content/config/values.ts", "web/src/lib/i18n/dictionaries.ts", "web/tests/support/site.ts"]));
    expect(c.files).not.toContain("web/src/lib/routes.ts");
    expect(c.added.sort()).toEqual(["web/src/lib/content/config/index.ts", "web/src/lib/content/config/values.ts", "web/src/lib/content/store.ts", "web/src/lib/i18n/dictionaries.ts"]);
    const m = closureMatcher(c.files);
    expect(m("web/src/lib/content/Store.ts")).toBe(true); // case-insensitive, like the deny list
    expect(m("./web/src/lib/i18n/dictionaries.ts")).toBe(true);
    expect(m("web/src/lib/routes.ts")).toBe(false);
  });
  it("a judge with a non-literal import protects its whole directory (fail closed)", () => {
    const root = tree({
      "web/scripts/check-x.mjs": "const m = await import(process.argv[2]);\n",
      "web/scripts/helper.mjs": "export const h = 1;\n",
    });
    const c = judgeClosure(root);
    expect(c.unresolvedDynamic).toEqual(["web/scripts/check-x.mjs"]);
    expect(c.files).toContain("web/scripts/helper.mjs");
  });
});
