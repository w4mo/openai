import { describe, expect, it } from "vitest";
import { checkShell, isSafeAllowlistEntry } from "../src/policy/shell.js";
import { checkFetchUrl } from "../src/policy/urls.js";
import { AUDITOR_COMMANDS } from "../src/roles/registry.js";

const ALLOW = [...AUDITOR_COMMANDS];

describe("checkShell", () => {
  it("allows exact allowlisted commands, tolerating whitespace", () => {
    expect(checkShell({ command: "cd web && npm run build" }, ALLOW).ok).toBe(true);
    expect(checkShell({ command: "  cd web  &&   npm test " }, ALLOW).ok).toBe(true);
  });

  it.each([
    "cd web && npm run build > ../agent/src/cli.ts",
    "cd web && npm run build >> /tmp/x",
    "cd web && npm run build 2> ../.env",
    "cd web && npm run build; rm -rf ../agent",
    "cd web && npm run build && cat ../.env",
    "cd web && npm run build | tee ../agent/x",
    "cd web && npm run build $(touch ../agent/x)",
    "cd web && npm run build `id`",
    "cd web && npm run build -- --outDir ../agent",
    "cd .. && npm run build",
    "FOO=1 cd web && npm run build",
    "cd web && npm run build &",
    "npm run build",
    "echo hi > content/x.mdx",
    "cat .env",
    "env",
  ])("denies %j", (command) => {
    expect(checkShell({ command }, ALLOW).ok).toBe(false);
  });

  it("denies multi-line commands, background runs and sandbox opt-outs", () => {
    expect(checkShell({ command: "cd web && npm test\nrm -rf /" }, ALLOW).ok).toBe(false);
    expect(checkShell({ command: "cd web && npm test", run_in_background: true }, ALLOW).ok).toBe(false);
    expect(checkShell({ command: "cd web && npm test", dangerouslyDisableSandbox: true }, ALLOW).ok).toBe(false);
  });

  it("denies everything when the role has no shell", () => {
    expect(checkShell({ command: "cd web && npm test" }, null)).toMatchObject({ ok: false, code: "shell_not_allowed" });
  });

  it("only accepts simple allowlist entries", () => {
    for (const c of ALLOW) expect(isSafeAllowlistEntry(c)).toBe(true);
    expect(isSafeAllowlistEntry("npm run build; curl x")).toBe(false);
    expect(isSafeAllowlistEntry("cd ../ && npm test")).toBe(false);
    expect(isSafeAllowlistEntry("bash -c 'x'")).toBe(false);
  });
});

describe("checkFetchUrl", () => {
  it.each(["https://openai.com/blog", "https://www.anthropic.com/news/x?y=1", "http://example.org/feed.xml"])("allows %s", (u) => {
    expect(checkFetchUrl(u).ok).toBe(true);
  });

  it.each([
    "file:///etc/passwd",
    "ftp://example.com/x",
    "http://localhost:3000",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
    "http://[::1]/",
    "http://db/",
    "http://agent-db-1.internal/",
    "http://printer.local/",
    "https://user:pass@example.com/",
    "https://example.com:5432/",
    "not a url",
  ])("denies %s", (u) => {
    expect(checkFetchUrl(u).ok).toBe(false);
  });

  it("applies a per-role domain list", () => {
    expect(checkFetchUrl("https://docs.anthropic.com/x", ["anthropic.com"]).ok).toBe(true);
    expect(checkFetchUrl("https://evil-anthropic.com/x", ["anthropic.com"]).ok).toBe(false);
  });
});
