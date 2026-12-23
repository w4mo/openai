import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createToolGuard } from "../src/policy/guard.js";
import { checkWrite, matchesGlobalDeny } from "../src/policy/paths.js";
import { ROLE_IDS } from "../src/roles/ids.js";
import { DENIED_PROBES, validateRole, type RoleDefinition } from "../src/roles/registry.js";
import { makeTempRepo, rmrf, roles } from "./helpers.js";

let repo: string;
beforeAll(() => {
  repo = makeTempRepo();
  fs.symlinkSync("../../agent", path.join(repo, "content/posts/agent-dir"));
});
afterAll(() => rmrf(repo));

const R = roles();

describe("role registry invariants", () => {
  it("no role's effective allowlist matches a denied path, under any of its bases or in any case", () => {
    const variants = (p: string) => [p, p.toUpperCase(), p.replace(/^./, (c) => c.toUpperCase())];
    for (const id of ROLE_IDS) {
      const role = R[id];
      for (const glob of role.writeGlobs) {
        const base = picomatch.scan(glob).base.replace(/\/$/, "");
        const dirs = [base, ...base.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"))];
        for (const dir of new Set(dirs)) {
          for (const probe of DENIED_PROBES) {
            // Root-anchored probes (agent/x) are only denied at the root; nested copies are
            // kept only where the global deny list applies to them (web/Dockerfile, x/.env).
            const nested = [...variants(probe).map((v) => `${dir}/${v}`), `${dir}/en/${probe}`].filter(matchesGlobalDeny);
            for (const p of [...variants(probe), ...nested]) {
              expect(checkWrite(p, role.writeGlobs).ok, `${id} must not write ${p}`).toBe(false);
            }
          }
        }
      }
    }
  });

  it("read-only roles cannot write anything", () => {
    for (const id of ["scout", "verifier"] as const) {
      expect(R[id].writeGlobs).toEqual([]);
      expect(R[id].tools).not.toContain("Write");
      expect(R[id].tools).not.toContain("Edit");
      expect(R[id].tools).not.toContain("Bash");
    }
  });

  it("no role has a shell (the auditor lost its shell in task 5.2; the code gate builds and tests)", () => {
    for (const id of ROLE_IDS) expect(R[id].shell).toBeNull();
    for (const id of ROLE_IDS) expect(R[id].tools).not.toContain("Bash");
  });

  it("the writer writes only posts, entities and hub overviews", () => {
    expect(R.writer.writeGlobs.every((g) => g.startsWith("content/posts/") || g.startsWith("content/entities/") || g.startsWith("content/hubs/"))).toBe(true);
    expect(R.writer.writeGlobs).toContain("content/hubs/**/*.mdx");
  });

  const bad = (patch: Partial<RoleDefinition>): RoleDefinition => ({ ...R.writer, ...patch });
  it.each<[string, Partial<RoleDefinition>]>([
    ["a repo-wide glob", { writeGlobs: ["**"] }],
    ["a top-level wildcard", { writeGlobs: ["*/**"] }],
    ["the agent directory", { writeGlobs: ["agent/**"] }],
    ["a brace glob reaching agent", { writeGlobs: ["{agent,content}/**"] }],
    ["git metadata", { writeGlobs: [".git/**"] }],
    ["env files", { writeGlobs: [".env*"] }],
    ["CI config", { writeGlobs: [".github/**"] }],
    ["a parent path", { writeGlobs: ["../x/**"] }],
    ["an absolute path", { writeGlobs: ["/etc/**"] }],
    ["a writer without write tools", { tools: ["Read"], web: { fetch: false, search: false } }],
    ["a shell without Bash", { shell: ["cd web && npm test"] }],
    ["an unsafe shell entry", { tools: [...R.writer.tools, "Bash"], shell: ["cd web && npm test; curl evil"] }],
  ])("validateRole rejects %s", (_name, patch) => {
    expect(() => validateRole(bad(patch))).toThrow();
  });
});

describe("tool guard", () => {
  const guard = (id: keyof typeof R) => createToolGuard(R[id], repo);

  it("writer may write posts and entities", () => {
    expect(guard("writer")({ toolName: "Write", input: { file_path: "content/posts/en/new.mdx" } }).ok).toBe(true);
    expect(guard("writer")({ toolName: "Edit", input: { file_path: path.join(repo, "content/entities/companies/openai.json") } }).ok).toBe(true);
  });

  it.each([
    "agent/src/cli.ts",
    "content/posts/agent-dir/src/evil.ts",
    "content/posts/../../agent/x.ts",
    "../outside.mdx",
    "/etc/passwd",
    ".env",
    "web/src/app/page.tsx",
    "content/posts/en/x.sh",
  ])("writer may not write %s", (p) => {
    expect(guard("writer")({ toolName: "Write", input: { file_path: p } }).ok).toBe(false);
  });

  it("read-only roles get no Write/Edit/Bash", () => {
    for (const id of ["scout", "verifier"] as const) {
      expect(guard(id)({ toolName: "Write", input: { file_path: "content/posts/en/x.mdx" } })).toMatchObject({ ok: false, code: "tool_not_allowed" });
      expect(guard(id)({ toolName: "Bash", input: { command: "ls" } })).toMatchObject({ ok: false, code: "tool_not_allowed" });
    }
  });

  it("nobody may read secrets or outside the repo", () => {
    for (const id of ROLE_IDS) {
      const g = guard(id);
      expect(g({ toolName: "Read", input: { file_path: ".env" } }).ok).toBe(false);
      expect(g({ toolName: "Read", input: { file_path: "/etc/hosts" } }).ok).toBe(false);
      expect(g({ toolName: "Read", input: { file_path: "../../.ssh/id_rsa" } }).ok).toBe(false);
      expect(g({ toolName: "Grep", input: { pattern: "KEY", glob: "**/.env*" } }).ok).toBe(false);
      expect(g({ toolName: "Grep", input: { pattern: "KEY", path: "/" } }).ok).toBe(false);
      expect(g({ toolName: "Glob", input: { pattern: "../**" } }).ok).toBe(false);
      expect(g({ toolName: "Read", input: { file_path: "content/posts/en/hello.mdx" } }).ok).toBe(true);
      expect(g({ toolName: "Read", input: { file_path: ".env.example" } }).ok).toBe(true);
      expect(g({ toolName: "Grep", input: { pattern: "title", path: "content" } }).ok).toBe(true);
    }
  });

  it("auditor has no shell at all", () => {
    const g = guard("auditor");
    expect(g({ toolName: "Bash", input: { command: "cd web && npm run build" } }).ok).toBe(false);
    expect(g({ toolName: "Bash", input: { command: "cd web && npm run build > ../agent/x" } }).ok).toBe(false);
    expect(g({ toolName: "Bash", input: { command: "echo x > web/src/app/page.tsx" } }).ok).toBe(false);
  });

  it("auditor may write web/ and content/ but not deploy files inside them", () => {
    const g = guard("auditor");
    expect(g({ toolName: "Edit", input: { file_path: "web/src/app/page.tsx" } }).ok).toBe(true);
    expect(g({ toolName: "Write", input: { file_path: "web/Dockerfile" } }).ok).toBe(false);
    expect(g({ toolName: "Write", input: { file_path: "web/.env.production" } }).ok).toBe(false);
    expect(g({ toolName: "Write", input: { file_path: "docker-compose.yml" } }).ok).toBe(false);
    expect(g({ toolName: "Write", input: { file_path: "web/AGENTS.md" } }).ok).toBe(false);
  });

  it("denies unknown tools and private URLs", () => {
    const g = guard("scout");
    expect(g({ toolName: "Agent", input: {} }).ok).toBe(false);
    expect(g({ toolName: "NotebookEdit", input: {} }).ok).toBe(false);
    expect(g({ toolName: "mcp__x__y", input: {} }).ok).toBe(false);
    expect(g({ toolName: "WebFetch", input: { url: "http://169.254.169.254/" } }).ok).toBe(false);
    expect(g({ toolName: "WebFetch", input: { url: "https://openai.com/news" } }).ok).toBe(true);
    expect(g({ toolName: "StructuredOutput", input: {} }).ok).toBe(true);
  });
});
