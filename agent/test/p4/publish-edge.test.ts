/**
 * P4 area 8c: the publish gate with the dry run OFF, through the whole content pipeline:
 * content-check gate failure, build failure, a push the remote refuses (not a race), the
 * attempt cap after repeated publish failures, two pipelines at once on one workspace, the
 * same topic queued twice, and a dry-run crash after the verifier (recovery, no commit).
 * (Crash between commit and push, and the live-lock restart, are in adversarial/pipeline-crash.)
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NOW, setup, type PubHarness } from "../publish-harness.js";
import { freezingStore } from "../adversarial/pipe-kit.js";
import { ALL_DRY, enqueue, expectNoCommitOrPush, harness, POST, POST_TR, remoteFile, remoteHead } from "./f4-kit.js";
import { git } from "../publish-harness.js";

let h: PubHarness;
let head: string;
beforeEach(() => {
  h = setup();
  head = remoteHead(h);
});
afterEach(() => h.cleanup());

const clean = () => {
  expect(git(h.work, "status", "--porcelain", "--untracked-files=all")).toBe("");
  expect(git(h.work, "rev-parse", "HEAD")).toBe(remoteHead(h));
};

describe("publish failures after an approved draft (dry run off)", () => {
  it("content:check gate fails at publish time: no commit on origin, clone restored, topic requeued with the attempt counted", async () => {
    const t = await enqueue(h);
    h.gates.failGate = "content:check";
    const p = harness(h);
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(out.publish).toMatchObject({ status: "gate_failed" });
    expect(remoteHead(h)).toBe(head);
    clean();
    expect(await h.store.getTopic(t.id)).toMatchObject({ status: "queued", attempts: 1 });
    // The intent was resolved: a restart does not mistake it for a lost push.
    expect(await h.store.pendingPublishIntents()).toEqual([]);
  });

  it("build gate fails (AGENT_PUBLISH_BUILD_GATE): same, the build ran after content:check", async () => {
    await enqueue(h);
    h.gates.failGate = "build";
    const p = harness(h, {}, { publishConfig: { buildInContentGate: true } });
    const out = await p.pipeline.run();
    expect(out.status).toBe("requeued");
    expect(h.gates.runs.at(-1)).toEqual(["content:check", "build"]);
    expect(remoteHead(h)).toBe(head);
    clean();
  });

  const refuseAllPushes = () => fs.writeFileSync(path.join(h.remote, "hooks", "pre-receive"), "#!/bin/sh\necho 'protected branch' >&2\nexit 1\n", { mode: 0o755 });

  it("the remote refuses the push (pre-receive hook, not a race): nothing lands, the clone is reset, the attempt is counted", async () => {
    refuseAllPushes();
    const t = await enqueue(h);
    const out = await harness(h).pipeline.run();
    expect(out.status).toBe("requeued");
    expect(out.publish).toMatchObject({ status: "failed" });
    expect(remoteHead(h)).toBe(head);
    clean();
    expect((await h.store.getTopic(t.id))?.attempts).toBe(1);
  });

  it("P4-65 (low): a push the remote refuses for good is treated as a race: re-synced, re-gated and pushed again, then reported as 'non_fast_forward_exhausted ... still behind'", async () => {
    // publisher.ts NON_FF_RE contains "failed to push some refs", which git prints for EVERY
    // rejected push (hook decline, protected branch), so pushOnce() marks it nonFastForward.
    refuseAllPushes();
    await enqueue(h);
    const out = await harness(h).pipeline.run();
    expect(out.publish).toMatchObject({ reason: "push_failed" });
    expect(h.commands.filter((c) => c[0] === "push")).toHaveLength(1);
  });

  it("4.R2: the refusal's own message (the hook text) reaches the failure detail (real races stay covered in publish.test.ts)", async () => {
    refuseAllPushes();
    await enqueue(h);
    const out = await harness(h).pipeline.run();
    expect(JSON.stringify(out.publish)).toContain("the remote refused the push: ");
    expect(JSON.stringify(out.publish)).toContain("protected branch");
  });

  it("three publish failures in a row: the topic is abandoned and the operator notified once; nothing ever landed", async () => {
    const t = await enqueue(h);
    h.gates.failGate = "content:check";
    const outs: string[] = [];
    for (let i = 0; i < 4; i++) outs.push((await harness(h).pipeline.run()).status);
    expect(outs).toEqual(["requeued", "requeued", "abandoned", "no_topic"]);
    expect((await h.store.getTopic(t.id))?.status).toBe("discarded");
    expect(h.notifier.events.filter((n) => n.type === "topic_abandoned")).toHaveLength(1);
    expect(remoteHead(h)).toBe(head);
  });

  it("the verifier's approval is for exact bytes: the publish of a later topic never stages the earlier topic's leftovers", async () => {
    // Topic 1 fails at publish (gate); topic 2 is then published: only topic 2's files land.
    await enqueue(h, "First");
    h.gates.failGate = "content:check";
    expect((await harness(h).pipeline.run()).status).toBe("requeued");
    h.gates.failGate = null;
    const out = await harness(h).pipeline.run();
    expect(out.status).toBe("published");
    expect(git(h.remote, "show", "--name-only", "--format=", "main").split("\n").sort()).toEqual([POST, POST_TR].sort());
  });
});

describe("concurrency and duplicates", () => {
  it("two pipelines started together on one workspace: exactly one runs, the other is refused as transient; one commit", async () => {
    await enqueue(h, "A");
    await enqueue(h, "B");
    const [a, b] = await Promise.all([harness(h).pipeline.run(), harness(h).pipeline.run()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["published", "refused"]);
    const refused = a.status === "refused" ? a : b;
    expect(refused).toMatchObject({ reason: "workspace_busy", transient: true });
    expect(git(h.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("content: publish"))).toHaveLength(1);
  });

  it("the same topic queued twice (same dedupe key) is stored once; after publication a second run has nothing to do", async () => {
    const t = await enqueue(h);
    expect(await h.store.enqueueTopic({ title: "GPT-9 launch", summary: "again", score: 99, dedupeKey: "GPT-9 launch", sourceItemIds: [], now: NOW })).toBeNull();
    expect((await harness(h).pipeline.run()).status).toBe("published");
    const again = await harness(h).pipeline.run();
    expect(again.status).toBe("no_topic");
    expect((await h.store.getTopic(t.id))?.status).toBe("published");
    expect(git(h.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("content: publish"))).toHaveLength(1);
  });

  it("dry run: the process dies after the verifier; recovery requeues the topic and the next dry run still commits nothing", async () => {
    const t = await enqueue(h);
    const f = freezingStore(h.store, (m) => m === "recordVerification");
    void harness(h, {}, { ...ALL_DRY, store: f.store }).pipeline.run();
    await f.hit;
    const later = () => new Date(NOW.getTime() + 3 * 3_600_000);
    const p = harness(h, {}, { ...ALL_DRY, clock: later });
    await p.pipeline.recover();
    expect((await h.store.getTopic(t.id))?.status).toBe("queued");
    expect((await p.pipeline.run()).status).toBe("dry_run");
    expect(remoteHead(h)).toBe(head);
    expect(remoteFile(h, POST)).toBeNull();
    expectNoCommitOrPush(h);
  });
});
