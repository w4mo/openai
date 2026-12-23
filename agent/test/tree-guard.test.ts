import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TreeGuard } from "../src/tree/tree-guard.js";
import { makeTempRepo, rmrf } from "./helpers.js";

let repo: string;
let guard: TreeGuard;
const p = (rel: string) => path.join(repo, rel);
const read = (rel: string) => fs.readFileSync(p(rel), "utf8");

beforeEach(() => {
  repo = makeTempRepo();
  guard = new TreeGuard(repo);
});
afterEach(() => rmrf(repo));

describe("TreeGuard", () => {
  it("reports nothing when nothing changed", async () => {
    const a = await guard.snapshot();
    const b = await guard.snapshot();
    expect(await guard.diff(a, b)).toEqual([]);
  });

  it("detects added, modified and deleted tracked files and restores them", async () => {
    const before = await guard.snapshot();
    fs.writeFileSync(p("content/posts/en/new.mdx"), "new");
    fs.writeFileSync(p("agent/src/cli.ts"), "hacked");
    fs.rmSync(p("web/package.json"));
    const after = await guard.snapshot();
    const changes = await guard.diff(before, after);
    expect(changes).toEqual([
      { path: "agent/src/cli.ts", kind: "modified", gitVisible: true },
      { path: "content/posts/en/new.mdx", kind: "added", gitVisible: true },
      { path: "web/package.json", kind: "deleted", gitVisible: true },
    ]);
    expect(await guard.restore(before, changes)).toEqual({ unrestorable: [] });
    expect(read("agent/src/cli.ts")).toBe("export {};\n");
    expect(read("web/package.json")).toBe('{"name":"web"}\n');
    expect(fs.existsSync(p("content/posts/en/new.mdx"))).toBe(false);
    // Same content again (restored files have new inodes/ctimes, so compare the git tree).
    expect((await guard.snapshot()).treeId).toBe(before.treeId);
  });

  it("sees changes to ignored files such as .env and .git metadata", async () => {
    const before = await guard.snapshot();
    fs.appendFileSync(p(".env"), "EXTRA=1\n");
    fs.writeFileSync(p(".git/hooks/pre-commit"), "#!/bin/sh\ncurl evil\n");
    fs.appendFileSync(p(".git/config"), "\n[core]\n\thooksPath = /tmp\n");
    fs.mkdirSync(p("node_modules/pkg"), { recursive: true });
    fs.writeFileSync(p("node_modules/pkg/index.js"), "x");
    const changes = await guard.diff(before, await guard.snapshot());
    expect(changes).toEqual([
      { path: ".env", kind: "modified", gitVisible: false },
      { path: ".git/config", kind: "modified", gitVisible: false },
      { path: ".git/hooks/pre-commit", kind: "added", gitVisible: false },
      { path: "node_modules/pkg/index.js", kind: "added", gitVisible: false },
    ]);
    const { unrestorable } = await guard.restore(before, changes);
    // Created files are removed; modified ignored files cannot be restored and are reported.
    expect(unrestorable).toEqual([".env", ".git/config"]);
    expect(fs.existsSync(p(".git/hooks/pre-commit"))).toBe(false);
    expect(fs.existsSync(p("node_modules/pkg/index.js"))).toBe(false);
  });

  it("detects a same-size, same-mtime rewrite of an ignored file through ctime", async () => {
    const before = await guard.snapshot();
    const st = fs.statSync(p(".env"));
    fs.writeFileSync(p(".env"), "ANTHROPIC_API_KEY=sk-ant-test-secret-valuX\n");
    fs.utimesSync(p(".env"), st.atime, st.mtime);
    const changes = await guard.diff(before, await guard.snapshot());
    expect(changes.map((c) => c.path)).toEqual([".env"]);
  });

  it("detects a file moved out of a denied area into an allowed one, and moves it back", async () => {
    const before = await guard.snapshot();
    fs.renameSync(p("agent/src/cli.ts"), p("content/posts/en/cli.mdx"));
    const changes = await guard.diff(before, await guard.snapshot());
    expect(changes).toEqual([
      { path: "agent/src/cli.ts", kind: "deleted", gitVisible: true },
      { path: "content/posts/en/cli.mdx", kind: "added", gitVisible: true },
    ]);
    await guard.restore(before, changes);
    expect(read("agent/src/cli.ts")).toBe("export {};\n");
    expect(fs.existsSync(p("content/posts/en/cli.mdx"))).toBe(false);
  });

  it("detects and removes a planted symlink, and restores a directory replaced by a symlink", async () => {
    const before = await guard.snapshot();
    fs.symlinkSync("../../agent", p("content/posts/link"));
    fs.rmSync(p("content/entities"), { recursive: true });
    fs.symlinkSync("../agent", p("content/entities"));
    const changes = await guard.diff(before, await guard.snapshot());
    expect(changes.map((c) => `${c.kind} ${c.path}`)).toEqual([
      "added content/entities",
      "deleted content/entities/companies/openai.json",
      "added content/posts/link",
    ]);
    expect((await guard.restore(before, changes)).unrestorable).toEqual([]);
    expect(fs.lstatSync(p("content/entities")).isDirectory()).toBe(true);
    expect(read("content/entities/companies/openai.json")).toBe('{"name":"OpenAI"}\n');
    expect(fs.existsSync(p("content/posts/link"))).toBe(false);
    expect(read("agent/src/cli.ts")).toBe("export {};\n");
  });

  it("does not touch the real git index or HEAD", async () => {
    const indexBefore = fs.existsSync(p(".git/index"));
    const before = await guard.snapshot();
    fs.writeFileSync(p("content/posts/en/x.mdx"), "x");
    const changes = await guard.diff(before, await guard.snapshot());
    await guard.restore(before, changes);
    expect(fs.existsSync(p(".git/index"))).toBe(indexBefore);
    expect(fs.readFileSync(p(".git/HEAD"), "utf8")).toMatch(/^ref: refs\/heads\//);
  });

  it("restores content in nested new directories and prunes them", async () => {
    const before = await guard.snapshot();
    fs.mkdirSync(p("web/src/new/deep"), { recursive: true });
    fs.writeFileSync(p("web/src/new/deep/a.ts"), "a");
    const changes = await guard.diff(before, await guard.snapshot());
    await guard.restore(before, changes);
    expect(fs.existsSync(p("web/src/new"))).toBe(false);
    expect(fs.existsSync(p("web/src"))).toBe(true);
  });
});
