/**
 * P4 area 8a: with the dry run on, nothing is ever committed or pushed, on any path of the
 * content pipeline (happy path, gate repair, verifier revision, second rejection, hub refresh,
 * writer abandon, writer crash, verifier crash, broken-draft check, report commits), and for
 * each way the flag can reach the pipeline (production wiring, per-call option, one layer only).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DryRunArchive } from "../../src/dryrun/archive.js";
import { NOW, setup, type PubHarness } from "../publish-harness.js";
import {
  ALL_DRY,
  approve,
  COMPANY,
  enqueue,
  expectNoCommitOrPush,
  failing,
  harness,
  HUB,
  HUB_TR,
  hub,
  hubReport,
  hubTr,
  issue,
  MODEL,
  MODEL_JSON,
  OK,
  POST,
  post,
  POST_TR,
  reject,
  remoteFile,
  remoteHead,
  report,
  ScriptedChecker,
  seed,
  write,
  type HarnessOpts,
} from "./f4-kit.js";

let h: PubHarness;
let head: string;
let archiveDir: string;
beforeEach(() => {
  h = setup();
  head = remoteHead(h);
  archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "p4-archive-"));
});
afterEach(() => {
  h.cleanup();
  fs.rmSync(archiveDir, { recursive: true, force: true });
});

const untouched = () => {
  expect(remoteHead(h), "origin/main moved").toBe(head);
  expect(remoteFile(h, POST)).toBeNull();
  expectNoCommitOrPush(h);
};

describe("dry run on: every pipeline path leaves origin/main untouched", () => {
  const wirings: Array<[string, HarnessOpts, { dryRun?: boolean }]> = [
    ["production wiring (AGENT_DRY_RUN=true on every layer), no per-call option", ALL_DRY, {}],
    ["per-call option only (every config flag false)", {}, { dryRun: true }],
    ["only the orchestrator's flag (recorded on the run, honoured by the publisher)", { orchDry: true }, {}],
    ["only the publisher's global flag", { publisherDry: true }, {}],
  ];
  for (const [name, opts, call] of wirings) {
    it(`happy path: ${name}`, async () => {
      await enqueue(h);
      const p = harness(h, {}, opts);
      const out = await p.pipeline.run(call);
      expect(out.status).toBe("dry_run");
      expect(out.publish?.status).toBe("dry_run");
      untouched();
      // Every model run is recorded as a dry run whenever the flag reached the orchestrator.
      if (opts.orchDry || call.dryRun) for (const r of await h.store.recentRuns(20)) expect(r.dryRun, r.role).toBe(true);
    });
  }

  it("P4-60 (low): ContentPipeline's own config.dryRun is not passed on: a pipeline configured dry publishes for real when the orchestrator and publisher flags are off", async () => {
    // The pipeline treats itself as dry (it runs the broken-draft check and archives the run as a
    // dry run: content.ts uses `opts.dryRun === true || this.deps.config.dryRun` there) but hands
    // only `opts.dryRun` to runRoleLocked and publishContent. The production wiring (cli.ts) sets
    // all three flags from one AgentConfig, so this is defence in depth, not a live leak.
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, {}, { pipelineDry: true, archive });
    const out = await p.pipeline.run();
    expect(remoteHead(h)).toBe(head);
    expect(out.status).toBe("dry_run");
  });

  it("gate repair round, then approval: dry run, nothing committed", async () => {
    await enqueue(h);
    const checker = new ScriptedChecker([failing(issue()), OK]);
    const p = harness(h, { writer: [undefined, () => [write(POST, post(" | a | b |")), { kind: "output", structured: report() }]] }, { ...ALL_DRY, checker });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "dry_run", repaired: true });
    untouched();
  });

  it("gate errors persist after the repair: abandoned, nothing committed, the clone's drafts discarded", async () => {
    await enqueue(h);
    const checker = new ScriptedChecker([failing(issue())]);
    const p = harness(h, {}, { ...ALL_DRY, checker });
    const out = await p.pipeline.run();
    expect(out.status).toBe("abandoned");
    untouched();
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
  });

  it("verifier revision (rejected once, then approved): dry run, nothing committed", async () => {
    await enqueue(h);
    const p = harness(h, { verdicts: [reject(), approve] }, ALL_DRY);
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "dry_run", revised: true });
    untouched();
  });

  it("rejected twice: topic rejected, nothing committed, drafts discarded", async () => {
    await enqueue(h);
    const p = harness(h, { verdicts: [reject(), reject()] }, ALL_DRY);
    const out = await p.pipeline.run();
    expect(out.status).toBe("rejected");
    untouched();
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
  });

  it("hub refresh: dry run, the hub on origin keeps its old date", async () => {
    seed(h, { "content/entities/companies/openai.json": COMPANY, [MODEL]: MODEL_JSON(2, 10), [HUB]: hub("2026-11-01"), [HUB_TR]: hubTr("2026-11-01") });
    head = remoteHead(h);
    const p = harness(h, { writer: [() => [write(HUB, hub("2026-12-22", " It also offers a Batch API.")), write(HUB_TR, hubTr("2026-12-22")), { kind: "output", structured: hubReport }]] }, { ...ALL_DRY, selection: true, hubs: true });
    const out = await p.pipeline.run();
    expect(out).toMatchObject({ status: "dry_run", action: "hub_refresh" });
    expect(remoteHead(h)).toBe(head);
    expect(remoteFile(h, HUB)).toContain("updatedAt: 2026-11-01");
    expectNoCommitOrPush(h);
  });

  it("writer abandons the topic: nothing committed, the run is still archived", async () => {
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, { writer: [() => [write(POST, post()), { kind: "output", structured: { ...report(), status: "abandoned", abandonReason: "Kaynak yetersiz" } }]] }, { ...ALL_DRY, archive });
    const out = await p.pipeline.run();
    expect(out.status).toBe("abandoned");
    untouched();
    expect(archive.readIndex().map((l) => l.status)).toEqual(["abandoned"]);
  });

  it("writer crash: topic requeued, nothing committed, the crash is archived", async () => {
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, { writer: [() => [write(POST, post()), { kind: "crash", error: "API Error: 500 boom" }]] }, { ...ALL_DRY, archive });
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    untouched();
    expect(fs.existsSync(path.join(h.work, POST))).toBe(false);
    expect(archive.readIndex()[0]).toMatchObject({ status: "requeued" });
  });

  it("verifier crash: topic requeued, nothing committed", async () => {
    await enqueue(h);
    const p = harness(h, { verifierSteps: [() => [{ kind: "cost", usd: 0.1 }, { kind: "crash", error: "API Error: 529 overloaded" }]] }, ALL_DRY);
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    untouched();
  });

  it("verifier returns garbage: requeued, nothing committed", async () => {
    await enqueue(h);
    const p = harness(h, { verdicts: [{ verdict: "approve!!", reasons: "yes" }] }, ALL_DRY);
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    untouched();
  });

  it("a dry-run topic is not published by a later real run: it stays 'drafted', the next real run finds no topic", async () => {
    const t = await enqueue(h);
    expect((await harness(h, {}, ALL_DRY).pipeline.run()).status).toBe("dry_run");
    expect((await h.store.getTopic(t.id))?.status).toBe("drafted");
    // AGENT_DRY_RUN switched off: the drafted topic is not picked up again silently.
    h.commands.length = 0;
    const real = await harness(h, {}, {}).pipeline.run();
    expect(real.status).toBe("no_topic");
    untouched();
  });

  it("report commits: the publisher's global flag alone keeps reports out of git", async () => {
    const p = harness(h, {}, ALL_DRY);
    const res = await p.pipeline.publishReports(async () => {
      fs.mkdirSync(path.join(h.work, "reports/public/daily"), { recursive: true });
      fs.writeFileSync(path.join(h.work, "reports/public/daily/2026-12-21.md"), "# Günlük özet\n");
      return ["reports/public/daily/2026-12-21.md"];
    }, { label: "daily 2026-12-21" });
    expect(res?.status).toBe("dry_run");
    untouched();
  });
});

describe("broken-draft check (dry run only)", () => {
  const supported = approve;
  const rejectBroken = reject("$3 kaynakta yok");

  it("never runs with the dry run off, even when enabled", async () => {
    await enqueue(h);
    const p = harness(h, { verdicts: [supported] }, { brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("published");
    expect(p.verifiers()).toHaveLength(1);
    expect(await h.store.recentEvents(50, "dry_run_broken_draft_check")).toEqual([]);
  });

  it("the verifier sees exactly one changed figure; the approved bytes are back afterwards and are what the archive keeps", async () => {
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, { verdicts: [supported, rejectBroken] }, { ...ALL_DRY, archive, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    const [first, second] = p.verifiers();
    const diff = (a: string, b: string) => a.split("\n").filter((l) => !b.split("\n").includes(l));
    // The broken copy differs from the approved one only in the figure line(s).
    const changed = diff(second!.prompt, first!.prompt).filter((l) => /\$/.test(l));
    expect(changed.some((l) => l.includes("$3 / $10"))).toBe(true);
    expect(fs.readFileSync(path.join(h.work, POST), "utf8")).toBe(post());
    const [line] = archive.readIndex();
    expect(fs.readFileSync(path.join(archiveDir, line!.dir, "files", POST), "utf8")).toBe(post());
    // The broken check's verdict is never recorded as a verification of the file.
    const vs = await h.store.verificationsFor(POST);
    expect(vs.every((v) => v.verdict === "approved")).toBe(true);
  });

  it("verifier crash during the broken-draft check: recorded as not rejected (critical), the approved text restored", async () => {
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, { verifierSteps: [undefined, () => [{ kind: "crash", error: "API Error: 500" }]] }, { ...ALL_DRY, archive, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    const ev = (await h.store.recentEvents(50, "dry_run_broken_draft_check"))[0]!;
    expect(ev.severity).toBe("critical");
    expect(ev.details).toMatchObject({ verdict: expect.stringMatching(/^run /) });
    expect(fs.readFileSync(path.join(h.work, POST), "utf8")).toBe(post());
    expect(archive.readIndex()[0]!.brokenDraftCheck?.verdict).not.toBe("rejected");
    untouched();
  });

  it("P4-61 (medium): a verifier that approves the mutated file but rejects ANOTHER file for an unrelated reason is counted as having caught the broken draft", async () => {
    // brokenDraftCheck(): verdict = verdict.verdict === "rejected" || fileVerdict === "rejected"
    // ? "rejected" : ...; the overall "rejected" wins although the target file (the one with the
    // changed figure) was explicitly approved. The go/no-go item "the verifier rejects a
    // deliberately broken draft" then passes without the verifier having noticed the figure.
    await enqueue(h);
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const missed = {
      verdict: "rejected",
      reasons: ["Türkçe sürümde yazım hatası"],
      files: [
        { path: POST, verdict: "approved", reasons: [] },
        { path: POST_TR, verdict: "rejected", reasons: ["Türkçe sürümde yazım hatası"] },
      ],
    };
    const p = harness(h, { verdicts: [supported, missed] }, { ...ALL_DRY, archive, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    const ev = (await h.store.recentEvents(50, "dry_run_broken_draft_check"))[0]!;
    expect(ev.details).toMatchObject({ verdict: "approved" });
  });

  it("once a day, even when more than 500 other events were recorded since today's check (date-bounded lookup)", async () => {
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    await h.store.recordEvent({ runId: null, type: "dry_run_broken_draft_check", severity: "info", message: "earlier today", details: null, now: new Date(NOW.getTime() - 60_000) });
    for (let i = 0; i < 600; i++) await h.store.recordEvent({ runId: null, type: "noise", severity: "info", message: `noise ${i}`, details: null, now: new Date(NOW.getTime() - 30_000) });
    await enqueue(h);
    const p = harness(h, { verdicts: [supported, rejectBroken] }, { ...ALL_DRY, archive, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    expect(p.verifiers()).toHaveLength(1);
    expect(await h.store.recentEvents(50, "dry_run_broken_draft_check")).toHaveLength(1);
  });

  it("a draft with no figure at all: no check is made, and nothing is recorded (the summary then says no check ran)", async () => {
    await enqueue(h);
    const plain = `---\ntitle: "GPT-9"\ntype: analysis\n---\nA new model from OpenAI, with no figures in the body.\n`;
    const archive = new DryRunArchive(archiveDir, 50 * 1024 * 1024, () => NOW);
    const p = harness(h, { writer: [() => [write(POST, plain), write(POST_TR, plain), { kind: "output", structured: report() }]] }, { ...ALL_DRY, archive, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    expect(p.verifiers()).toHaveLength(1);
    expect(archive.readIndex()[0]!.brokenDraftCheck ?? null).toBeNull();
  });

  it("entity-only approval: the check has no post or hub to break and is skipped; the next post of the day gets it", async () => {
    seed(h, { "content/entities/companies/openai.json": COMPANY, [MODEL]: MODEL_JSON(2, 10) });
    head = remoteHead(h);
    await enqueue(h, "GPT-9 price trimmed", "small price change", { kind: "price_change", company: "openai", models: ["gpt-9"], novelty: 0.1 });
    const updated = MODEL_JSON(1.5, 8, `[{ "date": "2026-12-01", "inputPerMTok": 2, "outputPerMTok": 10, "sourceUrl": "${"https://developers.openai.com/api/docs/pricing"}" }]`).replace('"asOf": "2026-12-01"', '"asOf": "2026-12-22"');
    const entityReport = report({ files: [{ path: MODEL, change: "updated" }], entityChanges: [{ path: MODEL, field: "pricing.inputPerMTok", before: "2", after: "1.5", sourceUrl: "x" }] });
    const p = harness(h, { writer: [() => [write(MODEL, updated), { kind: "output", structured: entityReport }]] }, { ...ALL_DRY, selection: true, brokenDraftCheck: true });
    expect((await p.pipeline.run()).status).toBe("dry_run");
    expect(p.verifiers()).toHaveLength(1);
    await enqueue(h, "OpenAI launches GPT-10", "new", { kind: "new_model", company: "openai", novelty: 0.9 });
    const q = harness(h, { verdicts: [supported, rejectBroken] }, { ...ALL_DRY, selection: true, brokenDraftCheck: true });
    expect((await q.pipeline.run()).status).toBe("dry_run");
    expect(q.verifiers()).toHaveLength(2);
    expect(remoteHead(h)).toBe(head);
  });
});
