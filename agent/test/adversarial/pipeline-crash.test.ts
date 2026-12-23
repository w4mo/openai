/**
 * D. The process dies at every step boundary of the content pipeline, then restarts
 * against the same database and remote (fresh objects, clock 3 h later so locks and
 * claims have expired). Invariants after recovery and the next runs: published at
 * most once, the topic ends published (never lost, stuck or abandoned while live), no
 * orphaned lock, no run left "running", the clone clean.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, NOW, setup, type PubHarness } from "../publish-harness.js";
import { contentCommits, enqueueTopic, freezingGit, freezingStore, makePipe, POST, remoteFile, workStatus, type Freezer } from "./pipe-kit.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const LATER = new Date(NOW.getTime() + 3 * 3_600_000);

type Boundary = {
  name: string;
  /** Builds the dying pipeline and returns its freeze handle. */
  arm(counters: Record<string, number>): { run: () => Promise<unknown> } & Freezer;
};

const BOUNDARIES: Boundary[] = [
  {
    name: "after prepare and topic claim, before the writer starts",
    arm(counters) {
      const f = freezingStore(h.store, (m, a) => m === "reserveRun" && (a[0] as { role: string }).role === "writer");
      const p = makePipe(h, {}, { store: f.store, counters });
      return { hit: f.hit, run: () => p.pipeline.run() };
    },
  },
  {
    name: "after the writer, before the verifier",
    arm(counters) {
      const f = freezingStore(h.store, (m, a) => m === "reserveRun" && (a[0] as { role: string }).role === "verifier");
      const p = makePipe(h, {}, { store: f.store, counters });
      return { hit: f.hit, run: () => p.pipeline.run() };
    },
  },
  {
    name: "after the verifier, before publishing",
    arm(counters) {
      const f = freezingStore(h.store, (m) => m === "recordVerification");
      const p = makePipe(h, {}, { store: f.store, counters });
      return { hit: f.hit, run: () => p.pipeline.run() };
    },
  },
  {
    name: "after the commit, before the push",
    arm(counters) {
      const f = freezingGit(h.work, h, (a) => a[0] === "push");
      const p = makePipe(h, {}, { git: f.git, counters });
      return { hit: f.hit, run: () => p.pipeline.run() };
    },
  },
  {
    name: "FINDING: after the push, before recording the publication (published twice, never reconciled)",
    arm(counters) {
      const f = freezingGit(h.work, h, (a) => a[0] === "push", true);
      const p = makePipe(h, {}, { git: f.git, counters });
      return { hit: f.hit, run: () => p.pipeline.run() };
    },
  },
];

describe("crash at every step boundary, then restart", () => {
  for (const b of BOUNDARIES) {
    it(b.name, async () => {
      const topic = await enqueueTopic(h);
      const counters: Record<string, number> = {};
      const dying = b.arm(counters);
      void dying.run();
      await dying.hit; // the process is dead from here on

      // Restart: new objects, same store/remote/clone, 3 hours later.
      const p = makePipe(h, {}, { clock: () => LATER, counters });
      await p.pipeline.recover();
      for (let i = 0; i < 4; i++) {
        const t = await h.store.getTopic(topic.id);
        if (t && t.status !== "queued") break;
        await p.pipeline.run();
      }

      const t = await h.store.getTopic(topic.id);
      const commits = contentCommits(h);
      const state = { topic: t?.status, reason: t?.statusReason, commits };
      expect(commits.length, `published at most once: ${JSON.stringify(state)}`).toBeLessThanOrEqual(1);
      expect(t?.status, `topic must end published: ${JSON.stringify(state)}`).toBe("published");
      expect(remoteFile(h, POST)).toMatch(/Draft number \d+/);
      expect((await h.store.recentRuns(100)).filter((r) => r.status === "running")).toEqual([]);
      expect(await h.store.tryAcquireLock(p.orch.workspaceLockName, "probe", 1000, LATER), "no orphaned workspace lock").toBe(true);
      expect(workStatus(h)).toBe("");
      expect(git(h.work, "rev-parse", "HEAD")).toBe(git(h.remote, "rev-parse", "main"));
    });
  }

  it("a restart while the dead pipeline's lock is still live refuses (transient) instead of running twice", async () => {
    await enqueueTopic(h);
    const counters: Record<string, number> = {};
    const f = freezingStore(h.store, (m, a) => m === "reserveRun" && (a[0] as { role: string }).role === "verifier");
    void makePipe(h, {}, { store: f.store, counters }).pipeline.run();
    await f.hit;
    const soon = makePipe(h, {}, { clock: () => new Date(NOW.getTime() + 60_000), counters });
    expect(await soon.pipeline.run()).toMatchObject({ status: "refused", reason: "workspace_busy", transient: true });
  });
});
