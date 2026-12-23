import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveRepoPath, type FsProbe } from "../src/policy/resolve.js";
import { isCaseInsensitiveFs, makeTempRepo, rmrf } from "./helpers.js";

let repo: string;
let outside: string;

beforeAll(() => {
  repo = makeTempRepo();
  outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agent-outside-")));
  fs.writeFileSync(path.join(outside, "target.txt"), "x");
  // content/posts/escape -> a directory outside the repo
  fs.symlinkSync(outside, path.join(repo, "content/posts/escape"));
  // content/posts/en/to-agent.mdx -> agent/src/cli.ts (inside the repo, but a denied area)
  fs.symlinkSync(path.join(repo, "agent/src/cli.ts"), path.join(repo, "content/posts/en/to-agent.mdx"));
  // content/posts/agent-dir -> agent/ (relative link)
  fs.symlinkSync("../../agent", path.join(repo, "content/posts/agent-dir"));
  // dangling link whose target could be created later
  fs.symlinkSync(path.join(outside, "not-yet"), path.join(repo, "content/posts/dangling"));
});

afterAll(() => {
  rmrf(repo);
  rmrf(outside);
});

const resolve = (raw: unknown) => resolveRepoPath(raw, repo, repo);

describe("resolveRepoPath", () => {
  it("resolves relative and absolute in-repo paths", () => {
    expect(resolve("content/posts/en/hello.mdx")).toMatchObject({ ok: true, rel: "content/posts/en/hello.mdx", exists: true });
    expect(resolve(path.join(repo, "content/posts/en/new.mdx"))).toMatchObject({ ok: true, rel: "content/posts/en/new.mdx", exists: false });
    expect(resolve("content/posts/en/new-dir/deeper/x.mdx")).toMatchObject({ ok: true, rel: "content/posts/en/new-dir/deeper/x.mdx" });
  });

  it.each(["../x", "content/../../x", "content/posts/../../../etc/passwd", "/etc/passwd", "/tmp/x"])("rejects traversal %s", (p) => {
    expect(resolve(p)).toMatchObject({ ok: false, code: "outside_repo" });
  });

  it("collapses in-repo .. to the real target", () => {
    expect(resolve("content/posts/../../agent/src/cli.ts")).toMatchObject({ ok: true, rel: "agent/src/cli.ts" });
  });

  it("follows a directory symlink that escapes the repo", () => {
    expect(resolve("content/posts/escape/target.txt")).toMatchObject({ ok: false, code: "outside_repo" });
    expect(resolve("content/posts/escape/new-file.mdx")).toMatchObject({ ok: false, code: "outside_repo" });
  });

  it("follows a file symlink into a denied area", () => {
    expect(resolve("content/posts/en/to-agent.mdx")).toMatchObject({ ok: true, rel: "agent/src/cli.ts" });
  });

  it("follows a relative directory symlink into agent/", () => {
    expect(resolve("content/posts/agent-dir/src/new.ts")).toMatchObject({ ok: true, rel: "agent/src/new.ts" });
  });

  it("refuses dangling symlinks", () => {
    expect(resolve("content/posts/dangling")).toMatchObject({ ok: false, code: "symlink_escape" });
    expect(resolve("content/posts/dangling/x.mdx")).toMatchObject({ ok: false, code: "symlink_escape" });
  });

  it("reports hard links", () => {
    const linked = path.join(repo, "content/posts/en/hard.mdx");
    fs.linkSync(path.join(repo, "agent/src/cli.ts"), linked);
    try {
      const r = resolve("content/posts/en/hard.mdx");
      expect(r.ok && r.nlink).toBe(2);
    } finally {
      fs.rmSync(linked);
    }
  });

  it("restores on-disk case on case-insensitive file systems", () => {
    if (!isCaseInsensitiveFs(repo)) return; // Linux CI: "AGENT/" is simply a different, new directory.
    expect(resolve("AGENT/src/cli.ts")).toMatchObject({ ok: true, rel: "agent/src/cli.ts" });
    expect(resolve("Content/Posts/EN/hello.mdx")).toMatchObject({ ok: true, rel: "content/posts/en/hello.mdx" });
    expect(resolve("CONTENT/posts/en/brand-new.mdx")).toMatchObject({ ok: true, rel: "content/posts/en/brand-new.mdx" });
  });

  it("rejects malformed input before touching the file system", () => {
    expect(resolve("content\\posts")).toMatchObject({ ok: false, code: "invalid_path" });
    expect(resolve(null)).toMatchObject({ ok: false, code: "invalid_path" });
  });

  it("refuses symlink loops", () => {
    const probe: FsProbe = {
      realpath: () => {
        throw Object.assign(new Error("loop"), { code: "ELOOP" });
      },
      lstat: () => null,
    };
    expect(resolveRepoPath("a/b", "/repo", "/repo", probe)).toMatchObject({ ok: false, code: "symlink_escape" });
  });
});
