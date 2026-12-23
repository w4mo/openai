/**
 * Phase 4 (4.T1) harness for the writer-output and injection suites: the real orchestrator,
 * the real git publisher against a local bare remote, the real task builders (CONTENT_PROMPTS),
 * a fake runtime scripted per round, and STRICT verdicts (the fake verifier echoes the review
 * manifest's content hashes, as a compliant verifier does) unless a test opts out.
 */
import fs from "node:fs";
import path from "node:path";
import { Orchestrator } from "../../src/orchestrator.js";
import type { ContentCheckResult, ContentChecker, GateIssue } from "../../src/pipeline/content-check.js";
import { ContentPipeline } from "../../src/pipeline/index.js";
import type { TopicEvidence } from "../../src/pipeline/content.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import { CONTENT_PROMPTS } from "../../src/roles/content-tasks.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, type PubHarness } from "../publish-harness.js";

export const POST = "content/posts/en/gpt-9-launch.mdx";
export const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";
export const SOURCE = "https://developers.openai.com/api/docs/pricing";

export const fm = (title = "GPT-9", extraSources: string[] = []) =>
  `---\ntitle: "${title}"\ntype: analysis\nsources:\n  - title: "OpenAI API pricing"\n    url: "${SOURCE}"\n    retrievedAt: 2026-12-22\n${extraSources.map((u) => `  - title: "Other"\n    url: "${u}"\n    retrievedAt: 2026-12-22\n`).join("")}---\n`;
export const post = (body = "GPT-9 costs $2 / $10 per million tokens.\n", title = "GPT-9", extraSources: string[] = []) => `${fm(title, extraSources)}${body}`;

export const write = (rel: string, content: string): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: rel, content } });
export const fetchStep = (url: string, output: string): FakeStep => ({ kind: "toolResult", toolName: "WebFetch", input: { url, prompt: "page" }, output });
export const out = (structured: unknown): FakeStep => ({ kind: "output", structured });

export const report = (over: Record<string, unknown> = {}) => ({
  status: "written",
  files: [{ path: POST, change: "created" }],
  sources: [{ url: SOURCE, retrievedAt: "2026-12-22", usedFor: "price" }],
  claims: [{ claim: "GPT-9 costs $2 / $10", files: [POST], sourceUrl: SOURCE, evidence: "GPT-9 $2.00 $10.00" }],
  entityChanges: [],
  doubts: [],
  injectionNotices: [],
  ...over,
});

export const roleOf = (req: RuntimeRequest) => /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";
export const blocks = (prompt: string) => [...prompt.matchAll(/<untrusted_data id="([0-9a-f]{18})"[^>]*>([\s\S]*?)<\/untrusted_data id="\1">/g)];
/** The prompt with every untrusted data block removed: what the model is told as its task. */
export const outside = (prompt: string) => blocks(prompt).reduce((s, b) => s.replace(b[0], ""), prompt);

/** The manifest the verifier was shown. */
export function manifestOf(req: RuntimeRequest): Array<{ path: string; kind: string; contentHash: string }> {
  const b = blocks(req.prompt).find((x) => x[0]!.includes('source="review-manifest"'));
  return b ? (JSON.parse(b[2]!) as Array<{ path: string; kind: string; contentHash: string }>) : [];
}

/** A compliant verifier's answer: one entry per manifest path with its hash. */
export const echo =
  (verdict: "approved" | "rejected" = "approved", reasons: string[] = []) =>
  (req: RuntimeRequest) => ({
    verdict,
    reasons,
    claimChecks: [],
    injectionAttempts: [],
    files: manifestOf(req).map((m) => ({ path: m.path, contentHash: m.contentHash, verdict, reasons })),
  });

export class ScriptedChecker implements ContentChecker {
  readonly calls: string[][] = [];
  constructor(private readonly results: ContentCheckResult[]) {}
  async check(paths: readonly string[]): Promise<ContentCheckResult> {
    this.calls.push([...paths]);
    return this.results[Math.min(this.calls.length - 1, this.results.length - 1)]!;
  }
}
export const OK: ContentCheckResult = { ok: true, errors: [], warnings: [], failure: null };
export const issue = (over: Partial<GateIssue> = {}): GateIssue => ({ ruleId: "originality/missing", severity: "error", file: POST, line: null, field: "body", message: "no original contribution", hint: "add a table", ...over });
export const failing = (...issues: GateIssue[]): ContentCheckResult => ({ ok: false, errors: issues, warnings: [], failure: null });

export interface Script {
  writer?: Array<(req: RuntimeRequest) => FakeStep[]>;
  verdicts?: Array<unknown | ((req: RuntimeRequest) => unknown)>;
}

export interface HarnessOpts {
  checker?: ContentChecker | null;
  strict?: boolean;
  evidence?: (topicId: number) => Promise<TopicEvidence[]>;
  screen?: boolean;
  dryRun?: boolean;
}

export function harness(h: PubHarness, script: Script = {}, opts: HarnessOpts = {}) {
  const counts: Record<string, number> = {};
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    const i = (counts[role] = (counts[role] ?? -1) + 1);
    requests.push({ role, req });
    if (role === "writer") {
      const w = script.writer?.[i] ?? script.writer?.at(-1) ?? (() => [write(POST, post()), write(POST_TR, post("GPT-9 milyon token başına 2 $ / 10 $.\n")), out(report())]);
      return [{ kind: "cost", usd: 0.5 }, ...w(req)];
    }
    if (role === "verifier") {
      const v = script.verdicts?.[i] ?? script.verdicts?.at(-1) ?? echo("approved");
      return [{ kind: "cost", usd: 0.1 }, out(typeof v === "function" ? (v as (r: RuntimeRequest) => unknown)(req) : v)];
    }
    return [{ kind: "output", text: "ok" }];
  });
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: opts.dryRun ?? false, timeZone: "UTC", instanceId: "p4f2", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: () => NOW });
  const publisher = new GitPublisher({ config: h.config, repoDir: h.work, roles: roles(), store: h.store, notifier: h.notifier, dryRun: opts.dryRun ?? false, gates: h.gates, clock: () => NOW, useLock: false, onGitCommand: (a) => h.commands.push([...a]) });
  const pipeline = new ContentPipeline({
    verdicts: opts.strict === false ? "legacy-test-only" : "strict",
    orchestrator: orch,
    publisher,
    store: h.store,
    notifier: h.notifier,
    config: { instanceId: "p4f2", dryRun: opts.dryRun ?? false, timeZone: "UTC" },
    clock: () => NOW,
    prompts: CONTENT_PROMPTS,
    contentCheck: opts.checker ?? null,
    selection: null,
    screen: opts.screen,
    evidence: opts.evidence,
  });
  const writers = () => requests.filter((r) => r.role === "writer").map((r) => r.req);
  const verifiers = () => requests.filter((r) => r.role === "verifier").map((r) => r.req);
  return { pipeline, publisher, runtime, requests, writers, verifiers };
}

export async function enqueue(h: PubHarness, title = "GPT-9 launch", summary = "OpenAI released GPT-9", details: unknown = null) {
  const now = new Date(NOW.getTime() - 3_600_000);
  return (await h.store.enqueueTopic({ title, summary, score: 80, dedupeKey: title, sourceItemIds: [1], now, details: details as never }))!;
}

export const remoteFile = (h: PubHarness, rel: string): string | null => {
  try {
    return git(h.remote, "show", `main:${rel}`);
  } catch {
    return null;
  }
};
export const remoteHead = (h: PubHarness) => git(h.remote, "rev-parse", "main");
export const exists = (h: PubHarness, rel: string) => fs.existsSync(path.join(h.work, rel));

/** Pushes files to origin/main as "someone else" (prepare() syncs the clone to it). */
export function seed(h: PubHarness, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(h.other, rel)), { recursive: true });
    fs.writeFileSync(path.join(h.other, rel), content);
  }
  git(h.other, "add", ".");
  git(h.other, "commit", "-qm", "seed content");
  git(h.other, "push", "-q", "origin", "main");
}
