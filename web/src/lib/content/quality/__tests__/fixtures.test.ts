import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// The same case list the edge suite (npm run test:edge) runs through the CLI.
import { QUALITY_FAILURE_CASES } from "../../../../../tests/edge/fixtures.config.mjs";
import { readContent, type ContentIssue } from "../../repository";
import { runQualityGate } from "..";
import type { JsonReport } from "../report";

const WEB = path.resolve(__dirname, "../../../../..");
const FIXTURES = path.join(WEB, "tests", "fixtures");
const tmp: string[] = [];

function assemble(overlay?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quality-fx-"));
  tmp.push(dir);
  fs.cpSync(path.join(FIXTURES, "content", "quality-base"), dir, { recursive: true });
  if (overlay) fs.cpSync(path.join(FIXTURES, "failures", overlay), dir, { recursive: true });
  return dir;
}
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const gate = (dir: string, changed?: string[]) => {
  const snap = readContent({ root: dir });
  const base: (ContentIssue & { ruleId: string; hint: string; related?: string[] })[] = snap.issues.map((i) => ({ ...i, ruleId: "schema", hint: "" }));
  return { snap, issues: [...base, ...runQualityGate(snap, { changed }).issues] };
};

describe("quality-base fixture", () => {
  it("passes with no errors and no warnings", () => {
    const { issues } = gate(assemble());
    expect(issues.map((i) => `${i.ruleId}: ${i.message}`)).toEqual([]);
  });
});

describe("must-fail cases (same list as the edge suite)", () => {
  for (const qc of QUALITY_FAILURE_CASES) {
    it(`${qc.name}: ${qc.rule}`, () => {
      const dir = assemble(qc.name);
      const { issues } = gate(dir);
      const hit = issues.find((i) => i.severity === "error" && i.ruleId === qc.rule && i.file.endsWith(qc.file.split("/").join(path.sep)) && i.message.includes(qc.message));
      expect(hit, JSON.stringify(issues.map((i) => [i.severity, i.ruleId, i.file, i.message]), null, 1)).toBeTruthy();
      expect(hit!.hint.length).toBeGreaterThan(10);
    });
  }

  it("the price contradiction names the entity file and the wrong value", () => {
    const { issues } = gate(assemble("quality-price-contradiction"));
    const issue = issues.find((i) => i.ruleId === "sourcing/price-contradiction")!;
    expect(issue.message).toContain("entities/models/orbit-2-mini.json");
    expect(issue.message).toContain("$0.2");
    expect(issue.line).toBeGreaterThan(20); // a body line, offset by the frontmatter
  });
});

describe("--changed scoping", () => {
  it("runs per-file rules only on changed files, but keeps cross-file rules that involve them", () => {
    const dir = assemble("quality-near-duplicate");
    const dup = path.join(dir, "posts/en/orbit-2-mini-price-notes.mdx");
    const base = path.join(dir, "posts/en/orbit-2-vs-mini-prices.mdx");
    const onlyBase = runQualityGate(readContent({ root: dir }), { changed: [base] }).issues;
    // the duplicate (new) file is the reported one; it involves the changed base file, so it stays
    expect(onlyBase.some((i) => i.ruleId === "duplication/near-duplicate")).toBe(true);
    // per-file rules for the unchanged duplicate are not run
    const onlyDup = runQualityGate(readContent({ root: dir }), { changed: [dup] });
    expect(onlyDup.postsChecked).toBe(1);
    const trFile = path.join(dir, "posts/tr/orbit-2-mini-fiyat-karsilastirmasi.mdx");
    const trOnly = runQualityGate(readContent({ root: dir }), { changed: [trFile] });
    expect(trOnly.issues.every((i) => i.file.includes("posts/tr") || (i.related ?? []).some((r) => r.includes("posts/tr")))).toBe(true);
  });

  it("re-checks posts that list a changed entity", () => {
    const dir = assemble();
    const model = path.join(dir, "entities/models/orbit-2-mini.json");
    const m = JSON.parse(fs.readFileSync(model, "utf8"));
    m.pricing.inputPerMTok = 0.5;
    fs.writeFileSync(model, JSON.stringify(m));
    const run = runQualityGate(readContent({ root: dir }), { changed: [model] });
    expect(run.postsChecked).toBe(2);
    expect(run.issues.some((i) => i.ruleId === "sourcing/price-contradiction")).toBe(true);
  });
});

describe("content:check CLI", { timeout: 90_000 }, () => {
  const cli = (args: string[]) =>
    spawnSync(path.join(WEB, "node_modules", ".bin", "tsx"), ["src/lib/content/check-cli.ts", ...args], { cwd: WEB, encoding: "utf8" });

  it("--json prints a stable schema and exits 1 on errors", () => {
    const dir = assemble("quality-verdict-language");
    const r = cli([dir, "--json"]);
    expect(r.status).toBe(1);
    const report = JSON.parse(r.stdout) as JsonReport;
    expect(report.schemaVersion).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.mode).toBe("all");
    expect(Object.keys(report).sort()).toEqual(["counts", "issues", "mode", "ok", "root", "schemaVersion", "stats"]);
    expect(report.counts.byRule["claims/winner-verdict"]).toEqual({ errors: 1, warnings: 0 });
    const issue = report.issues.find((i) => i.ruleId === "claims/winner-verdict")!;
    expect(Object.keys(issue).sort()).toEqual(["field", "file", "hint", "line", "message", "ruleId", "severity"]);
    expect(issue.line).toBeGreaterThan(0);
  });

  it("--changed limits the report to the given files; text mode prints rule ids, hints and a per-rule summary", () => {
    const dir = assemble("quality-first-person-claim");
    const enFile = path.join(dir, "posts/en/orbit-2-vs-mini-prices.mdx");
    const trFile = path.join(dir, "posts/tr/orbit-2-mini-fiyat-karsilastirmasi.mdx");
    const trOnly = cli([dir, "--json", "--changed", trFile]);
    expect(trOnly.status).toBe(0);
    expect((JSON.parse(trOnly.stdout) as JsonReport).mode).toBe("changed");
    const enRun = cli([dir, "--changed", enFile]);
    expect(enRun.status).toBe(1);
    expect(enRun.stderr).toMatch(/ERROR .*orbit-2-vs-mini-prices\.mdx:\d+ \[body\]: first-person experience claim .*\(rule: claims\/first-person-experience\)/);
    expect(enRun.stderr).toMatch(/hint: /);
    expect(enRun.stdout).toMatch(/1 error\(s\), 0 warning\(s\)/);
    expect(enRun.stdout).toMatch(/claims\/first-person-experience: 1 error\(s\)/);
  });
});
