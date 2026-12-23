/**
 * E. Scheduler edge cases: identical instance ids, clock skew between instances, jobs
 * longer than their interval, synchronous throws, backoff bounds, shutdown during
 * backoff, and jobs that never finish.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryNotifier } from "../../src/notify.js";
import { Scheduler, TransientError, type Job } from "../../src/scheduler.js";
import { MemoryStore } from "../../src/store/memory.js";

const schedulers: Scheduler[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(schedulers.splice(0).map((s) => s.stop()));
});

function make(opts: { store?: MemoryStore; owner?: string; clock?: () => Date; log?: (l: string) => void } = {}) {
  const store = opts.store ?? new MemoryStore();
  const notifier = new MemoryNotifier();
  const s = new Scheduler({ store, notifier, owner: opts.owner ?? "p1", timeZone: "UTC", clock: opts.clock, log: opts.log ?? (() => undefined) });
  schedulers.push(s);
  return { s, store, notifier };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe("cross-instance exclusion", () => {
  it("FINDING: two scheduler processes with the same AGENT_INSTANCE_ID (compose default 'agent-1') both run the same job", async () => {
    // The job lock's owner is the instance id; tryAcquireLock re-grants a lock to its own
    // owner, so a second container during a rolling deploy is not excluded.
    const store = new MemoryStore();
    const a = make({ store, owner: "agent-1" });
    const b = make({ store, owner: "agent-1" });
    const gate = deferred();
    let concurrent = 0;
    let max = 0;
    const job = (): Job => ({ name: "pipeline:content", schedule: { manual: true }, run: async () => {
        concurrent++;
        max = Math.max(max, concurrent);
        await gate.promise;
        concurrent--;
      } });
    a.s.register(job());
    b.s.register(job());
    const ra = a.s.trigger("pipeline:content");
    await new Promise((r) => setTimeout(r, 10));
    const rb = b.s.trigger("pipeline:content");
    await new Promise((r) => setTimeout(r, 10));
    gate.resolve();
    await Promise.all([ra, rb]);
    expect(max, "the same job ran in two processes at once").toBe(1);
  });

  it("FINDING (low): a second instance whose clock runs 20 minutes ahead takes over a live job lock", async () => {
    // Lock expiry is judged with each caller's own clock (not the database's now()).
    const store = new MemoryStore();
    const now = new Date("2026-12-22T10:00:00Z");
    const a = make({ store, owner: "a", clock: () => now });
    const b = make({ store, owner: "b", clock: () => new Date(now.getTime() + 20 * 60_000) });
    const gate = deferred();
    let runs = 0;
    const job = (): Job => ({ name: "j", schedule: { manual: true }, run: async () => (runs++, await gate.promise) });
    a.s.register(job());
    b.s.register(job());
    const ra = a.s.trigger("j");
    await new Promise((r) => setTimeout(r, 10));
    const rb = b.s.trigger("j");
    await new Promise((r) => setTimeout(r, 10));
    gate.resolve();
    await Promise.all([ra, rb]);
    expect(runs, "a live lock must not be taken over because of clock skew").toBe(1);
  });
});

describe("timing", () => {
  it("an interval job longer than its interval never overlaps itself and re-arms only after finishing", async () => {
    vi.useFakeTimers();
    const { s } = make();
    let concurrent = 0;
    let max = 0;
    let runs = 0;
    s.register({
      name: "slow",
      schedule: { everyMs: 1_000 },
      run: async () => {
        runs++;
        concurrent++;
        max = Math.max(max, concurrent);
        await new Promise((r) => setTimeout(r, 3_500));
        concurrent--;
      },
    });
    s.start();
    await vi.advanceTimersByTimeAsync(20_000);
    const stopped = s.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
    expect(max).toBe(1);
    // 1 s wait + 3.5 s run per cycle: about 4 runs in 20 s, never more than 20.
    expect(runs).toBeGreaterThanOrEqual(3);
    expect(runs).toBeLessThanOrEqual(5);
  });

  it("a job that throws synchronously is reported, releases its lock and runs again next time", async () => {
    const { s, store, notifier } = make();
    let calls = 0;
    s.register({
      name: "sync",
      schedule: { manual: true },
      retry: { attempts: 1, baseDelayMs: 1 },
      run: (() => {
        calls++;
        throw new Error("sync boom");
      }) as unknown as Job["run"],
    });
    expect(await s.trigger("sync")).toBe(true);
    expect(notifier.events.map((e) => e.type)).toEqual(["job_failed"]);
    expect(await store.tryAcquireLock("job:sync", "other", 1000, new Date())).toBe(true);
    await store.releaseLock("job:sync", "other");
    await s.trigger("sync");
    expect(calls).toBe(2);
  });

  it("backoff doubles from the base delay and stops after the configured attempts", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const { s, notifier } = make({ log: (l) => log.push(l) });
    const at: number[] = [];
    const t0 = Date.now();
    s.register({ name: "flaky", schedule: { manual: true }, retry: { attempts: 4, baseDelayMs: 60_000 }, run: async () => (at.push(Date.now() - t0), Promise.reject(new TransientError("overloaded"))) });
    const p = s.trigger("flaky");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await p;
    expect(at).toEqual([0, 60_000, 180_000, 420_000]);
    expect(notifier.events.filter((e) => e.type === "job_failed")).toHaveLength(1);
  });

  it("FINDING (low): shutdown during a backoff wait runs one more attempt with an already-aborted signal", async () => {
    // scheduler.ts: after sleep() returns early on abort the loop `continue`s into job.run()
    // again; for the content pipeline that means another prepare() (fetch + hard reset).
    vi.useFakeTimers();
    const { s } = make();
    let calls = 0;
    s.register({ name: "flaky", schedule: { manual: true }, retry: { attempts: 5, baseDelayMs: 3_600_000 }, run: async () => (calls++, Promise.reject(new TransientError("x"))) });
    const p = s.trigger("flaky");
    await vi.advanceTimersByTimeAsync(10);
    const stopped = s.stop();
    await vi.advanceTimersByTimeAsync(10);
    await stopped;
    await p;
    expect(calls).toBe(1);
  });

  it("FINDING: a job that never settles (ignores its abort signal) blocks stop() forever", async () => {
    const { s } = make();
    s.register({ name: "stuck", schedule: { manual: true }, run: () => new Promise<void>(() => undefined) });
    void s.trigger("stuck");
    await new Promise((r) => setTimeout(r, 10));
    const r = await Promise.race([s.stop().then(() => "stopped"), new Promise((res) => setTimeout(() => res("hung"), 2_000))]);
    schedulers.splice(schedulers.indexOf(s), 1);
    expect(r, "stop() must return within a bounded grace period").toBe("stopped");
  });

  it("wall-clock jump forward: cron delays are recomputed from the new time and never negative", () => {
    let now = new Date("2026-12-22T07:29:00Z");
    const { s } = make({ clock: () => now });
    const job: Job = { name: "c", schedule: { cron: "30 7,16 * * *" }, run: async () => undefined };
    s.register(job);
    expect(s.nextDelay(job)).toBe(60_000);
    now = new Date("2026-12-25T16:31:00Z");
    expect(s.nextDelay(job)).toBe((14 * 60 + 59) * 60_000);
    now = new Date("2026-12-20T07:30:00Z"); // backwards
    expect(s.nextDelay(job)! >= 0).toBe(true);
  });

  it("the heartbeat keeps beating while a job is stuck, so a hung pipeline looks healthy (documented limitation)", async () => {
    vi.useFakeTimers();
    const store = new MemoryStore();
    const s = new Scheduler({ store, notifier: new MemoryNotifier(), owner: "p", timeZone: "UTC", log: () => undefined, heartbeat: { name: "scheduler", intervalMs: 1_000 } });
    schedulers.push(s);
    s.register({ name: "stuck", schedule: { manual: true }, run: () => new Promise<void>(() => undefined) });
    s.start();
    void s.trigger("stuck");
    await vi.advanceTimersByTimeAsync(5_000);
    const hb = await store.getHeartbeat("scheduler");
    expect(hb).not.toBeNull();
    expect((hb!.details as { running: string[] }).running).toEqual(["stuck"]);
    schedulers.splice(schedulers.indexOf(s), 1);
    vi.useRealTimers();
  });
});
