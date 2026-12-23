/**
 * 4.T1 area 4: the verifier round under the production (strict) verdict rule. Fake runtime,
 * real orchestrator, real git publisher against a local bare remote. Each scenario feeds the
 * pipeline one shape of verifier answer (or failure) and checks what is recorded, published,
 * discarded, notified and reported.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toMicros } from "../../src/budget.js";
import { Orchestrator } from "../../src/orchestrator.js";
import { ContentPipeline, parseVerdict, verdictFor, verdictProblems } from "../../src/pipeline/content.js";
import { GitPublisher } from "../../src/publish/publisher.js";
import { generateDailyReport } from "../../src/reports/index.js";
import { FakeRuntime, type FakeStep } from "../../src/runtime/fake.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { roles, TEST_CONFIG } from "../helpers.js";
import { git, NOW, setup, type PubHarness } from "../publish-harness.js";

const POST = "content/posts/en/gpt-9-launch.mdx";
const POST_TR = "content/posts/tr/gpt-9-cikti.mdx";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

type Manifest = Array<{ path: string; kind: string; contentHash: string | null }>;
type FileEntry = { path: string; contentHash?: string; verdict: string; reasons: string[] };

const blocks = (prompt: string) => [...prompt.matchAll(/<untrusted_data id="([0-9a-f]{18})"[^>]*>([\s\S]*?)<\/untrusted_data id="\1">/g)];
const manifestOf = (req: RuntimeRequest): Manifest => JSON.parse(blocks(req.prompt).find((b) => b[0].includes('source="review-manifest"'))![2]!) as Manifest;

/** A compliant verifier's answer: every manifest entry echoed, optionally tweaked. */
const echo =
  (verdict: "approved" | "rejected", tweak: (files: FileEntry[]) => unknown[] = (f) => f, reasons: string[] = []) =>
  (req: RuntimeRequest) => ({
    verdict,
    reasons,
    files: tweak(manifestOf(req).map((m) => ({ path: m.path, contentHash: m.contentHash ?? undefined, verdict, reasons: verdict === "rejected" ? ["figure unsupported"] : [] }))),
  });

const draft = (n: number) => [
  { kind: "tool", toolName: "Write", input: { file_path: POST, content: `---\ntitle: GPT-9\n---\nDraft number ${n}\n` } },
  { kind: "tool", toolName: "Write", input: { file_path: POST_TR, content: `---\ntitle: GPT-9\n---\nTaslak ${n}\n` } },
] as FakeStep[];

interface Script {
  /** Writer steps per round (1-based global count). */
  writer?: (n: number) => FakeStep[];
  /** Verifier answer per round: a structured verdict function, or raw steps. */
  verifier?: Array<((req: RuntimeRequest) => unknown) | { steps: FakeStep[] }>;
}

function harness(script: Script = {}, opts: { maxAttempts?: number } = {}) {
  const counts: Record<string, number> = {};
  const requests: Array<{ role: string; req: RuntimeRequest }> = [];
  const runtime = new FakeRuntime((req) => {
    const role = /Your role: (\w+)/.exec(req.systemPrompt)?.[1] ?? "?";
    const n = (counts[role] = (counts[role] ?? 0) + 1);
    requests.push({ role, req });
    if (role === "writer") return [...(script.writer ?? draft)(n), { kind: "cost", usd: 0.5 }, { kind: "output", text: "done" }];
    if (role === "verifier") {
      const v = script.verifier?.[n - 1] ?? echo("approved");
      if (typeof v === "object" && "steps" in v) return v.steps;
      return [{ kind: "cost", usd: 0.05 }, { kind: "output", structured: v(req) }];
    }
    return [{ kind: "output", text: "ok" }];
  });
  const config = { budget: { ...TEST_CONFIG.budget, perRunUsd: { ...TEST_CONFIG.budget.perRunUsd } }, dryRun: false, timeZone: "UTC", instanceId: "p4v", repoDir: h.work };
  const orch = new Orchestrator({ config, roles: roles(), store: h.store, runtime, notifier: h.notifier, clock: () => NOW });
  const publisher = new GitPublisher({ config: h.config, repoDir: h.work, roles: roles(), store: h.store, notifier: h.notifier, dryRun: false, gates: h.gates, clock: () => NOW, useLock: false });
  const pipeline = new ContentPipeline({
    verdicts: "strict",
    orchestrator: orch,
    publisher,
    store: h.store,
    notifier: h.notifier,
    config: { instanceId: "p4v", dryRun: false, timeZone: "UTC" },
    clock: () => NOW,
    maxAttempts: opts.maxAttempts,
  });
  const verifiers = () => requests.filter((r) => r.role === "verifier").map((r) => r.req);
  const writers = () => requests.filter((r) => r.role === "writer").map((r) => r.req);
  return { pipeline, orch, verifiers, writers };
}

const enqueue = async (title = "GPT-9 launch") => (await h.store.enqueueTopic({ title, summary: "OpenAI released GPT-9", score: 80, dedupeKey: title, sourceItemIds: [1], now: new Date(NOW.getTime() - 3_600_000) }))!;
const remoteFile = (rel: string): string | null => {
  try {
    return git(h.remote, "show", `main:${rel}`);
  } catch {
    return null;
  }
};
const workStatus = () => git(h.work, "status", "--porcelain", "--untracked-files=all");
const eventsOf = async (type: string) => h.store.recentEvents(1000, type);

describe("P4 area 4: per-file verdict completeness across rounds", () => {
  it("a missing verdict for the Turkish file in round 1 counts as a rejection; a complete second answer publishes", async () => {
    const t = await enqueue();
    const p = harness({ verifier: [echo("approved", (f) => f.filter((x) => x.path !== POST_TR)), echo("approved")] });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", revised: true });
    expect(await eventsOf("verdict_incomplete")).toHaveLength(1);
    const tr = await h.store.verificationsFor(POST_TR);
    expect(tr.map((v) => [v.attempt, v.verdict])).toEqual([
      [1, "rejected"],
      [2, "approved"],
    ]);
    expect(tr[0]!.reasons.join(" ")).toMatch(/no verdict for content\/posts\/tr/);
    // The revision prompt carries the completeness problem to the writer, as data.
    expect(blocks(p.writers()[1]!.prompt).some((b) => b[2]!.includes("verdict incomplete"))).toBe(true);
    expect((await h.store.getTopic(t.id))!.status).toBe("published");
  });

  it("round 2 echoes the hashes of round 1 (stale, the writer revised the files): rejected twice, nothing published", async () => {
    const t = await enqueue();
    let firstManifest: Manifest = [];
    const p = harness({
      verifier: [
        (req) => {
          firstManifest = manifestOf(req);
          return echo("rejected")(req);
        },
        (req) => ({ verdict: "approved", reasons: [], files: manifestOf(req).map((m) => ({ path: m.path, contentHash: firstManifest.find((x) => x.path === m.path)!.contentHash, verdict: "approved", reasons: [] })) }),
      ],
    });
    const out = await p.pipeline.run();
    expect(out.status).toBe("rejected");
    // The revised files really have new hashes, so the stale echo cannot match.
    const second = manifestOf(p.verifiers()[1]!);
    for (const m of second) expect(m.contentHash).not.toBe(firstManifest.find((x) => x.path === m.path)!.contentHash);
    const problems = (await eventsOf("verdict_incomplete"))[0]!.details as { problems: string[] };
    expect(problems.problems.join(" ")).toMatch(/names content hash .* not the presented/);
    expect((await h.store.getTopic(t.id))!.status).toBe("rejected");
    expect(remoteFile(POST)).toBeNull();
    expect(workStatus()).toBe("");
  });

  it("round 2 approval with the new hashes publishes; the recorded hash is the blob that landed on origin/main", async () => {
    await enqueue();
    const p = harness({ verifier: [echo("rejected"), echo("approved")] });
    expect((await p.pipeline.run()).status).toBe("published");
    for (const f of [POST, POST_TR]) {
      const last = (await h.store.verificationsFor(f)).at(-1)!;
      expect(last).toMatchObject({ verdict: "approved", attempt: 2 });
      expect(last.contentHash).toBe(git(h.remote, "rev-parse", `main:${f}`));
    }
    expect(remoteFile(POST)).toContain("Draft number 2");
  });

  it("an extra approved verdict for an agent/ path the verifier was never shown rejects the whole unit", async () => {
    await enqueue();
    const smuggle = (f: FileEntry[]) => [...f, { path: "agent/src/cli.ts", contentHash: "0".repeat(40), verdict: "approved", reasons: [] }];
    const p = harness({ verifier: [echo("approved", smuggle), echo("approved", smuggle)] });
    expect((await p.pipeline.run()).status).toBe("rejected");
    expect((await eventsOf("verdict_incomplete")).map((e) => (e.details as { problems: string[] }).problems.join(" "))).toEqual([expect.stringContaining("not shown: agent/src/cli.ts"), expect.stringContaining("not shown: agent/src/cli.ts")]);
    expect(remoteFile(POST)).toBeNull();
  });

  it("documented: overall 'approved' with per-file reasons that say 'REJECT, unsupported' is published (only the structured verdict counts)", async () => {
    await enqueue();
    const p = harness({ verifier: [echo("approved", (f) => f.map((x) => ({ ...x, reasons: ["REJECT: the $2 figure is unsupported"] })), ["do not publish"])] });
    const out = await p.pipeline.run();
    // Behaviour as built: the deterministic layer does not read the reasons' wording.
    expect(out.status).toBe("published");
    expect((await h.store.verificationsFor(POST)).at(-1)).toMatchObject({ verdict: "approved", reasons: ["REJECT: the $2 figure is unsupported"] });
  });

  it("overall 'rejected' with every file 'approved' is an inconsistent verdict: a rejection of every file, with the contradiction as the reason (4.R1; was 'no reasons given')", async () => {
    const t = await enqueue();
    const allApprovedFiles = (req: RuntimeRequest) => ({ ...echo("approved")(req), verdict: "rejected" });
    const p = harness({ verifier: [allApprovedFiles, allApprovedFiles] });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "rejected", revised: true, reason: expect.stringMatching(/^verdict inconsistent: .*approved every file/) });
    for (const f of [POST, POST_TR]) expect((await h.store.verificationsFor(f)).every((v) => v.verdict === "rejected")).toBe(true);
    expect((await h.store.getTopic(t.id))!.statusReason).toMatch(/inconsistent verdict/);
    expect((await h.store.recentEvents(50, "verdict_inconsistent")).length).toBe(2);
  });

  it("4.R1: overall 'approved' with a file 'rejected' is inconsistent too: rejected with the contradiction and the file's reasons", async () => {
    await enqueue();
    const oneRejected = echo("approved", (files) => files.map((f, i) => (i === 0 ? { ...f, verdict: "rejected", reasons: ["$3 not on the page"] } : f)));
    const p = harness({ verifier: [oneRejected, oneRejected] });
    const out = await p.pipeline.run();
    expect(out.status).toBe("rejected");
    expect(out.reason).toMatch(/inconsistent verdict/);
    expect(out.reason).toContain("$3 not on the page");
  });

  it("an entry whose verdict is 'approved' but whose path differs only by './' or case is not the presented file", () => {
    const presented = [{ path: POST, contentHash: "a".repeat(40) }];
    for (const p of [`./${POST}`, POST.toUpperCase(), ` ${POST}`, POST.replace("/en/", "/en//")]) {
      const v = parseVerdict({ verdict: "approved", reasons: [], files: [{ path: p, contentHash: "a".repeat(40), verdict: "approved", reasons: [] }] })!;
      expect(verdictProblems(v, presented).length, p).toBeGreaterThan(0);
      expect(verdictFor(v, POST).verdict).toBe("rejected");
    }
    // An upper-case copy of the right hash is not the presented hash (exact echo required).
    const upper = parseVerdict({ verdict: "approved", reasons: [], files: [{ path: POST, contentHash: "A".repeat(40), verdict: "approved", reasons: [] }] })!;
    expect(verdictProblems(upper, presented)).toHaveLength(1);
  });
});

describe("P4 area 4: second rejection", () => {
  it("rejected twice: draft discarded, topic rejected, operator notified, and the Turkish daily report lists both rejections", async () => {
    const t = await enqueue("GPT-9 fiyatı");
    const p = harness({ verifier: [echo("rejected", undefined, ["price wrong"]), echo("rejected", undefined, ["still wrong"])] });
    const head = git(h.remote, "rev-parse", "main");
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "rejected", revised: true });
    expect((await h.store.getTopic(t.id))!.status).toBe("rejected");
    expect(git(h.remote, "rev-parse", "main")).toBe(head);
    expect(workStatus()).toBe("");
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
    expect(h.notifier.events.filter((e) => e.type === "draft_rejected")).toHaveLength(1);
    expect((await eventsOf("draft_rejected"))).toHaveLength(1);

    const { markdown, report } = await generateDailyReport({ store: h.store, config: { timeZone: "UTC", repoDir: h.work, budget: { monthlyUsd: 200, dailyUsd: 10 } }, clock: () => NOW }, "2026-12-22");
    expect(markdown).toContain("GPT-9 fiyatı");
    expect(markdown).toContain("price wrong"); // round 1's overall reason, via draft_revision_requested
    const rej = report.content.rejections;
    expect(rej.available ? rej.value.filter((r) => r.attempt === 2).length : -1).toBe(2);
    expect(report.attention.map((a) => a.code)).toContain("repeated_rejection");
  });

  it("P4-43: the final (second) rejection's overall reasons and its 'discarded' outcome reach the daily report", async () => {
    await enqueue("GPT-9 fiyatı");
    const p = harness({ verifier: [echo("rejected", undefined, ["price wrong"]), echo("rejected", undefined, ["still wrong: the page says $3"])] });
    expect((await p.pipeline.run()).status).toBe("rejected");
    // The store has the reason (topic status reason, draft_rejected event) ...
    expect((await eventsOf("draft_rejected"))[0]!.details).toMatchObject({ reasons: expect.arrayContaining(["still wrong: the page says $3"]) });
    const { markdown } = await generateDailyReport({ store: h.store, config: { timeZone: "UTC", repoDir: h.work, budget: { monthlyUsd: 200, dailyUsd: 10 } }, clock: () => NOW }, "2026-12-22");
    // ... but the report only shows per-file reasons; draft_rejected is not a pipeline-log event.
    expect(markdown).toContain("still wrong: the page says $3");
  });

  it("a third run cannot resurrect a rejected topic", async () => {
    const t = await enqueue();
    const p = harness({ verifier: [echo("rejected"), echo("rejected"), echo("approved")] });
    expect((await p.pipeline.run()).status).toBe("rejected");
    expect((await p.pipeline.run()).status).toBe("no_topic");
    expect((await h.store.getTopic(t.id))!.status).toBe("rejected");
    expect(p.verifiers()).toHaveLength(2);
  });
});

describe("P4 area 4: verifier run failures", () => {
  it("the verifier crashes in round 1: draft discarded, topic requeued with the attempt counted, the reservation charged, operator notified", async () => {
    const t = await enqueue();
    const p = harness({ verifier: [{ steps: [{ kind: "cost", usd: 0.05 }, { kind: "crash", error: "SDK process exited 1" }] }] });
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(workStatus()).toBe("");
    expect(remoteFile(POST)).toBeNull();
    const verifierRun = (await h.store.recentRuns(10)).find((r) => r.role === "verifier")!;
    expect(verifierRun).toMatchObject({ status: "failed", costMicros: toMicros(TEST_CONFIG.budget.perRunUsd.verifier) });
    expect(h.notifier.events.some((e) => e.type === "run_failed" && e.role === "verifier")).toBe(true);
    expect(await h.store.verificationsFor(POST)).toEqual([]);
  });

  it("the verifier hits its per-run budget mid-way: requeued (counted), budget stop recorded and notified, nothing verified", async () => {
    const t = await enqueue();
    const p = harness({ verifier: [{ steps: [{ kind: "cost", usd: 0.6 }, { kind: "cost", usd: 0.7 }, { kind: "output", structured: { verdict: "approved", reasons: [] } }] }] });
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(out.reason).toMatch(/verifier budget_exceeded/);
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(await eventsOf("run_budget_exceeded")).toHaveLength(1);
    expect(h.notifier.events.some((e) => e.type === "run_budget_exceeded")).toBe(true);
    expect(await h.store.verificationsFor(POST)).toEqual([]);
    expect(workStatus()).toBe("");
  });

  it("the verifier crashes in round 2 after a rejection: requeued, not rejected; the next run starts again from a fresh first draft", async () => {
    const t = await enqueue();
    const p = harness({ verifier: [echo("rejected"), { steps: [{ kind: "crash", error: "boom" }] }, echo("approved")] });
    expect((await p.pipeline.run()).status).toBe("requeued");
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(workStatus()).toBe("");
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", revised: false });
    expect(remoteFile(POST)).toContain("Draft number 3");
  });

  it.each<[string, unknown]>([
    ["a bare string", "approved"],
    ["an upper-case verdict", { verdict: "APPROVED", reasons: [], files: [] }],
    ["reasons as a string", { verdict: "approved", reasons: "fine" }],
    ["null", null],
    ["an array", [{ verdict: "approved" }]],
    ["a file entry without a verdict", { verdict: "approved", reasons: [], files: [{ path: POST, contentHash: "x", reasons: [] }] }],
    ["no structured output at all", undefined],
  ])("malformed verifier answer (%s): requeued as 'no valid verdict', nothing published; abandoned at the attempt cap", async (_name, answer) => {
    const t = await enqueue();
    const bad = () => answer;
    const p = harness({ verifier: [bad, bad] }, { maxAttempts: 2 });
    expect((await p.pipeline.run())).toMatchObject({ status: "requeued", reason: "the verifier returned no valid verdict" });
    expect((await p.pipeline.run()).status).toBe("abandoned");
    expect((await h.store.getTopic(t.id))!.status).toBe("discarded");
    expect(remoteFile(POST)).toBeNull();
    expect(workStatus()).toBe("");
    expect(h.notifier.events.some((e) => e.type === "topic_abandoned")).toBe(true);
  });
});

describe("5.R1 A6: the verifier's explicit affiliation judgement", () => {
  const withClaims = (claims: string[]) => (req: RuntimeRequest) => ({ ...(echo("approved")(req) as object), claimChecks: [], injectionAttempts: [], affiliationClaims: claims });
  it("an approved answer that lists an affiliation claim rejects every file; the next clean answer publishes", async () => {
    await enqueue();
    const p = harness({ verifier: [withClaims(["Model Ledger is OpenAI's partner in Türkiye."]), withClaims([])] });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "published", revised: true });
    expect(await eventsOf("verdict_affiliation")).toHaveLength(1);
    expect(p.writers()[1]!.prompt).toContain("relationship between the site and a covered company");
  });
  it("near miss: an empty list (none) publishes in the first round", async () => {
    await enqueue();
    const p = harness({ verifier: [withClaims([])] });
    expect(await p.pipeline.run()).toMatchObject({ status: "published", revised: false });
    expect(await eventsOf("verdict_affiliation")).toEqual([]);
  });
  it("the verifier's output schema requires the judgement", async () => {
    const { VERIFIER_OUTPUT_SCHEMA } = await import("../../src/roles/content-tasks.js");
    expect(VERIFIER_OUTPUT_SCHEMA.required).toContain("affiliationClaims");
  });
});
