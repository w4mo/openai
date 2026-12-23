/**
 * Shared harness for the P4 dry-run / publish / report suites (fork F4): the real
 * orchestrator, the real git publisher against a local bare remote (publish-harness), the
 * real content pipeline with CONTENT_PROMPTS, and a fake runtime scripted per role.
 * Every dry-run flag (pipeline config, orchestrator config, publisher deps, per-call option)
 * can be set independently, so the tests can probe each layer.
 */
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { DryRunArchive } from "../../src/dryrun/archive.js";
import { Orchestrator } from "../../src/orchestrator.js";
import type { ContentCheckResult, ContentChecker, GateIssue } from "../../src/pipeline/content-check.js";
import { ContentPipeline } from "../../src/pipeline/index.js";
import type { PublishConfig } from "../../src/publish/config.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import { CONTENT_PROMPTS } from "../../src/roles/content-tasks.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import type { Store } from "../../src/store/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, type PubHarness } from "../publish-harness.js";
import { detailsFromSpec, type Spec } from "../topic-spec.js";

export const POST = "content/posts/en/gpt-9-launch.mdx";
export const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";
export const MODEL = "content/entities/models/gpt-9.json";
export const SOURCE = "https://developers.openai.com/api/docs/pricing";
export const HUB = "content/hubs/en/openai.mdx";
export const HUB_TR = "content/hubs/tr/openai.mdx";

export const post = (extra = "") =>
  `---\ntitle: "GPT-9"\ntype: analysis\nsources:\n  - title: "OpenAI API pricing"\n    url: "${SOURCE}"\n    retrievedAt: 2026-12-22\n---\nGPT-9 costs $2 / $10 per million tokens.${extra}\n`;
export const write = (rel: string, content: string): FakeStep => ({ kind: "tool", toolName: "Write", input: { file_path: rel, content } });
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
export const approve = { verdict: "approved", reasons: [], claimChecks: [{ file: POST, claim: "GPT-9 costs $2 / $10", sourceUrl: SOURCE, status: "supported" }], injectionAttempts: [] };
export const reject = (why = "Fiyat kaynakta yok") => ({ verdict: "rejected", reasons: [why], claimChecks: [], injectionAttempts: [] });

export const MODEL_JSON = (input: number, output: number, history = "[]") =>
  `{\n  "id": "gpt-9",\n  "slug": "gpt-9",\n  "name": "GPT-9",\n  "companyId": "openai",\n  "status": "current",\n  "modalities": ["text"],\n  "pricing": { "inputPerMTok": ${input}, "outputPerMTok": ${output}, "currency": "USD", "asOf": "2026-12-01", "sourceUrl": "${SOURCE}" },\n  "priceHistory": ${history},\n  "summary": { "en": "x", "tr": "x" }\n}\n`;
export const COMPANY = '{"id":"openai","slug":"openai","name":"OpenAI","website":"https://openai.com"}\n';

export const hub = (day: string, extra = "") =>
  `---\nlang: en\ncompany: openai\nupdatedAt: ${day}\ndescription: "What OpenAI offers through its API, with prices and official links. Independent, not affiliated."\nsummary:\n  - "OpenAI makes ChatGPT and sells API access to its models."\n  - "Model Ledger is an independent publication."\nsources:\n  - title: "OpenAI API pricing"\n    url: "${SOURCE}"\n    publisher: "OpenAI"\n    retrievedAt: ${day}\n  - title: "About OpenAI"\n    url: "https://openai.com/about/"\n    publisher: "OpenAI"\n    retrievedAt: ${day}\ndraft: false\n---\n\nOpenAI makes ChatGPT and the GPT models and sells API access to them. GPT-9 costs $2 / $10 per million tokens.${extra}\n\n## What OpenAI offers\n\nChatGPT plans and a paid API billed separately, with its own keys, account and invoices for every organisation.\n\n## OpenAI and this site\n\nModel Ledger is an independent publication. It is not affiliated with OpenAI. OpenAI's official website is openai.com.\n`;
export const hubTr = (day: string) =>
  hub(day)
    .replace("lang: en", "lang: tr")
    .replace("## OpenAI and this site\n\nModel Ledger is an independent publication. It is not affiliated with OpenAI.", "## OpenAI ile bu sitenin ilişkisi\n\nModel Ledger bağımsız bir yayındır. OpenAI ile bir bağlantısı yoktur.");
export const hubReport = report({ files: [{ path: HUB, change: "updated" }, { path: HUB_TR, change: "updated" }], claims: [] });

export const roleOf = (req: RuntimeRequest) => /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";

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
  writer?: Array<((req: RuntimeRequest) => FakeStep[]) | undefined>;
  verdicts?: Array<unknown | ((req: RuntimeRequest) => unknown)>;
  /** Replaces the verifier steps entirely for the n-th verifier run (0-based). */
  verifierSteps?: Array<((req: RuntimeRequest) => FakeStep[]) | undefined>;
}

export interface HarnessOpts {
  /** ContentPipeline config.dryRun. */
  pipelineDry?: boolean;
  /** Orchestrator config.dryRun (recorded on every run record). */
  orchDry?: boolean;
  /** GitPublisher deps.dryRun (the global flag). */
  publisherDry?: boolean;
  checker?: ContentChecker;
  selection?: boolean;
  hubs?: boolean;
  archive?: DryRunArchive | null;
  brokenDraftCheck?: boolean;
  strict?: boolean;
  store?: Store;
  budget?: { monthlyUsd?: number; dailyUsd?: number };
  clock?: () => Date;
  publishConfig?: Partial<PublishConfig>;
  maxAttempts?: number;
  timeZone?: string;
}

export function harness(h: PubHarness, script: Script = {}, opts: HarnessOpts = {}) {
  const counts: Record<string, number> = {};
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const store = opts.store ?? h.store;
  const clock = opts.clock ?? (() => NOW);
  const runtime = new FakeRuntime((req) => {
    const role = roleOf(req);
    const i = (counts[role] = (counts[role] ?? -1) + 1);
    requests.push({ role, req });
    if (role === "writer") {
      const w = script.writer?.[i] ?? (() => [write(POST, post()), write(POST_TR, post(" Türkçe.")), { kind: "output", structured: report() } as FakeStep]);
      return [{ kind: "cost", usd: 0.5 }, ...w(req)];
    }
    if (role === "verifier") {
      const custom = script.verifierSteps?.[i];
      if (custom) return custom(req);
      const v = script.verdicts?.[i] ?? approve;
      return [{ kind: "cost", usd: 0.1 }, { kind: "output", structured: typeof v === "function" ? (v as (r: RuntimeRequest) => unknown)(req) : v }];
    }
    return [{ kind: "output", text: "ok" }];
  });
  const budget = { ...TEST_CONFIG.budget, ...opts.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } };
  const tz = opts.timeZone ?? "UTC";
  const config = { budget, dryRun: opts.orchDry ?? false, timeZone: tz, instanceId: "p4", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store, runtime, notifier: h.notifier, clock });
  const publisher = new GitPublisher({
    config: { ...h.config, ...opts.publishConfig },
    repoDir: h.work,
    roles: roles(),
    store,
    notifier: h.notifier,
    dryRun: opts.publisherDry ?? false,
    gates: h.gates,
    clock,
    useLock: false,
    onGitCommand: (a) => h.commands.push([...a]),
  });
  const pipeline = new ContentPipeline({
    verdicts: opts.strict ? "strict" : "legacy-test-only",
    orchestrator: orch,
    publisher,
    store,
    notifier: h.notifier,
    config: { instanceId: "p4", dryRun: opts.pipelineDry ?? false, timeZone: tz },
    clock,
    prompts: CONTENT_PROMPTS,
    contentCheck: opts.checker ?? null,
    selection: opts.selection ? {} : null,
    hubs: opts.hubs ? { refresh: { enabled: true, maxAgeDays: 30 } } : null,
    archive: opts.archive ?? null,
    brokenDraftCheck: opts.brokenDraftCheck ?? false,
    maxAttempts: opts.maxAttempts,
  });
  const writers = () => requests.filter((r) => r.role === "writer").map((r) => r.req);
  const verifiers = () => requests.filter((r) => r.role === "verifier").map((r) => r.req);
  return { pipeline, publisher, orch, runtime, requests, writers, verifiers, store };
}

/** All three layers dry (the production wiring with AGENT_DRY_RUN=true). */
export const ALL_DRY: HarnessOpts = { pipelineDry: true, orchDry: true, publisherDry: true };

export async function enqueue(h: PubHarness, title = "GPT-9 launch", summary = "OpenAI released GPT-9", spec?: Spec, store: Store = h.store) {
  const now = new Date(NOW.getTime() - 3_600_000);
  return (await store.enqueueTopic({ title, summary, score: 80, dedupeKey: title, sourceItemIds: [1], now, details: spec ? detailsFromSpec(spec, now, ["gpt-9"]) : null }))!;
}

export const remoteFile = (h: PubHarness, rel: string): string | null => {
  try {
    return git(h.remote, "show", `main:${rel}`);
  } catch {
    return null;
  }
};

export const remoteHead = (h: PubHarness) => git(h.remote, "rev-parse", "main");

/** No git command that writes history or the remote was issued. */
export function expectNoCommitOrPush(h: PubHarness) {
  const writes = h.commands.filter((c) => ["commit", "push", "merge", "revert", "cherry-pick", "tag"].includes(c[0]!) && !c.includes("--abort"));
  expect(writes, "git commands that write history or the remote").toEqual([]);
}

export const blocks = (prompt: string) => [...prompt.matchAll(/<untrusted_data id="([0-9a-f]{18})"[^>]*>([\s\S]*?)<\/untrusted_data id="\1">/g)];

/** The review manifest of a verifier request (path + contentHash per presented file). */
export function manifestOf(req: RuntimeRequest): Array<{ path: string; kind: string; contentHash: string }> {
  const b = blocks(req.prompt).find((x) => x[0]!.includes("review-manifest"));
  return b ? (JSON.parse(b[2]!) as Array<{ path: string; kind: string; contentHash: string }>) : [];
}
