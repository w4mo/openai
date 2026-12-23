import { afterEach, describe, expect, it } from "vitest";
import { ROLE_SCHEDULES, roleJobs } from "../src/jobs.js";
import { MemoryNotifier } from "../src/notify.js";
import type { Orchestrator, RunResult } from "../src/orchestrator.js";
import { ROLE_IDS } from "../src/roles/ids.js";
import { Scheduler, TransientError, type Job } from "../src/scheduler.js";
import { MemoryStore } from "../src/store/memory.js";

const schedulers: Scheduler[] = [];
afterEach(async () => {
  await Promise.all(schedulers.splice(0).map((s) => s.stop()));
});

function make(opts: { store?: MemoryStore; owner?: string; clock?: () => Date } = {}) {
  const store = opts.store ?? new MemoryStore();
  const notifier = new MemoryNotifier();
  const s = new Scheduler({ store, notifier, owner: opts.owner ?? "p1", timeZone: "UTC", clock: opts.clock, log: () => undefined });
  schedulers.push(s);
  return { s, store, notifier };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe("Scheduler", () => {
  it("never runs a job twice at once in one process", async () => {
    const { s } = make();
    const gate = deferred();
    let runs = 0;
    s.register({ name: "j", schedule: { manual: true }, run: async () => (runs++, gate.promise) });
    const a = s.trigger("j");
    const b = s.trigger("j");
    gate.resolve();
    expect(await a).toBe(true);
    expect(await b).toBe(false);
    expect(runs).toBe(1);
  });

  it("never runs a job twice at once across processes (store lock)", async () => {
    const store = new MemoryStore();
    const p1 = make({ store, owner: "p1" });
    const p2 = make({ store, owner: "p2" });
    const gate = deferred();
    let runs = 0;
    const job = (): Job => ({ name: "j", schedule: { manual: true }, run: async () => (runs++, gate.promise) });
    p1.s.register(job());
    p2.s.register(job());
    const a = p1.s.trigger("j");
    await new Promise((r) => setTimeout(r, 20));
    expect(await p2.s.trigger("j")).toBe(false);
    gate.resolve();
    await a;
    expect(runs).toBe(1);
    // Released after the run: the other process can run it now.
    expect(await p2.s.trigger("j")).toBe(true);
  });

  it("a lock left by a dead process blocks until it expires", async () => {
    let now = new Date("2026-12-22T10:00:00Z");
    // Lock expiry is judged with the store's (database) clock; the test drives that clock.
    const store = new MemoryStore({ clock: () => now });
    await store.tryAcquireLock("job:j", "dead", 60_000, now);
    const { s } = make({ store, clock: () => now });
    let runs = 0;
    s.register({ name: "j", schedule: { manual: true }, lockTtlMs: 60_000, run: async () => void runs++ });
    expect(await s.trigger("j")).toBe(false);
    now = new Date(now.getTime() + 60_001);
    expect(await s.trigger("j")).toBe(true);
    expect(runs).toBe(1);
  });

  it("renews its lock while a long job runs", async () => {
    let now = new Date("2026-12-22T10:00:00Z");
    const store = new MemoryStore({ clock: () => now });
    const { s } = make({ store, clock: () => now });
    const gate = deferred();
    s.register({ name: "j", schedule: { manual: true }, lockTtlMs: 3_000, run: () => gate.promise });
    const p = s.trigger("j");
    await new Promise((r) => setTimeout(r, 20));
    now = new Date(now.getTime() + 2_500);
    await new Promise((r) => setTimeout(r, 1_100)); // heartbeat every 1s renews to now + 3s
    expect(await store.tryAcquireLock("job:j", "other", 3_000, new Date(now.getTime() + 1_000))).toBe(false);
    gate.resolve();
    await p;
  });

  it("retries transient failures with backoff, then succeeds", async () => {
    const { s, notifier } = make();
    let attempts = 0;
    const started: number[] = [];
    s.register({
      name: "j",
      schedule: { manual: true },
      retry: { attempts: 3, baseDelayMs: 20 },
      run: async () => {
        started.push(Date.now());
        if (++attempts < 3) throw new TransientError("overloaded");
      },
    });
    await s.trigger("j");
    expect(attempts).toBe(3);
    expect(started[2]! - started[1]!).toBeGreaterThanOrEqual(started[1]! - started[0]! - 5);
    expect(notifier.events).toEqual([]);
  });

  it("does not retry permanent failures and reports them", async () => {
    const { s, notifier, store } = make();
    let attempts = 0;
    s.register({ name: "j", schedule: { manual: true }, retry: { attempts: 3, baseDelayMs: 1 }, run: async () => void (attempts++, (() => { throw new Error("bad config sk-ant-api03-SECRETSECRETSECRET"); })()) });
    await s.trigger("j");
    expect(attempts).toBe(1);
    expect(notifier.events).toHaveLength(1);
    expect(JSON.stringify(notifier.events)).not.toContain("SECRETSECRETSECRET");
    expect((await store.recentEvents(1, "job_failed")).length).toBe(1);
  });

  it("gives up after the last transient attempt", async () => {
    const { s, notifier } = make();
    let attempts = 0;
    s.register({ name: "j", schedule: { manual: true }, retry: { attempts: 2, baseDelayMs: 1 }, run: async () => { attempts++; throw new TransientError("429"); } });
    await s.trigger("j");
    expect(attempts).toBe(2);
    expect(notifier.events.map((e) => e.type)).toEqual(["job_failed"]);
  });

  it("runs interval jobs on their timer and shuts down gracefully, aborting running work", async () => {
    const { s, store } = make();
    let runs = 0;
    let aborted = false;
    s.register({
      name: "tick",
      schedule: { everyMs: 30 },
      run: (signal) =>
        new Promise<void>((resolve) => {
          runs++;
          signal.addEventListener("abort", () => ((aborted = true), resolve()), { once: true });
        }),
    });
    s.start();
    await new Promise((r) => setTimeout(r, 100));
    await s.stop();
    expect(runs).toBe(1); // the second tick found the job still running
    expect(aborted).toBe(true);
    // The lock was released on shutdown.
    expect(await store.tryAcquireLock("job:tick", "someone-else", 1_000, new Date())).toBe(true);
  });

  it("computes cron delays in the configured time zone", () => {
    const now = new Date("2026-12-22T06:00:00Z");
    const { s } = make({ clock: () => now });
    expect(s.nextDelay({ name: "w", schedule: ROLE_SCHEDULES.writer, run: async () => undefined })).toBe(90 * 60_000);
    expect(s.nextDelay({ name: "v", schedule: ROLE_SCHEDULES.verifier, run: async () => undefined })).toBeNull();
    expect(() => s.register({ name: "bad", schedule: { cron: "not a cron" }, run: async () => undefined })).toThrow();
  });
});

describe("role jobs", () => {
  it("registers one job per role with the spec cadences", () => {
    expect(ROLE_SCHEDULES).toEqual({
      scout: { cron: "15 */4 * * *" },
      writer: { cron: "30 7,16 * * *" },
      verifier: { manual: true },
      auditor: { cron: "0 3 * * 1" },
    });
    const calls: string[] = [];
    const fake = { runRole: async (role: string) => (calls.push(role), { transient: false } as RunResult) } as unknown as Orchestrator;
    const jobs = roleJobs(fake, ROLE_IDS);
    expect(jobs.map((j) => j.name)).toEqual(["role:scout", "role:writer", "role:verifier", "role:auditor"]);
  });

  it("turns a transient run failure into a retry", async () => {
    const results: Partial<RunResult>[] = [{ transient: true, error: "529 overloaded" }, { transient: false }];
    const fake = { runRole: async () => results.shift() as RunResult } as unknown as Orchestrator;
    const { s } = make();
    const [job] = roleJobs(fake, ["scout"]);
    s.register({ ...job!, retry: { attempts: 3, baseDelayMs: 1 } });
    await s.trigger("role:scout");
    expect(results).toHaveLength(0);
  });
});
