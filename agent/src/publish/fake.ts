/** Fake publisher and collaborators for tests of code that depends on the Publisher interface. */
import type {
  GateResult,
  GateRunner,
  GateSpec,
  HealthChecker,
  HealthResult,
  HealthSpec,
  PublishOptions,
  PublishResult,
  Publisher,
  PublishStatusReport,
  ReportPublishOptions,
} from "./types.js";

export type FakeCall =
  | { method: "prepare" }
  | { method: "publishContent"; opts: PublishOptions }
  | { method: "publishReports"; opts: ReportPublishOptions }
  | { method: "revertCommit"; sha: string; reason: string };

export class FakePublisher implements Publisher {
  readonly calls: FakeCall[] = [];
  contentResult: PublishResult | ((o: PublishOptions) => PublishResult) = (o) => ({ status: "published", runId: o.runId, commit: "f".repeat(40) });

  async prepare() {
    this.calls.push({ method: "prepare" });
    return { synced: true, head: null };
  }
  async publishContent(opts: PublishOptions): Promise<PublishResult> {
    this.calls.push({ method: "publishContent", opts });
    return typeof this.contentResult === "function" ? this.contentResult(opts) : this.contentResult;
  }
  reportsResult: PublishResult | ((o: ReportPublishOptions) => PublishResult) = (o) => ({ status: "published", runId: null, commit: "c".repeat(40), paths: [...o.paths] });
  async publishReports(opts: ReportPublishOptions): Promise<PublishResult> {
    this.calls.push({ method: "publishReports", opts });
    return typeof this.reportsResult === "function" ? this.reportsResult(opts) : this.reportsResult;
  }
  async revertCommit(sha: string, reason: string): Promise<PublishResult> {
    this.calls.push({ method: "revertCommit", sha, reason });
    return { status: "reverted", runId: null, commit: "d".repeat(40) };
  }
  /** Run ids whose commit "is on origin/main" (findPublishedCommit). */
  readonly publishedRuns = new Map<string, string>();
  async findPublishedCommit(runId: string): Promise<string | null> {
    return this.publishedRuns.get(runId) ?? null;
  }
  async status(): Promise<PublishStatusReport> {
    return { halted: false, haltedReason: null, codeChangesPaused: false, codeChangesPausedReason: null, mode: "local", recent: [] };
  }
}

/** Gate runner that records requests and fails the named gate; `onRun` can mutate the tree to simulate misbehaving gates. */
export class FakeGateRunner implements GateRunner {
  readonly runs: string[][] = [];
  constructor(
    public failGate: string | null = null,
    public onRun?: (names: string[]) => void | Promise<void>,
  ) {}
  async run(gates: readonly GateSpec[]): Promise<GateResult> {
    const names = gates.map((g) => g.name);
    this.runs.push(names);
    await this.onRun?.(names);
    if (this.failGate && names.includes(this.failGate)) return { ok: false, failedGate: this.failGate, output: `${this.failGate} exploded` };
    return { ok: true, output: "" };
  }
}

export class FakeHealthChecker implements HealthChecker {
  readonly checks: HealthSpec[] = [];
  constructor(public result: HealthResult = { ok: true, failures: [] }) {}
  async check(spec: HealthSpec): Promise<HealthResult> {
    this.checks.push(spec);
    return this.result;
  }
}
