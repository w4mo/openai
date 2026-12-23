/**
 * Scheduler: runs jobs on cron expressions or intervals.
 *
 * - Overlap protection: before each run a job takes a store-backed lock with an
 *   expiry, renewed while it runs. Two processes (or two ticks) never run the same
 *   job at once, and a lock left by a dead process expires on its own. The lock owner is
 *   unique per acquisition (instance id + random nonce), so two processes configured
 *   with the same AGENT_INSTANCE_ID still exclude each other, and expiry is judged with
 *   the store's clock (Postgres now()), so a process whose clock runs ahead cannot take
 *   over a live lock.
 * - Retries: a job that throws a TransientError is retried with exponential
 *   backoff; other errors are reported and wait for the next scheduled time. Shutdown
 *   during a backoff wait ends the job without another attempt.
 * - Deadlines: a job with maxRuntimeMs gets its signal aborted when it runs too long, and
 *   is reported as stuck in the heartbeat (`agent health` then fails).
 * - Graceful shutdown: stop() cancels timers, aborts running jobs through their
 *   signal and waits for them, at most stopGraceMs; a job that ignores its signal does not
 *   block shutdown.
 * - Heartbeat: on start and on every tick (heartbeat.intervalMs) the scheduler writes a
 *   heartbeat row to the store with the running jobs, since when they run and which are
 *   past their deadline; `agent health` (the container healthcheck) fails when it is stale
 *   (event loop stuck, database unwritable) or when a job is stuck.
 */
import { randomBytes } from "node:crypto";
import { Cron } from "croner";
import type { Notifier } from "./notify.js";
import type { Store } from "./store/types.js";
import { errorMessage, redactDeep } from "./util/redact.js";

export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

export type Schedule = { cron: string } | { everyMs: number } | { manual: true };

export interface Job {
  name: string;
  schedule: Schedule;
  run(signal: AbortSignal): Promise<void>;
  /** Lock lifetime; renewed every third of it while the job runs. */
  lockTtlMs?: number;
  retry?: { attempts: number; baseDelayMs: number };
  /** Longest a run may take; past it the job's signal is aborted and the job counts as stuck. */
  maxRuntimeMs?: number;
}

export interface SchedulerOptions {
  store: Store;
  notifier: Notifier;
  owner: string;
  timeZone: string;
  clock?: () => Date;
  log?: (line: string) => void;
  heartbeat?: { name: string; intervalMs: number };
  /** How long stop() waits for running jobs after aborting them. Default 1.5 s. */
  stopGraceMs?: number;
}

export const SCHEDULER_HEARTBEAT = "scheduler";

/** Heartbeat details written by the scheduler (read by `agent health`). */
export interface HeartbeatDetails {
  jobs: string[];
  running: string[];
  runningSince: Record<string, string>;
  /** Jobs running past their maxRuntimeMs. */
  stuck: string[];
}

const DEFAULT_LOCK_TTL = 15 * 60_000;
const DEFAULT_RETRY = { attempts: 3, baseDelayMs: 30_000 };
const DEFAULT_STOP_GRACE = 1_500;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
}

export class Scheduler {
  private readonly jobs = new Map<string, Job>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Map<string, Promise<boolean>>();
  private readonly startedAt = new Map<string, number>();
  private readonly shutdown = new AbortController();
  private readonly clock: () => Date;
  private readonly log: (line: string) => void;
  private started = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastBeatError: string | null = null;

  constructor(private readonly opts: SchedulerOptions) {
    this.clock = opts.clock ?? (() => new Date());
    this.log = opts.log ?? ((l) => console.log(l));
  }

  register(job: Job): void {
    if (this.jobs.has(job.name)) throw new Error(`job ${job.name} is already registered`);
    if ("cron" in job.schedule) new Cron(job.schedule.cron, { paused: true, timezone: this.opts.timeZone }); // validates
    this.jobs.set(job.name, job);
  }

  get jobNames(): string[] {
    return [...this.jobs.keys()];
  }

  /** Milliseconds until the job is next due, or null for manual jobs. */
  nextDelay(job: Job): number | null {
    if ("manual" in job.schedule) return null;
    if ("everyMs" in job.schedule) return job.schedule.everyMs;
    const next = new Cron(job.schedule.cron, { paused: true, timezone: this.opts.timeZone }).nextRun(this.clock());
    return next ? Math.max(0, next.getTime() - this.clock().getTime()) : null;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const job of this.jobs.values()) this.arm(job);
    const hb = this.opts.heartbeat;
    if (hb) {
      void this.beat();
      this.heartbeatTimer = setInterval(() => void this.beat(), hb.intervalMs);
    }
  }

  /** Running jobs and which of them are past their deadline. */
  liveness(): HeartbeatDetails {
    const now = Date.now();
    const runningSince: Record<string, string> = {};
    const stuck: string[] = [];
    for (const name of this.running.keys()) {
      const since = this.startedAt.get(name) ?? now;
      runningSince[name] = new Date(since).toISOString();
      const max = this.jobs.get(name)?.maxRuntimeMs;
      if (max !== undefined && now - since > max) stuck.push(name);
    }
    return { jobs: this.jobNames, running: [...this.running.keys()], runningSince, stuck };
  }

  /** One tick: re-arms any job that lost its timer and records the heartbeat. */
  async beat(): Promise<void> {
    const hb = this.opts.heartbeat;
    if (!hb || this.shutdown.signal.aborted) return;
    for (const job of this.jobs.values()) if (!this.timers.has(job.name) && !("manual" in job.schedule)) this.arm(job);
    try {
      const details = this.liveness();
      await this.opts.store.recordHeartbeat(hb.name, this.opts.owner, this.clock(), details);
      if (details.stuck.length > 0) this.log(`[scheduler] job(s) past their deadline: ${details.stuck.join(", ")}`);
      if (this.lastBeatError) this.log("[scheduler] heartbeat recovered");
      this.lastBeatError = null;
    } catch (e) {
      const msg = errorMessage(e);
      if (msg !== this.lastBeatError) this.log(`[scheduler] heartbeat failed: ${msg}`);
      this.lastBeatError = msg;
    }
  }

  private arm(job: Job): void {
    if (this.shutdown.signal.aborted) return;
    const delay = this.nextDelay(job);
    if (delay === null) return;
    // setTimeout overflows past ~24.8 days; re-arm in steps for long gaps.
    const step = Math.min(delay, 2 ** 31 - 1);
    this.timers.set(
      job.name,
      setTimeout(() => {
        if (step < delay) return this.arm(job);
        void this.trigger(job.name).finally(() => this.arm(job));
      }, step),
    );
  }

  /**
   * Runs a job now if no one else is running it. Returns false if it was skipped
   * because the lock is held. Never throws; failures are logged and notified.
   */
  trigger(name: string): Promise<boolean> {
    const job = this.jobs.get(name);
    if (!job) throw new Error(`unknown job ${name}`);
    const inFlight = this.running.get(name);
    if (inFlight) return inFlight.then(() => false);
    this.startedAt.set(name, Date.now());
    const p = this.runLocked(job).finally(() => {
      this.running.delete(name);
      this.startedAt.delete(name);
    });
    this.running.set(name, p);
    return p;
  }

  private async runLocked(job: Job): Promise<boolean> {
    const { store } = this.opts;
    if (this.shutdown.signal.aborted) return false;
    const ttl = job.lockTtlMs ?? DEFAULT_LOCK_TTL;
    const lock = `job:${job.name}`;
    // Unique per acquisition: the configured instance id alone may be shared by two processes.
    const owner = `${this.opts.owner}#${randomBytes(6).toString("hex")}`;
    if (!(await store.tryAcquireLock(lock, owner, ttl, await store.now()))) {
      this.log(`[scheduler] ${job.name}: skipped, already running elsewhere`);
      return false;
    }
    const jobAbort = new AbortController();
    const onShutdown = () => jobAbort.abort();
    this.shutdown.signal.addEventListener("abort", onShutdown, { once: true });
    const deadline = job.maxRuntimeMs !== undefined ? setTimeout(() => jobAbort.abort(), job.maxRuntimeMs) : undefined;
    const heartbeat = setInterval(() => {
      void store
        .now()
        .then((now) => store.renewLock(lock, owner, ttl, now))
        .then((ok) => {
          // The lock was taken over (expired while this process was stalled): stop the job.
          if (!ok) jobAbort.abort();
        })
        .catch(() => undefined);
    }, Math.max(1_000, Math.floor(ttl / 3)));
    try {
      const retry = job.retry ?? DEFAULT_RETRY;
      for (let attempt = 1; ; attempt++) {
        try {
          await job.run(jobAbort.signal);
          return true;
        } catch (e) {
          const transient = e instanceof TransientError;
          const msg = errorMessage(e);
          if (transient && attempt < retry.attempts && !jobAbort.signal.aborted) {
            const delay = retry.baseDelayMs * 2 ** (attempt - 1);
            this.log(`[scheduler] ${job.name}: transient failure (${msg}), retry ${attempt}/${retry.attempts - 1} in ${delay} ms`);
            await sleep(delay, jobAbort.signal);
            if (jobAbort.signal.aborted) {
              this.log(`[scheduler] ${job.name}: stopped during backoff; no further attempt`);
              return true;
            }
            continue;
          }
          this.log(`[scheduler] ${job.name}: failed: ${msg}`);
          await store
            .recordEvent({ runId: null, type: "job_failed", severity: "warning", message: `${job.name}: ${msg}`, details: { attempt }, now: this.clock() })
            .catch(() => undefined);
          await this.opts.notifier.notify(redactDeep({ type: "job_failed", job: job.name, error: msg })).catch(() => undefined);
          return true;
        }
      }
    } finally {
      clearInterval(heartbeat);
      clearTimeout(deadline);
      this.shutdown.signal.removeEventListener("abort", onShutdown);
      await store.releaseLock(lock, owner).catch(() => undefined);
    }
  }

  /** Aborts running jobs and waits for them at most stopGraceMs. */
  async stop(): Promise<void> {
    this.shutdown.abort();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const pending = [...this.running.entries()];
    if (pending.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.opts.stopGraceMs ?? DEFAULT_STOP_GRACE);
    });
    const done = await Promise.race([Promise.allSettled(pending.map(([, p]) => p)).then(() => "done" as const), grace]);
    clearTimeout(timer);
    if (done === "timeout") {
      const left = pending.filter(([name]) => this.running.has(name)).map(([name]) => name);
      this.log(`[scheduler] shutdown grace elapsed; job(s) still running were abandoned: ${left.join(", ")}`);
    }
  }
}
