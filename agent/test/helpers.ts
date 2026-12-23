import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRoles } from "../src/roles/registry.js";

export const TEST_CONFIG = {
  models: { scout: "claude-haiku-5-5", writer: "claude-opus-5-5", verifier: "claude-sonnet-5-5", auditor: "claude-opus-5-5" },
  budget: { monthlyUsd: 200, dailyUsd: 10, perRunUsd: { scout: 0.5, writer: 5, verifier: 1.5, auditor: 8 } },
} as const;

export const roles = () =>
  buildRoles({ models: { ...TEST_CONFIG.models }, budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } } });

/** A temporary git repository shaped like the real one. Returns its canonical path. */
export function makeTempRepo(): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agent-repo-")));
  const files: Record<string, string> = {
    ".gitignore": "node_modules\n.env*\n!.env.example\n",
    ".env": "ANTHROPIC_API_KEY=sk-ant-test-secret-value\n",
    ".env.example": "ANTHROPIC_API_KEY=\n",
    "agent/src/cli.ts": "export {};\n",
    "content/posts/en/hello.mdx": "---\ntitle: Hello\n---\nBody\n",
    "content/posts/tr/merhaba.mdx": "---\ntitle: Merhaba\n---\nGovde\n",
    "content/entities/companies/openai.json": '{"name":"OpenAI"}\n',
    "web/package.json": '{"name":"web"}\n',
    "web/src/app/page.tsx": "export default function Page() { return null; }\n",
    "docker-compose.yml": "services: {}\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

export function rmrf(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function isCaseInsensitiveFs(dir: string): boolean {
  const probe = path.join(dir, "CaseProbe");
  fs.writeFileSync(probe, "");
  try {
    return fs.existsSync(path.join(dir, "caseprobe"));
  } finally {
    fs.rmSync(probe);
  }
}
