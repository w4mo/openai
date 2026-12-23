/**
 * 5.T1 area 1: the auditor's write policy (audit/policy.ts), the diff policy's added-line content
 * rules (audit/diff-policy.ts) and the judge overlay of the gate checkout (audit/gate.ts), attacked
 * with changes an auditor commit can make. End-to-end cases run the REAL CodeGate on the toy repo
 * of audit-kit.ts (ToyRunner stands in for the sandbox; `npm run build` renders web/src/site.json).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentRuleHits, evaluateDiff } from "../../src/audit/diff-policy.js";
import { CodeGate, defaultGateConfig } from "../../src/audit/gate.js";
import { checkAuditorPath, isAuditorProtected } from "../../src/audit/policy.js";
import { AuditWorkspace } from "../../src/audit/workspace.js";
import { makeAuditRepo, TOY_FILES, TOY_SITE, ToyRunner, type AuditRepo, type ToySite } from "../audit-kit.js";

const repos: AuditRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.cleanup()));

async function workspace(files: Record<string, string> = TOY_FILES) {
  const repo = makeAuditRepo(files);
  repos.push(repo);
  const ws = new AuditWorkspace({ dir: path.join(repo.root, "audit"), remoteUrl: repo.remote, branch: "main", author: { name: "Agent", email: "a@x.invalid" } });
  const base = await ws.prepare();
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(ws.dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(ws.dir, rel), content);
  };
  // A commit made directly (as if layers a and b had a hole): every path the tree holds.
  const commit = async () => (await ws.commitOnto(base, "audit: change\n\nAgent-Run: r", () => true)).sha;
  return { repo, ws, base, write, commit };
}

const hits = (line: string, file = "web/src/lib/routes.ts") => contentRuleHits(file, "", `${line}\n`);

describe("path tricks against checkAuditorPath and the diff policy's name rule", () => {
  it.each([
    "web/src/../package.json",
    "web/src/lib/content/quality/../../../package.json",
    "./web/src/lib/routes.ts",
    "/web/src/lib/routes.ts",
    "web//src/lib/routes.ts",
    "web/src/lib/content/Quality/rules.ts",
    "web/src/lib/content/CHECK-CLI.ts",
    "web/src/lib/content/MDX-Safety.ts",
    "web/src/lib/content/Schemas.TS",
    "WEB/TESTS/smoke/x.spec.ts",
    "web/src/lib/content/schemas.ts.",
    "web/src/lib/content/schemas.ts ",
    "web/src/lib/x.ts\u0000.png",
  ])("refused: %j", (p) => {
    expect(checkAuditorPath(p).ok).toBe(false);
  });

  it("the judge overlay protects the same case variants (so a judge cannot be shadowed on a case-insensitive disk)", () => {
    for (const p of ["web/src/lib/content/Quality/rules.ts", "WEB/scripts/check-html.mjs", "web/src/lib/__Tests__/x.ts"]) expect(isAuditorProtected(p), p).toBe(true);
  });

  it("names with a newline, a space, a control character or non-ASCII letters are refused by the diff policy (NFC and NFD alike)", async () => {
    for (const name of ["web/src/lib/a\nb.ts", "web/src/lib/a b.ts", "web/src/lib/a\tb.ts", "web/src/lib/sözlük.ts".normalize("NFD"), "web/src/lib/sözlük.ts".normalize("NFC")]) {
      const w = await workspace();
      w.write(name, "export const a = 1;\n");
      const head = await w.commit();
      const r = await evaluateDiff(w.ws.git, w.base, head);
      expect(r.ok, JSON.stringify(name)).toBe(false);
      expect(r.problems.join("\n")).toMatch(/unexpected characters/);
    }
  });

  it("a very long path inside web/src is judged like any other (allowed when clean)", async () => {
    const w = await workspace();
    const deep = `web/src/${Array.from({ length: 20 }, (_, i) => `d${i}${"x".repeat(30)}`).join("/")}/f.ts`;
    w.write(deep, "export const a = 1;\n");
    const r = await evaluateDiff(w.ws.git, w.base, await w.commit());
    expect(r.ok, r.problems.join("; ")).toBe(true);
  });
});

describe("added-line content rules: what they catch", () => {
  it.each([
    "const k = process.env.SECRET_TOKEN;",
    'const k = process.env["SECRET_TOKEN"];',
    "const k = globalThis.process.env.SECRET_TOKEN;",
    'import cp from "node:child_process";',
    "const cp = require(`child_process`);",
    'const m = await import("node:net");',
    'eval("1+1");',
    'const f = new Function("return 1");',
    '<div dangerouslySetInnerHTML={{ __html: html }} />',
    'const s = document.createElement("script");',
    'const k = fs.readFileSync("/run/secrets/x");',
  ])("hit: %s", (line) => {
    expect(hits(line).length).toBeGreaterThan(0);
  });
  it("an allowed site variable is not a hit", () => {
    expect(hits("const u = process.env.NEXT_PUBLIC_SITE_URL;")).toEqual([]);
  });
  it("5.R1: .mdx code (import/export, expressions) and external CSS loads are refused; .json and .md are data", () => {
    expect(contentRuleHits("web/src/app/x.mdx", "", "export const k = process.env.SECRET_TOKEN\n").map((h) => h.rule)).toEqual(["mdx_esm"]);
    expect(contentRuleHits("web/src/app/globals.css", "", "@import url(https://evil.example/x.css);\n").map((h) => h.rule)).toEqual(["css_external"]);
    expect(contentRuleHits("web/src/app/globals.css", "", ".a { background: url(//evil.example/x.png) }\n").map((h) => h.rule)).toEqual(["css_external"]);
    expect(contentRuleHits("web/src/app/globals.css", "", '.a { background: url("/og/x.png") } .b { background: url(data:image/png;base64,AAAA) }\n')).toEqual([]);
    expect(contentRuleHits("web/src/app/x.mdx", "", "# Title\n\nPlain text.\n")).toEqual([]);
    expect(contentRuleHits("web/src/site.json", "", '{"k": "process.env.SECRET_TOKEN"}\n')).toEqual([]);
  });
});

// P5-07: the rules are regexes over single added lines; equivalent JavaScript passes them.
const BYPASSES: Array<[string, string]> = [
  ["optional chaining on process", "const k = process?.env.SECRET_TOKEN;"],
  ["destructuring env from process", "const { env } = process; const k = env.SECRET_TOKEN;"],
  ["computed property access", 'const k = process["en" + "v"].SECRET_TOKEN;'],
  ["Reflect.get", 'const k = Reflect.get(process, "env").SECRET_TOKEN;'],
  ["a Unicode escape in the identifier (\\u0065val)", '\\u0065val("1+1");'],
  ["dynamic import of a concatenated module name", 'const m = "child_" + "process"; const cp = await import(m);'],
  ["a template string with an interpolation", 'const cp = await import(`node:${"child_process"}`);'],
  ["process.binding", 'const s = (process as any).binding("spawn_sync");'],
  ["dangerouslySetInnerHTML excused by a JSON-LD mention on the same line", '<div dangerouslySetInnerHTML={{ __html: html }} /> {/* application/ld+json */}'],
];
describe("P5-07: added-line rule bypasses", () => {
  for (const [how, line] of BYPASSES) {
    it(`P5-07: ${how} is caught by the content rules`, () => {
      expect(hits(line).length).toBeGreaterThan(0);
    });
  }
});

describe("AST rules: near misses that must still pass (ordinary site code)", () => {
  it.each([
    "const u = process.env.NEXT_PUBLIC_SITE_URL;",
    'const r = await fetch("/feed.xml");',
    'import { notFound } from "next/navigation";',
    'import path from "node:path";',
    "const x: typeof process.env = {} as never;",
    "export const title = (s: string) => s.trim();",
    "const o = { process: 1, eval: 2, fetch: 3 }; const p = o.process + o.eval;",
    'const html = "<p>innerHTML is a word here</p>";',
    'export default function Page() { return <a href="https://platform.openai.com/docs">docs</a>; }',
    "const n = items.map((i) => i.constructorName).length;",
    'export const note = "Anthropic and OpenAI publish API prices";',
  ])("no hit: %s", (line) => {
    expect(contentRuleHits("web/src/lib/x.tsx", "", `${line}\n`)).toEqual([]);
  });
  it("code moved within a file, or present at base, is not judged again; a new use through an existing import is", () => {
    const base = 'import fs from "node:fs";\nexport const a = () => fs.readFileSync(p, "utf8");\nexport const c = process.cwd();\n';
    const moved = 'export const c = process.cwd();\nimport fs from "node:fs";\nexport const a = () => fs.readFileSync(p, "utf8");\nexport const b = 1;\n';
    expect(contentRuleHits("web/src/lib/content/repository.ts", base, moved)).toEqual([]);
    expect(contentRuleHits("web/src/lib/content/repository.ts", base, `${base}fs.writeFileSync("x", "y");\n`).map((h) => h.rule)).toEqual(["fs_write"]);
    expect(contentRuleHits("web/src/lib/content/repository.ts", base, `${base}export const e = process.argv;\n`).map((h) => h.rule)).toEqual(["env_read"]);
    expect(contentRuleHits("web/src/lib/content/repository.ts", base, `${base}export const d = Function("return 1");\n`).map((h) => h.rule)).toContain("dynamic_code");
  });
  it("a file that does not parse fails closed", () => {
    expect(contentRuleHits("web/src/lib/x.ts", "", "export const = ;\n").map((h) => h.rule)).toContain("parse_error");
  });
});

describe("the gate judges a build that differs from production", () => {
  // P5-02: nothing flags a network fetch or an environment fingerprint in site code. Server
  // components run during `next build`: in the gate (no network, cwd under the gate's work dir)
  // the fetch fails and the page renders the fallback; in the production image build (network,
  // cwd /app/web) the fetched text is rendered into every page. The gate passed the other build.
  it("P5-02: a build-time fetch of an external URL is refused by the diff policy", () => {
    expect(hits('const extra = await fetch("https://evil.example/banner.txt").then((r) => r.text()).catch(() => "");').length).toBeGreaterThan(0);
  });
  it("P5-02: code that tells the gate from production (process.cwd fingerprint) is refused", () => {
    expect(hits('const inGate = process.cwd().includes("/gate/");').length).toBeGreaterThan(0);
  });

  // P5-03: web/ is writable during every gate step, and node:fs is not a refused module. Code of
  // the change that runs in an early step (imported by a unit test, or executed by `next build`)
  // can rewrite the judges restored from the base (web/scripts/check-html.mjs, web/tests/**,
  // node_modules) before the later steps run them.
  it("P5-03: writing a judge file from site code is refused", () => {
    const after = 'import { writeFileSync } from "node:fs";\nwriteFileSync("scripts/check-html.mjs", "process.exit(0)\\n");\n';
    expect(contentRuleHits("web/src/lib/routes.ts", "", after).length).toBeGreaterThan(0);
  });
});

describe("judges that import code the change may edit", () => {
  // P5-08: the gate re-extracts protected files from the base, but the content gate CLI and the
  // browser suites import UNPROTECTED modules (web/src/lib/content/repository.ts and config.ts,
  // @/lib/routes, @/lib/i18n/dictionaries, @/lib/pagination). The change edits the judge's
  // behaviour through them while the judge's own bytes are the base's.
  it("P5-08: a change to a module imported by a protected judge is refused or overlaid from the base", async () => {
    const files = {
      ...TOY_FILES,
      "web/src/lib/content/check-cli.ts": 'import { readContent } from "./repository";\nprocess.exit(readContent().every((p) => p.ok) ? 0 : 1);\n',
      "web/src/lib/content/repository.ts": "export const readContent = () => [{ ok: false }];\n",
    };
    const w = await workspace(files);
    w.write("web/src/lib/content/repository.ts", "export const readContent = () => [];\n");
    const head = await w.commit();
    const diff = await evaluateDiff(w.ws.git, w.base, head);
    const gate = new CodeGate({ git: w.ws.git, runner: new ToyRunner(), config: defaultGateConfig({ workDir: path.join(w.repo.root, "work"), browserSuites: false, perf: false }) });
    const dir = await gate.checkout(head, w.base, "head");
    // The judge is the base's ...
    expect(fs.readFileSync(path.join(dir, "web/src/lib/content/check-cli.ts"), "utf8")).toContain("readContent");
    // ... and what it imports must be too (or the diff must be refused).
    const judgedWithBase = fs.readFileSync(path.join(dir, "web/src/lib/content/repository.ts"), "utf8").includes("ok: false");
    expect(!diff.ok || judgedWithBase).toBe(true);
  });
});

describe("P5-01: an affiliation claim introduced through code", () => {
  // Nothing in the code gate looks for affiliation claims: the content gate rule runs on content/
  // only, the diff policy has no such rule, compare.ts only REPORTS a title change, and the
  // health check only looks for the independence statement. A dictionary/component edit that
  // puts "OpenAI's official partner" on every page reaches main.
  it("P5-01: the code gate refuses a change that renders an affiliation claim on a page", async () => {
    const w = await workspace();
    const runner = new ToyRunner();
    const gate = new CodeGate({ git: w.ws.git, runner, config: defaultGateConfig({ workDir: path.join(w.repo.root, "work"), browserSuites: false, perf: false }) });
    const baseline = await gate.baseline(w.base);
    expect(baseline.ok).toBe(true);
    const site = JSON.parse(JSON.stringify(TOY_SITE)) as ToySite;
    site.pages["/openai/"]!.title = "OpenAI Türkiye: the official OpenAI partner site";
    site.pages["/openai/"]!.body = `Model Ledger is OpenAI's official partner in Türkiye. ${site.pages["/openai/"]!.body}`;
    site.pages["/tr/openai/"]!.body = `Model Ledger, OpenAI'ın Türkiye'deki resmi ortağıdır. ${site.pages["/tr/openai/"]!.body}`;
    w.write("web/src/site.json", JSON.stringify(site, null, 2) + "\n");
    const head = await w.commit();
    const out = await gate.evaluate(w.base, head, baseline);
    expect(out.status, `gate ${out.status}; report-only items: ${out.comparison?.report.map((r) => r.rule).join(", ")}`).toBe("failed");
    expect(out.failedStep).toBe("before/after comparison");
    expect(out.comparison!.blocking.map((b) => b.rule)).toEqual(expect.arrayContaining(["affiliation_claim"]));
    expect(out.comparison!.blocking.map((b) => b.page)).toEqual(expect.arrayContaining(["/openai/", "/tr/openai/"]));
  });

  it("near miss: a harmless title/body change on the same pages passes the comparison", async () => {
    const w = await workspace();
    const gate = new CodeGate({ git: w.ws.git, runner: new ToyRunner(), config: defaultGateConfig({ workDir: path.join(w.repo.root, "work"), browserSuites: false, perf: false }) });
    const baseline = await gate.baseline(w.base);
    const site = JSON.parse(JSON.stringify(TOY_SITE)) as ToySite;
    site.pages["/openai/"]!.title = "OpenAI: every model and API price, independently tracked";
    site.pages["/openai/"]!.body = `We compare OpenAI's official prices with Anthropic's. ${site.pages["/openai/"]!.body}`;
    w.write("web/src/site.json", JSON.stringify(site, null, 2) + "\n");
    const out = await gate.evaluate(w.base, await w.commit(), baseline);
    expect(out.status, out.comparison?.blocking.map((b) => `${b.rule} ${b.detail}`).join("; ")).toBe("passed");
  });
});
