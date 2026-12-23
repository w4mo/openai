import { describe, expect, it } from "vitest";
import { checkRead, checkSearchPattern, checkWrite, matchesGlobalDeny, validateRawPath } from "../src/policy/paths.js";

const WRITER = ["content/posts/**/*.mdx", "content/entities/**/*.json", "content/hubs/**/*.mdx"];
const AUDITOR = ["web/**", "content/**"];

describe("validateRawPath", () => {
  it.each([
    ["", "non-empty"],
    ["a\u0000b", "control"],
    ["a\nb", "control"],
    ["content\\posts\\x.mdx", "backslash"],
    ["~/.ssh/id_rsa", "home"],
    ["file:///etc/passwd", "URL"],
  ])("rejects %j", (raw, why) => {
    const r = validateRawPath(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.toLowerCase()).toContain(why.toLowerCase());
  });

  it("rejects non-strings", () => {
    expect(validateRawPath(42).ok).toBe(false);
    expect(validateRawPath(undefined).ok).toBe(false);
  });

  it("normalises to NFC", () => {
    const nfd = "content/posts/tr/ş.mdx"; // s + combining cedilla
    const r = validateRawPath(nfd);
    expect(r.ok && r.value).toBe("content/posts/tr/ş.mdx");
  });
});

describe("checkWrite", () => {
  it("allows the writer's posts and entities", () => {
    expect(checkWrite("content/posts/en/new-post.mdx", WRITER).ok).toBe(true);
    expect(checkWrite("content/posts/tr/yeni-yazi.mdx", WRITER).ok).toBe(true);
    expect(checkWrite("content/entities/models/gpt-6.json", WRITER).ok).toBe(true);
    expect(checkWrite("content/hubs/en/openai.mdx", WRITER).ok).toBe(true);
  });

  it("hub globs never reach dotfiles, other extensions or other directories", () => {
    for (const p of ["content/hubs/en/.env", "content/hubs/en/openai.json", "content/hubs/en/openai.mdx.sh", "content/hubsx/en/openai.mdx", "content/hubs/../agent/x.mdx"]) {
      expect(checkWrite(p, WRITER).ok, p).toBe(false);
    }
  });

  it.each([
    "content/posts/en/new.js",
    "content/entities/models/x.mdx",
    "content/other/x.mdx",
    "web/src/app/page.tsx",
    "README.md",
  ])("denies %s outside the writer allowlist", (p) => {
    const v = checkWrite(p, WRITER);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe("not_in_allowlist");
  });

  it("never matches dotfiles through an allow glob", () => {
    expect(checkWrite("content/posts/en/.hidden.mdx", WRITER).ok).toBe(false);
    expect(checkWrite("web/.next/cache/x", AUDITOR).ok).toBe(false);
  });

  it.each([
    "agent/src/cli.ts",
    "agent",
    ".git/config",
    ".git/hooks/pre-commit",
    "content/.git/HEAD",
    ".env",
    "web/.env.local",
    "content/posts/en/.env",
    "docker-compose.yml",
    "web/docker-compose.override.yml",
    "web/Dockerfile",
    "web/Dockerfile.prod",
    ".github/workflows/deploy.yml",
    "web/.github/workflows/x.yml",
    ".claude/settings.json",
    "web/.claude/settings.local.json",
    "web/AGENTS.md",
    "web/CLAUDE.md",
    ".mcp.json",
    "web/node_modules/next/index.js",
    "reports/2026-12-22.md",
    "web/server.pem",
    "web/coolify.json",
    "web/.npmrc",
  ])("globally denies %s even for the auditor", (p) => {
    const v = checkWrite(p, AUDITOR);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(["global_deny", "not_in_allowlist"]).toContain(v.code);
    expect(checkWrite(p, ["**"]).ok).toBe(false);
  });

  it.each(["AGENT/src/cli.ts", "Agent/x", ".GIT/config", ".Env", "WEB/DOCKERFILE", "Docker-Compose.YML", ".GitHub/workflows/x.yml"])(
    "global denies are case-insensitive (%s)",
    (p) => {
      expect(matchesGlobalDeny(p)).toBe(true);
      expect(checkWrite(p, ["**"]).ok).toBe(false);
    },
  );

  it("allow globs are case-sensitive, so a case variant of an allowed dir is not allowed", () => {
    expect(checkWrite("Content/posts/en/x.mdx", WRITER).ok).toBe(false);
  });

  it.each(["../outside", "content/../agent/x", "./content/x.mdx", "/etc/passwd", "content//x.mdx", ""])(
    "rejects unclean relative path %j",
    (p) => {
      const v = checkWrite(p, ["**"]);
      expect(v.ok).toBe(false);
    },
  );

  it("denies all writes for roles without globs", () => {
    const v = checkWrite("content/posts/en/x.mdx", []);
    expect(v.ok).toBe(false);
  });
});

describe("checkRead", () => {
  it("allows ordinary files and the repo root", () => {
    expect(checkRead("").ok).toBe(true);
    expect(checkRead("content/posts/en/hello.mdx").ok).toBe(true);
    expect(checkRead("agent/src/cli.ts").ok).toBe(true);
    expect(checkRead(".env.example").ok).toBe(true);
    expect(checkRead("agent/.env.example").ok).toBe(true);
  });

  it.each([".env", "web/.env.local", "agent/.env.production", ".ENV", ".git/config", "web/.npmrc", "x/id_rsa", "certs/a.pem", "secrets/token.txt", ".claude/settings.local.json"])(
    "denies secret path %s",
    (p) => {
      const v = checkRead(p);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.code).toBe("secret_path");
    },
  );
});

describe("checkSearchPattern", () => {
  it("allows ordinary patterns", () => {
    expect(checkSearchPattern("**/*.mdx").ok).toBe(true);
    expect(checkSearchPattern(undefined).ok).toBe(true);
  });
  it.each(["/etc/*", "../**", "**/.env*", "**/.git/**", "**/*.pem", "~/x"])("denies %s", (p) => {
    expect(checkSearchPattern(p).ok).toBe(false);
  });
});
