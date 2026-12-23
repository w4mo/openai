import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { periodsFor, toMicros } from "../src/budget.js";
import { MemoryNotifier } from "../src/notify.js";
import type { PublishConfig } from "../src/publish/config.js";
import { FakeGateRunner, FakeHealthChecker } from "../src/publish/fake.js";
import { GitPublisher } from "../src/publish/publisher.js";
import type { RoleId } from "../src/roles/ids.js";
import { MemoryStore } from "../src/store/memory.js";
import { ZERO_USAGE } from "../src/store/types.js";
import { contentHashOf } from "../src/tree/file-state.js";
import { roles } from "./helpers.js";

const GIT_ENV = {
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Someone Else",
  GIT_AUTHOR_EMAIL: "else@example.com",
  GIT_COMMITTER_NAME: "Someone Else",
  GIT_COMMITTER_EMAIL: "else@example.com",
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
}

export const NOW = new Date("2026-12-22T10:00:00Z");

export interface PubHarness {
  root: string;
  remote: string;
  work: string;
  /** A second clone, used to move origin/main from "someone else". */
  other: string;
  store: MemoryStore;
  notifier: MemoryNotifier;
  gates: FakeGateRunner;
  health: FakeHealthChecker;
  commands: string[][];
  config: PublishConfig;
  publisher: GitPublisher;
  make(over?: Partial<PublishConfig>, deps?: { dryRun?: boolean; onGitCommand?: (a: readonly string[]) => void }): GitPublisher;
  run(role: RoleId, opts?: { status?: "succeeded" | "failed"; dryRun?: boolean }): Promise<string>;
  verify(draftPath: string, verdict?: "approved" | "rejected", repoDir?: string): Promise<void>;
  write(rel: string, content: string): void;
  cleanup(): void;
}

const SEED: Record<string, string> = {
  ".gitignore": "node_modules\n.env*\n",
  "README.md": "readme\n",
  "agent/src/x.ts": "export {};\n",
  "content/posts/en/hello.mdx": "---\ntitle: Hello\n---\nBody\n",
  "content/posts/tr/merhaba.mdx": "---\ntitle: Merhaba\n---\nGovde\n",
  "content/entities/companies/openai.json": '{"name":"OpenAI"}\n',
  "web/package.json": '{"name":"web"}\n',
  "web/src/a.ts": "export const a = 1;\n",
};

export function setup(): PubHarness {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agent-pub-")));
  const remote = path.join(root, "remote.git");
  const seed = path.join(root, "seed");
  const work = path.join(root, "work");
  const other = path.join(root, "other");
  fs.mkdirSync(remote);
  git(remote, "init", "--bare", "-q", "-b", "main");
  fs.mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  for (const [rel, content] of Object.entries(SEED)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), content);
  }
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(seed, "remote", "add", "origin", remote);
  git(seed, "push", "-q", "origin", "main");
  git(root, "clone", "-q", remote, work);
  git(root, "clone", "-q", remote, other);

  const store = new MemoryStore();
  const notifier = new MemoryNotifier();
  const gates = new FakeGateRunner();
  const health = new FakeHealthChecker();
  const commands: string[][] = [];
  const config: PublishConfig = {
    mode: "remote",
    dedicatedClone: true,
    expectedRemoteUrl: remote,
    remote: "origin",
    branch: "main",
    author: { name: "Model Ledger Agent", email: "agent@localhost" },
    sshKeyPath: undefined,
    pushRetries: 2,
    buildInContentGate: false,
    health: { targets: [{ url: "https://example.test/", expectedStatus: 200 }], initialDelayMs: 0, timeoutMs: 1000, retries: 0, retryDelayMs: 0 },
  };
  const make: PubHarness["make"] = (over = {}, deps = {}) =>
    new GitPublisher({
      config: { ...config, ...over },
      repoDir: work,
      roles: roles(),
      store,
      notifier,
      dryRun: deps.dryRun ?? false,
      gates,
      clock: () => NOW,
      onGitCommand: (a) => {
        commands.push([...a]);
        deps.onGitCommand?.(a);
      },
    });

  return {
    root,
    remote,
    work,
    other,
    store,
    notifier,
    gates,
    health,
    commands,
    config,
    publisher: make(),
    make,
    async run(role, opts = {}) {
      const runId = randomUUID();
      const r = await store.reserveRun({
        runId,
        role,
        model: "m",
        dryRun: opts.dryRun ?? false,
        inputSummary: "t",
        amountMicros: toMicros(1),
        period: periodsFor(NOW, "UTC"),
        caps: { dailyMicros: toMicros(100), monthlyMicros: toMicros(1000) },
        dailyCapExempt: false,
        now: NOW,
      });
      expect(r.ok).toBe(true);
      await store.settleRun({ runId, status: opts.status ?? "succeeded", costMicros: 0, usage: ZERO_USAGE, outcome: null, error: null, now: NOW });
      return runId;
    },
    // Like the pipeline: a verdict covers the file's content as it is now (its blob id).
    async verify(draftPath, verdict = "approved", repoDir = work) {
      await store.recordVerification({ runId: null, topicId: null, draftPath, verdict, attempt: 1, reasons: [], contentHash: contentHashOf(repoDir, draftPath), now: NOW });
    },
    write(rel, content) {
      fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
      fs.writeFileSync(path.join(work, rel), content);
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Commands issued must never force, rewrite remote history, or stage broadly. */
export function assertSafeCommands(commands: readonly string[][]): void {
  for (const c of commands) {
    const line = c.join(" ");
    expect(c.some((a) => a.startsWith("--force-with") || a === "--mirror" || a === "--delete" || a.startsWith("+")), line).toBe(false);
    if (c[0] === "push" || c[0] === "fetch") expect(c.includes("-f") || c.includes("--force"), line).toBe(false);
    if (c[0] === "push") expect(c, line).toEqual(["push", "--porcelain", "origin", "HEAD:refs/heads/main"]);
    if (c[0] === "add") {
      expect(c[1], line).toBe("--");
      expect(c.slice(2).every((p) => p !== "." && !p.startsWith("-")), line).toBe(true);
    }
    expect(c.includes("--no-verify") || c.includes("-A") || c.includes("--all"), line).toBe(false);
  }
}
