/**
 * Content-pipeline harness for the adversarial suites: the real orchestrator, the real
 * git publisher against a local bare remote (publish-harness), fake roles, and hooks to
 * freeze the process at a chosen step ("crash") and restart against the same store.
 */
import fs from "node:fs";
import path from "node:path";
import { Orchestrator } from "../../src/orchestrator.js";
import { ContentPipeline, type Verdict } from "../../src/pipeline/index.js";
import { ExecGit, type GitRunner } from "../../src/publish/git.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import type { RoleId } from "../../src/roles/ids.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import type { Store } from "../../src/store/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, type PubHarness } from "../publish-harness.js";

export const POST = "content/posts/en/gpt-9-launch.mdx";
export const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";

export const roleOf = (req: RuntimeRequest): RoleId => (/Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "scout") as RoleId;

export const writeStep = (rel: string, body: string): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: rel, content: body } });

export interface PipeScript {
  /** Steps for the n-th writer run (global count across restarts is per harness). */
  writer?: (n: number, req: RuntimeRequest) => FakeStep[];
  verifier?: (n: number, req: RuntimeRequest) => FakeStep[];
}

export function defaultWriter(n: number): FakeStep[] {
  return [writeStep(POST, `---\ntitle: GPT-9\n---\nDraft number ${n}\n`), writeStep(POST_TR, `---\ntitle: GPT-9\n---\nTaslak ${n}\n`)];
}

export const verdictSteps = (v: unknown): FakeStep[] => [{ kind: "cost", usd: 0.05 }, { kind: "output", structured: v }];

export interface Pipe {
  orch: Orchestrator;
  publisher: GitPublisher;
  pipeline: ContentPipeline;
  runtime: FakeRuntime;
  requests: Array<{ role: RoleId; req: RuntimeRequest }>;
}

export function makePipe(
  h: PubHarness,
  script: PipeScript = {},
  opts: { store?: Store; clock?: () => Date; git?: GitRunner; dryRun?: boolean; lockTtlMs?: number; maxAttempts?: number; counters?: Record<string, number> } = {},
): Pipe {
  const counts = opts.counters ?? {};
  const requests: Pipe["requests"] = [];
  const store = opts.store ?? h.store;
  const clock = opts.clock ?? (() => NOW);
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    const n = (counts[role] = (counts[role] ?? 0) + 1);
    requests.push({ role, req });
    if (role === "writer") return [...(script.writer ?? defaultWriter)(n, req), { kind: "cost", usd: 0.5 }, { kind: "output", text: "done" }];
    if (role === "verifier") return (script.verifier ?? (() => verdictSteps({ verdict: "approved", reasons: [] })))(n, req);
    return [{ kind: "output", text: "ok" }];
  });
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: opts.dryRun ?? false, timeZone: "UTC", instanceId: "adv", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store, runtime, notifier: h.notifier, clock });
  const publisher = new GitPublisher({
    config: h.config,
    repoDir: h.work,
    roles: roles(),
    store,
    notifier: h.notifier,
    dryRun: opts.dryRun ?? false,
    gates: h.gates,
    clock,
    useLock: false,
    git: opts.git,
    onGitCommand: (a) => h.commands.push([...a]),
  });
  const pipeline = new ContentPipeline({
    // Fakes answer with plain verdicts; the production (strict) rule is tested in pipeline-content.test.ts.
    verdicts: "legacy-test-only",
    orchestrator: orch,
    publisher,
    store,
    notifier: h.notifier,
    config: { instanceId: "adv", dryRun: opts.dryRun ?? false },
    clock,
    maxAttempts: opts.maxAttempts,
    lockTtlMs: opts.lockTtlMs,
  });
  return { orch, publisher, pipeline, runtime, requests };
}

export async function enqueueTopic(h: PubHarness, title = "GPT-9 launch") {
  return (await h.store.enqueueTopic({ title, summary: "s", score: 80, dedupeKey: title, sourceItemIds: [1, 2], now: NOW }))!;
}

export const remoteHead = (h: PubHarness) => git(h.remote, "rev-parse", "main");
export const remoteFile = (h: PubHarness, rel: string): string | null => {
  try {
    return git(h.remote, "show", `main:${rel}`);
  } catch {
    return null;
  }
};
export const contentCommits = (h: PubHarness) => git(h.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("content: publish"));
export const workStatus = (h: PubHarness) => git(h.work, "status", "--porcelain", "--untracked-files=all");
export const exists = (h: PubHarness, rel: string) => fs.existsSync(path.join(h.work, rel));

// ------------------------------------------------------------- crashing ----

export interface Freezer {
  /** Resolves when the freeze point was hit (the "process" is now dead). */
  hit: Promise<void>;
}

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** A store whose matching call never returns (the process died at that point). */
export function freezingStore(store: Store, when: (method: string, args: unknown[]) => boolean): { store: Store } & Freezer {
  let fire!: () => void;
  const hit = new Promise<void>((r) => (fire = r));
  let frozen = false;
  const proxy = new Proxy(store, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        if (frozen) return never();
        if (when(String(prop), args)) {
          frozen = true;
          fire();
          return never();
        }
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { store: proxy, hit };
}

/** A git runner that dies before (or right after) the matching command. */
export function freezingGit(cwd: string, h: PubHarness, when: (args: readonly string[]) => boolean, after = false): { git: GitRunner } & Freezer {
  const real = new ExecGit(cwd, { author: h.config.author, onCommand: (a) => h.commands.push([...a]) });
  let fire!: () => void;
  const hit = new Promise<void>((r) => (fire = r));
  let frozen = false;
  return {
    hit,
    git: {
      async run(args, o) {
        if (frozen) return never();
        if (when(args)) {
          frozen = true;
          if (after) await real.run(args, o);
          fire();
          return never();
        }
        return real.run(args, o);
      },
    },
  };
}

export type { Verdict };
