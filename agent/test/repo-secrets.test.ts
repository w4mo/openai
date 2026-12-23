/**
 * Secret registration from the clone (src/tree/repo-secrets.ts): real secret material is
 * registered and masked; words from tracked agent notes (.claude/skills/**) are not, while the
 * read guard still denies those paths.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkRead } from "../src/policy/paths.js";
import { holdsSecretMaterial, registerRepoSecrets } from "../src/tree/repo-secrets.js";
import { redact } from "../src/util/redact.js";

let root: string;
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-secrets-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("registerRepoSecrets", () => {
  it("does not register ordinary words from .claude/skills notes (they were masked as *** in model output)", () => {
    const words = ["citations-vs-recommendations", "openai.com.tr", "platform-ranking-factors", "LinkedInArticles2026", "answer-accuracy.md"];
    put(".claude/skills/ai-seo/SKILL.md", `# AI SEO\n\nname: ai-seo\nsee: ${words.join(" ")}\n`);
    put(".claude/skills/ai-seo/references/x.json", JSON.stringify({ title: "format-volatility-notes", key: "positioning-and-consensus" }));
    put("content/posts/en/p.mdx", "---\ntitle: x\n---\nBody\n");
    expect(registerRepoSecrets(root)).toBe(0);
    for (const w of [...words, "format-volatility-notes", "positioning-and-consensus"]) expect(redact(`we cite ${w} here`)).toBe(`we cite ${w} here`);
    // The read guard is unchanged: the model still cannot read those files.
    expect(checkRead(".claude/skills/ai-seo/SKILL.md").ok).toBe(false);
    expect(checkRead(".claude/settings.local.json").ok).toBe(false);
  });

  it("registers and masks values from real secret material (env files, keys, credentials, local Claude settings)", () => {
    const vals = {
      env: "sk-ant-api03-Zr9xQ4vB7nKp2LmW8tYc",
      npmrc: "npm_Q8w2E4r6T8y0U2i4O6p8",
      pem: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7",
      cred: "gsc-private-key-id-77f3a9c2e1d4",
      local: "sk-local-settings-8c1e4f9a2b7d",
    };
    put(".env", `ANTHROPIC_API_KEY=${vals.env}\n`);
    put("web/.npmrc", `//registry.npmjs.org/:_authToken=${vals.npmrc}\n`);
    put("deploy/keys/server.pem", `-----BEGIN PRIVATE KEY-----\n${vals.pem}\n-----END PRIVATE KEY-----\n`);
    put("agent/credentials-gsc.json", JSON.stringify({ private_key_id: vals.cred }));
    put(".claude/settings.local.json", JSON.stringify({ env: { ANTHROPIC_API_KEY: vals.local } }));
    put("agent/.env.example", "ANTHROPIC_API_KEY=example-placeholder-value-123\n");
    expect(registerRepoSecrets(root)).toBe(5);
    for (const v of Object.values(vals)) {
      expect(redact(`leak: ${v}`)).not.toContain(v);
    }
    // .env.example is readable documentation, not a secret.
    expect(redact("example-placeholder-value-123")).toBe("example-placeholder-value-123");
  });

  it("every path that holds secret material is also denied to the model's reads", () => {
    const samples = [".env", "web/.env.local", ".envrc", ".npmrc", ".yarnrc.yml", ".pnpmrc", ".netrc", "a/b.pem", "x.key", "c.p12", "d.pfx", "id_rsa", "id_ed25519.pub", ".ssh/config", ".aws/credentials", "secrets/token.txt", "credentials.json", "service-account-gsc.json", ".claude/settings.local.json"];
    for (const s of samples) {
      expect(holdsSecretMaterial(s), s).toBe(true);
      expect(checkRead(s).ok, s).toBe(false);
    }
    for (const s of [".claude/skills/ai-seo/SKILL.md", ".claude/settings.json", ".git/config", "agent/.env.example", "content/posts/en/a.mdx"]) expect(holdsSecretMaterial(s), s).toBe(false);
  });
});
