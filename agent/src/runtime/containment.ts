/**
 * Run-scoped process containment. Everything a run starts must end with the run, on every
 * exit path (success, failure, timeout, forced termination), so nothing (for example a
 * process detached by a hostile `npm run build`) keeps writing into the clone after the
 * post-run tree check.
 *
 * Two mechanisms, applied together by terminate():
 *  1. The Claude Code process is spawned through the SDK's `spawnClaudeCodeProcess` hook
 *     (docs: code.claude.com/docs/en/agent-sdk/typescript, Options.spawnClaudeCodeProcess)
 *     as the leader of its own process group (`detached: true`), and the whole group is
 *     killed with SIGKILL.
 *  2. Every process of the run carries a per-run marker in its environment
 *     (AGENT_RUN_SCOPE=<random>). Children inherit it, including ones that call setsid()
 *     to leave the process group. terminate() scans the process table for the marker
 *     (Linux: /proc/<pid>/environ; macOS: `ps -E`) and kills every match, repeatedly,
 *     until none is left. A process that clears its own environment escapes the scan
 *     but not the group kill unless it also left the group; that residual is documented
 *     in deploy/agent/README.md (the container's pids limit and the publisher's re-check
 *     before staging still apply).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";

export const RUN_SCOPE_ENV = "AGENT_RUN_SCOPE";

export interface SpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
}

const live = new Set<RunContainment>();

/** Terminates every run that has not been terminated yet (process shutdown). */
export async function terminateAllRuns(): Promise<void> {
  await Promise.allSettled([...live].map((c) => c.terminate()));
}

export class RunContainment {
  readonly marker: string;
  private readonly groups = new Set<number>();
  private terminated = false;

  constructor(marker?: string) {
    this.marker = marker ?? `run-${randomBytes(12).toString("hex")}`;
    live.add(this);
  }

  /** Environment additions every process of the run must carry. */
  env(): Record<string, string> {
    this.used = true;
    return { [RUN_SCOPE_ENV]: this.marker };
  }

  /** True once the marker was handed out (only then is a process-table scan needed). */
  private used = false;

  /** Spawns a process as the leader of a new process group, tagged with the run marker. */
  spawn(req: SpawnRequest): ChildProcess {
    if (this.terminated) throw new Error("run already terminated");
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, this.env());
    const child = spawn(req.command, req.args, { cwd: req.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid) this.groups.add(child.pid);
    req.signal?.addEventListener("abort", () => this.killGroup(child.pid), { once: true });
    return child;
  }

  /** Records an externally created process group (tests, other runtimes). */
  adoptGroup(pid: number): void {
    this.groups.add(pid);
  }

  private killGroup(pid: number | undefined): void {
    if (!pid) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  }

  /** PIDs of live processes carrying this run's marker (never this process). */
  markedPids(): number[] {
    const needle = `${RUN_SCOPE_ENV}=${this.marker}`;
    const out: number[] = [];
    if (process.platform === "linux" && fs.existsSync("/proc/self/environ")) {
      for (const name of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        if (pid === process.pid) continue;
        try {
          const env = fs.readFileSync(`/proc/${name}/environ`);
          if (env.includes(needle)) out.push(pid);
        } catch {
          // gone, or not ours
        }
      }
      return out;
    }
    try {
      const text = execFileSync("ps", ["-E", "-ww", "-x", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 10_000 });
      for (const line of text.split("\n")) {
        if (!line.includes(needle)) continue;
        const pid = Number(line.trim().split(/\s+/, 1)[0]);
        if (Number.isInteger(pid) && pid !== process.pid) out.push(pid);
      }
    } catch {
      // ps unavailable: the group kill still applies
    }
    return out;
  }

  /** Kills every process of the run. Safe to call more than once. Returns the PIDs killed by marker. */
  async terminate(): Promise<number[]> {
    this.terminated = true;
    live.delete(this);
    for (const pid of this.groups) this.killGroup(pid);
    const killed = new Set<number>();
    if (!this.used) return [];
    for (let round = 0; round < 10; round++) {
      const pids = this.markedPids();
      if (pids.length === 0) break;
      for (const pid of pids) {
        killed.add(pid);
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // gone
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return [...killed];
  }
}
