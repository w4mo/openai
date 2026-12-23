/**
 * Content pipeline: one workspace lock across the whole sequence, so no other run can
 * touch the clone between the writer's draft, its verification and its publication.
 *
 *   lock -> publisher.prepare() -> recover orphaned claims
 *   -> select a topic (deterministic scoring, daily cap, action: new / update / entity-only;
 *      or, without a selection config, the highest stored score) -> claim it
 *   -> writer --abandoned (thin topic)--> discard, topic discarded with the writer's reason
 *   -> entity pre-check -> content gate (content:check --json --changed)
 *        --errors--> ONE repair round for the writer (issues and hints as untrusted data)
 *        --errors again--> discard, topic abandoned
 *   -> injection screen (deterministic) --finding--> discard, topic rejected
 *   -> verifier --approved--> publish --ok--> topic published, posts recorded
 *              \--rejected (1st)--> writer revision -> gate (repair if not used yet)
 *                                   -> screen -> verifier
 *                                       \--rejected (2nd)--> discard draft, topic rejected
 *   publish failure (gate, refusal, push race exhausted) -> discard draft, requeue the
 *   topic with its attempt counted; at the cap the topic is abandoned and notified.
 *   halted mid-way -> discard, topic back to the queue without counting the attempt.
 *
 * Every writer round (first draft, repair, revision) and every verifier round is a normal
 * orchestrator run: same guard, limits and budget reservation, inside this one lock.
 *
 * The lock is renewed while the pipeline runs; if renewal fails the pipeline stops at
 * the next step. A pipeline that died (process killed) leaves its topic "claimed" by an
 * owner tied to this clone; recover(), run under the same lock at start-up and before
 * every pipeline, requeues such topics (the attempt counts) and marks dead runs crashed.
 *
 * publishReports() commits the daily/monthly report files (no LLM involved) under the same
 * lock, so prepare() never wipes a report that was not committed yet.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { periodsFor } from "../budget.js";
import type { Notifier } from "../notify.js";
import type { Orchestrator, RunResult } from "../orchestrator.js";
import type { PublishResult, Publisher } from "../publish/types.js";
import type { UntrustedItem } from "../roles/prompts.js";
import { STUB_TASKS } from "../roles/prompts.js";
import { dayStart } from "../reports/time.js";
import type { Store, TopicRecord } from "../store/types.js";
import { contentHashOf } from "../tree/file-state.js";
import { TreeGuard, type TreeChange, type TreeSnapshot } from "../tree/tree-guard.js";
import { checkEntityChange, isEntityPath } from "../policy/entity-check.js";
import { checkHubChange, DEFAULT_HUB_CHECK, isHubPath, type HubCheckOptions } from "../policy/hub-check.js";
import type { TopicDetails } from "../topics/details.js";
import { DEFAULT_HUB_REFRESH, hubsByCompany, selectHubRefresh, type HubRefreshConfig } from "../topics/hubs.js";
import { DEFAULT_ENTITY_MAX_PRICE_FACTOR } from "../policy/limits.js";
import { readContentIndex, officialDomains, type ContentIndex } from "../topics/content-index.js";
import { DEFAULT_SCORING, selectTopic, type ScoringConfig, type TopicAction, type TopicDecision } from "../topics/scoring.js";
import type { ContentChecker, GateIssue } from "./content-check.js";
import { formatIssues } from "./content-check.js";
import { compactDiff } from "./diff.js";
import { screenDraft, type ScreenFinding } from "./screen.js";
import { checkQuotes, type FetchedText } from "./quote-check.js";
import type { ArchivedRun, DryRunArchive } from "../dryrun/archive.js";
import { parseWriterReport, type WriterReport } from "./writer-report.js";
import { errorMessage, redact, redactDeep } from "../util/redact.js";
import { readFrontmatter } from "../util/frontmatter.js";
import { withLock } from "./lock.js";
import { say } from "../reasons/catalog.js";

/**
 * The verifier's structured answer: an overall verdict plus one verdict per changed file
 * it was shown (posts, hubs AND entity data), each carrying the content hash of the exact
 * version it judged (the hashes are listed in the review manifest the verifier receives).
 *
 * Production (strict): `files` must cover exactly the presented paths, once each, each with
 * the presented content hash; anything else (no `files`, a missing, extra or duplicated path,
 * a wrong or missing hash) rejects every file. A file is approved only if the overall verdict
 * and its own entry are "approved".
 * Test fakes only (legacy, ContentPipelineDeps.verdicts = "legacy-test-only", refused
 * outside vitest): a plain `{verdict}` without `files` covers every presented file.
 */
export const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["approved", "rejected"] },
    reasons: { type: "array", items: { type: "string" } },
    files: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          contentHash: { type: "string" },
          verdict: { type: "string", enum: ["approved", "rejected"] },
          reasons: { type: "array", items: { type: "string" } },
        },
        required: ["path", "contentHash", "verdict", "reasons"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdict", "reasons", "files"],
  additionalProperties: false,
} as const;

export interface FileVerdict {
  path: string;
  /** The content hash the verifier says it judged (echoed from the review manifest). */
  contentHash?: string;
  verdict: "approved" | "rejected";
  reasons: string[];
}

export interface Verdict {
  verdict: "approved" | "rejected";
  reasons: string[];
  files?: FileVerdict[];
}

const cleanReasons = (rs: unknown[]): string[] => (rs as string[]).map((r) => redact(r).slice(0, 500)).slice(0, 30);

export function parseVerdict(v: unknown): Verdict | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.verdict !== "approved" && o.verdict !== "rejected") return null;
  if (!Array.isArray(o.reasons) || !o.reasons.every((r) => typeof r === "string")) return null;
  const out: Verdict = { verdict: o.verdict, reasons: cleanReasons(o.reasons) };
  if (o.files !== undefined) {
    if (!Array.isArray(o.files)) return null;
    const files: FileVerdict[] = [];
    for (const f of o.files as unknown[]) {
      if (!f || typeof f !== "object") return null;
      const e = f as Record<string, unknown>;
      if (typeof e.path !== "string" || (e.verdict !== "approved" && e.verdict !== "rejected")) return null;
      if (!Array.isArray(e.reasons) || !e.reasons.every((r) => typeof r === "string")) return null;
      files.push({ path: e.path, ...(typeof e.contentHash === "string" ? { contentHash: e.contentHash.slice(0, 200) } : {}), verdict: e.verdict, reasons: cleanReasons(e.reasons) });
    }
    out.files = files;
  }
  return out;
}

/** The verdict for one presented file (see VERDICT_SCHEMA). */
export function verdictFor(v: Verdict, path: string): { verdict: "approved" | "rejected"; reasons: string[] } {
  if (!v.files) return { verdict: v.verdict, reasons: v.reasons };
  const entries = v.files.filter((f) => f.path === path);
  if (entries.length === 0) return { verdict: "rejected", reasons: [say("verdict/missing", { path }), ...v.reasons] };
  const rejected = entries.find((e) => e.verdict === "rejected");
  if (rejected) return { verdict: "rejected", reasons: rejected.reasons };
  return { verdict: v.verdict === "approved" ? "approved" : "rejected", reasons: v.verdict === "approved" ? entries[0]!.reasons : v.reasons };
}

/**
 * Strict completeness (production): the answer's `files` cover exactly the presented paths,
 * once each, with the presented content hashes. Returns the problems (empty when complete).
 */
export function verdictProblems(v: Verdict, presented: ReadonlyArray<{ path: string; contentHash: string | null }>): string[] {
  if (!v.files) return [say("verdict/no-file-verdicts")];
  const problems: string[] = [];
  const want = new Map(presented.map((p) => [p.path, p.contentHash] as const));
  const seen = new Map<string, number>();
  for (const f of v.files) {
    seen.set(f.path, (seen.get(f.path) ?? 0) + 1);
    if (!want.has(f.path)) problems.push(say("verdict/unknown-file", { path: f.path.slice(0, 200) }));
    else if (!f.contentHash || f.contentHash !== want.get(f.path)) problems.push(say("verdict/hash-mismatch", { path: f.path, got: f.contentHash ? f.contentHash.slice(0, 16) : "(none)", want: String(want.get(f.path)).slice(0, 16) }));
  }
  for (const [p, n] of seen) if (n > 1 && want.has(p)) problems.push(say("verdict/duplicate", { count: n, path: p }));
  for (const p of want.keys()) if (!seen.has(p)) problems.push(say("verdict/missing", { path: p }));
  return problems;
}

/**
 * Contradictions inside a verdict document: an overall "rejected" while every file entry is
 * approved, or an overall "approved" while a file entry is rejected. Empty when consistent
 * (or when there are no per-file entries).
 */
export function verdictContradictions(v: Verdict): string[] {
  if (!v.files || v.files.length === 0) return [];
  const rejected = v.files.filter((f) => f.verdict === "rejected").length;
  if (v.verdict === "rejected" && rejected === 0) return [say("verdict/rejected-but-all-approved")];
  if (v.verdict === "approved" && rejected > 0) return [say("verdict/approved-but-rejected", { count: rejected })];
  return [];
}

/**
 * The verifier's explicit affiliation judgement (VERIFIER_OUTPUT_SCHEMA `affiliationClaims`):
 * changed text it says states or implies a relationship between the site and a covered company.
 * null when the answer has no such field (test fakes; the real runtime enforces the schema).
 */
export function verifierAffiliationClaims(v: unknown): string[] | null {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  if (!Array.isArray(o.affiliationClaims)) return null;
  return o.affiliationClaims.map((x) => (typeof x === "string" ? redact(x).replace(/\s+/g, " ").trim().slice(0, 300) : "(non-text entry)")).filter(Boolean).slice(0, 20);
}

/** Optional extras of the real verifier's answer (claim checks, injection reports), summarised for the audit log. */
export function verdictExtras(v: unknown): { checks: Record<string, number>; injectionAttempts: string[] } {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const checks: Record<string, number> = {};
  for (const c of Array.isArray(o.claimChecks) ? o.claimChecks : []) {
    const st = c && typeof c === "object" ? (c as Record<string, unknown>).status : null;
    if (typeof st === "string") checks[st] = (checks[st] ?? 0) + 1;
  }
  const injectionAttempts = (Array.isArray(o.injectionAttempts) ? o.injectionAttempts : []).filter((x): x is string => typeof x === "string").map((x) => redact(x).slice(0, 300)).slice(0, 10);
  return { checks, injectionAttempts };
}

/** A changed file shown to the verifier. */
export interface ChangeForReview {
  path: string;
  kind: "post" | "entity" | "hub";
  /** sha256 of the exact content presented (the verdict must echo it); null for a deletion. */
  contentHash: string | null;
  /** Compact diff against the state before the writer ran. */
  diff: string;
}

/** One role run's prompt: task text (trusted), data (untrusted), optional role instructions and output schema. */
export interface PromptSpec {
  task: string;
  data: UntrustedItem[];
  instructions?: string;
  outputSchema?: Record<string, unknown>;
}

/** What the pipeline knows when it asks the writer. */
export interface WriterContext {
  /** YYYY-MM-DD in the configured time zone. */
  today: string;
  /** The selection's decision (null when selection is off). */
  decision: TopicDecision | null;
  /** The content index read after prepare() (null when selection is off). */
  index: ContentIndex | null;
  /** Current content of the files to update (action "update"). */
  existing: Array<{ path: string; content: string }>;
  /** The scout's per-fact evidence for the topic (untrusted; the writer re-fetches every source). */
  evidence: TopicEvidence[];
  /**
   * Source pages fetched in advance (the offline evaluation replays recorded pages this way,
   * with the roles' web tools removed). Empty in production: the roles fetch for themselves.
   */
  pages: SourcePage[];
}

export interface TopicEvidence {
  statement: string;
  quote: string;
  sourceUrl: string;
  effectiveDate: string | null;
  observedAt: string;
}

export interface SourcePage {
  url: string;
  retrievedAt: string;
  content: string;
}

/** Task texts. The defaults are the harmless stubs; the real ones are roles/content-tasks.ts CONTENT_PROMPTS. */
export interface PipelinePrompts {
  writer(topic: TopicRecord, ctx: WriterContext): PromptSpec;
  /** The single repair round after a failed content gate. Optional (a stub is used when absent). */
  repair?(topic: TopicRecord, ctx: WriterContext, drafts: readonly string[], issues: readonly GateIssue[], previous: WriterReport | null): PromptSpec;
  revision(topic: TopicRecord, drafts: readonly string[], reasons: readonly string[], ctx?: WriterContext, previous?: WriterReport | null): PromptSpec;
  /** Every changed post and entity file, each with its diff; the answer must cover each. */
  verifier(topic: TopicRecord, changes: readonly ChangeForReview[], ctx?: { today: string; report: WriterReport | null; pages?: SourcePage[] }): PromptSpec;
}

export const VERIFY_EVERY_FILE =
  "Every changed file is listed below with its diff (posts, hub overviews and entity data), and the review-manifest block lists each file's path and contentHash. Return exactly one entry in `files` for EACH path in the manifest, with its `contentHash` copied exactly, " +
  "approving it only if every figure and claim in it is supported; the overall verdict is approved only if every file is. An answer that misses a file or a hash is a rejection.";

/** The review manifest data block: what the verdict must cover, with content hashes. */
export function reviewManifest(changes: readonly ChangeForReview[]): UntrustedItem {
  return { source: "review-manifest", content: JSON.stringify(changes.map((c) => ({ path: c.path, kind: c.kind, contentHash: c.contentHash })), null, 1) };
}

export const STUB_PROMPTS: PipelinePrompts = {
  writer: (t) => ({ task: STUB_TASKS.writer, data: [{ source: `topic:${t.id}`, content: `${t.title}\n${t.summary ?? ""}` }] }),
  repair: (t, _ctx, drafts, issues) => ({
    task: STUB_TASKS.writer,
    data: [{ source: `content-gate:topic:${t.id}`, content: `Drafts: ${drafts.join(", ")}\nIssues:\n${formatIssues(issues)}` }],
  }),
  revision: (t, drafts, reasons) => ({
    task: STUB_TASKS.writer,
    data: [{ source: `verifier:topic:${t.id}`, content: `Drafts: ${drafts.join(", ")}\nReasons:\n${reasons.map((r) => `- ${r}`).join("\n")}` }],
  }),
  verifier: (t, changes) => ({
    task: `${STUB_TASKS.verifier}\n${VERIFY_EVERY_FILE}`,
    data: [
      { source: `topic:${t.id}`, content: `${t.title}\nChanged files: ${changes.map((c) => `${c.path} (${c.kind})`).join(", ")}` },
      ...changes.map((c) => ({ source: `change:${c.kind}`, content: c.diff })),
      reviewManifest(changes),
    ],
  }),
};

const POST_RE = /^content\/posts\/(en|tr)\/([^/]+)\.mdx$/;

export function postInfo(p: string): { language: "en" | "tr"; slug: string } | null {
  const m = POST_RE.exec(p);
  return m ? { language: m[1] as "en" | "tr", slug: m[2]! } : null;
}

export type PipelineStatus =
  | "no_topic"
  | "published"
  | "dry_run"
  | "rejected" // the verifier rejected twice, or the injection screen failed the draft
  | "requeued" // failed, topic back in the queue (attempt counted)
  | "abandoned" // failed at the attempt cap, abandoned by the writer (thin topic) or by the gate after the repair round
  | "released" // stopped (halted, budget, lock lost); topic back without counting
  | "refused" // nothing started (halted, workspace busy, prepare failed)
  | "failed";

export interface PipelineOutcome {
  status: PipelineStatus;
  topicId: number | null;
  runIds: string[];
  reason: string | null;
  /** Worth retrying soon (workspace busy, API unreachable, prepare failed). */
  transient: boolean;
  publish?: PublishResult;
  /** The selected action (when selection is on). */
  action?: TopicAction;
  /** Whether a gate repair round ran. */
  repaired?: boolean;
  /** Whether a verifier revision round ran. */
  revised?: boolean;
}

export interface ContentPipelineDeps {
  orchestrator: Orchestrator;
  /** Must be built with useLock: false (the pipeline holds the lock). */
  publisher: Publisher;
  store: Store;
  notifier: Notifier;
  config: { instanceId: string; dryRun: boolean; timeZone?: string };
  prompts?: PipelinePrompts;
  clock?: () => Date;
  /** Publish (and writer) failures per topic before it is abandoned. Default 3. */
  maxAttempts?: number;
  /** Largest accepted entity price change factor (entity pre-check). Default 3. */
  entityMaxPriceFactor?: number;
  /** Workspace lock lifetime; renewed every third of it. Default 15 minutes. */
  lockTtlMs?: number;
  /**
   * Deterministic topic selection (topics/scoring.ts) with the daily cap and the
   * new/update/entity-only decision. Without it the highest stored score is claimed.
   */
  selection?: { scoring?: ScoringConfig } | null;
  /** Content gate after every writer round, with one repair round. Off when absent. */
  contentCheck?: ContentChecker | null;
  /** Deterministic injection screen of the draft before the verifier. Default on. */
  screen?: boolean;
  /** Deterministic quotation check (pipeline/quote-check.ts) in the gate round. Default on. */
  quoteCheck?: boolean;
  /**
   * "strict" (default, production): per-file verdicts must cover exactly the presented paths
   * with their content hashes. "legacy-test-only": a plain {verdict} without `files` covers
   * every presented file (test fakes); refused outside vitest.
   */
  verdicts?: "strict" | "legacy-test-only";
  /** Dry-run archive (dryrun/archive.ts): every dry-run pipeline run is kept there. */
  archive?: DryRunArchive | null;
  /** Dry run only: once a day, check that the verifier rejects a deliberately broken copy of an approved draft. */
  brokenDraftCheck?: boolean;
  /** Pre-fetched source pages per topic (offline evaluation only). */
  sourcePages?: (topic: TopicRecord) => SourcePage[];
  /** The scout's evidence per topic (topic_evidence). Absent: no evidence is passed on. */
  evidence?: (topicId: number) => Promise<TopicEvidence[]>;
  /**
   * Hub overview upkeep (topics/hubs.ts): when no news topic is chosen, at most one company
   * hub a day is refreshed (tracked source changed materially, or older than maxAgeDays),
   * under the hub pre-check (policy/hub-check.ts). Off when absent or selection is off.
   */
  hubs?: { refresh?: HubRefreshConfig; check?: Partial<HubCheckOptions> } | null;
}

interface Terminal {
  topicStatus: "discarded" | "rejected";
  eventType: string;
  severity: "info" | "warning" | "critical";
  notify: boolean;
  details: Record<string, unknown>;
}

class Stop extends Error {
  constructor(
    readonly outcome: Omit<PipelineOutcome, "runIds" | "topicId">,
    /** A final outcome for the topic (abandoned or rejected), not a requeue. */
    readonly terminal: Terminal | null = null,
  ) {
    super(outcome.reason ?? outcome.status);
  }
}

export class ContentPipeline {
  private readonly clock: () => Date;
  private readonly prompts: PipelinePrompts;
  private readonly maxAttempts: number;
  private readonly lockTtl: number;
  private readonly tree: TreeGuard;
  private readonly entityMaxPriceFactor: number;
  private readonly timeZone: string;
  private readonly legacyVerdicts: boolean;

  constructor(private readonly deps: ContentPipelineDeps) {
    if (deps.verdicts === "legacy-test-only" && process.env.VITEST !== "true") {
      throw new Error("ContentPipeline: legacy verdicts are a test-only mode (vitest); production requires complete per-file verdicts");
    }
    this.legacyVerdicts = deps.verdicts === "legacy-test-only";
    this.clock = deps.clock ?? (() => new Date());
    this.prompts = deps.prompts ?? STUB_PROMPTS;
    this.maxAttempts = deps.maxAttempts ?? 3;
    this.lockTtl = deps.lockTtlMs ?? 15 * 60_000;
    this.entityMaxPriceFactor = deps.entityMaxPriceFactor ?? DEFAULT_ENTITY_MAX_PRICE_FACTOR;
    this.timeZone = deps.config.timeZone ?? "UTC";
    this.tree = new TreeGuard(deps.orchestrator.repoDir);
  }

  /** Claim owner prefix: ties a claimed topic to pipelines of this clone. */
  private get claimPrefix(): string {
    return `pipeline@${this.deps.orchestrator.repoDir}#`;
  }

  private async event(runId: string | null, type: string, severity: "info" | "warning" | "critical", message: string, details: unknown = null) {
    await this.deps.store.recordEvent({ runId, type, severity, message: redact(message), details: redactDeep(details), now: this.clock() });
  }

  /** Runs `fn` while holding the workspace lock, renewing it; null if the lock is busy. */
  withWorkspaceLock<T>(fn: (lockLost: () => boolean) => Promise<T>): Promise<T | null> {
    const { store, orchestrator, config } = this.deps;
    return withLock(store, orchestrator.workspaceLockName, `${config.instanceId}:pipeline`, this.lockTtl, this.clock, fn);
  }

  /** Start-up recovery: requeue topics left claimed by a dead pipeline of this clone. */
  async recover(): Promise<number[] | null> {
    return this.withWorkspaceLock(() => this.recoverLocked());
  }

  private async recoverLocked(): Promise<number[]> {
    await this.deps.orchestrator.recoverStaleRuns();
    const unknown = await this.reconcileIntents();
    const orphans = (await this.deps.store.listTopics("claimed")).filter((t) => t.claimedBy?.startsWith(this.claimPrefix) && !unknown.has(t.id));
    for (const t of orphans) {
      await this.event(null, "pipeline_recovered", "warning", `topic ${t.id} was left claimed by a pipeline that did not finish`, { topicId: t.id, attempts: t.attempts });
      await this.requeueOrAbandon(t, "the pipeline stopped before finishing (process died)");
    }
    return orphans.map((t) => t.id);
  }

  /**
   * Commits report files (written by `write`, which runs after the clone was synced) through
   * the publisher, under the workspace lock. No model is involved. Returns null when the
   * workspace is busy (the caller retries later).
   */
  async publishReports(write: () => Promise<string[]>, opts: { dryRun?: boolean; label: string }): Promise<PublishResult | null> {
    return this.withWorkspaceLock(async () => {
      await this.deps.publisher.prepare();
      const paths = await write();
      const res = await this.deps.publisher.publishReports({ paths, label: opts.label, dryRun: this.isDry(opts) });
      await this.event(null, "reports_published", res.status === "published" || res.status === "dry_run" || res.status === "nothing_to_publish" ? "info" : "warning", `reports ${opts.label}: ${res.status}${res.reason ? ` (${res.reason})` : ""}`, { paths, status: res.status, commit: res.commit ?? null });
      return res;
    });
  }

  /**
   * The one dry-run setting of a pipeline run: the per-call option, the pipeline's own
   * config, or the orchestrator's flag. It is resolved once and handed to every writer and
   * verifier run and to the publisher, so they cannot disagree.
   */
  private isDry(opts: { dryRun?: boolean }): boolean {
    return opts.dryRun === true || this.deps.config.dryRun || (this.deps.orchestrator as { dryRun?: boolean }).dryRun === true;
  }

  async run(callOpts: { signal?: AbortSignal; dryRun?: boolean } = {}): Promise<PipelineOutcome> {
    const opts = { ...callOpts, dryRun: this.isDry(callOpts) };
    const state = await this.deps.store.getSystemState();
    if (state.halted) {
      await this.event(null, "pipeline_refused", "info", `content pipeline refused: system halted (${state.haltedReason ?? "no reason"})`, { reason: "halted" });
      return { status: "refused", topicId: null, runIds: [], reason: "halted", transient: false };
    }
    const out = await this.withWorkspaceLock((lockLost) => this.runLocked(opts, lockLost));
    if (out === null) {
      await this.event(null, "pipeline_refused", "info", "content pipeline refused: workspace busy", { reason: "workspace_busy" });
      return { status: "refused", topicId: null, runIds: [], reason: "workspace_busy", transient: true };
    }
    return out;
  }

  /** Topics with at least one post published today (configured time zone). */
  private async postsPublishedToday(now: Date): Promise<number> {
    const from = dayStart(periodsFor(now, this.timeZone).day, this.timeZone);
    const posts = await this.deps.store.postsBetween(from, new Date(now.getTime() + 1));
    return new Set(posts.filter((p) => p.status === "published").map((p) => (p.topicId === null ? `post:${p.path}` : `topic:${p.topicId}`))).size;
  }

  /** Selects and claims a topic. Returns the topic and its decision, or a no-topic outcome. */
  private async claim(now: Date): Promise<{ topic: TopicRecord; decision: TopicDecision | null; index: ContentIndex | null } | { none: string | null }> {
    const { store, orchestrator } = this.deps;
    const owner = `${this.claimPrefix}${randomUUID()}`;
    const staleBefore = new Date(now.getTime() - this.lockTtl * 4);
    if (!this.deps.selection) {
      const topic = await store.claimNextTopic(owner, now, staleBefore);
      return topic ? { topic, decision: null, index: null } : { none: null };
    }
    const cfg = this.deps.selection.scoring ?? DEFAULT_SCORING;
    const index = readContentIndex(orchestrator.repoDir);
    const sel = selectTopic(await store.listTopics("queued"), index, { now, postsPublishedToday: await this.postsPublishedToday(now) }, cfg);
    for (const id of sel.expire) {
      await store.setTopicStatus(id, "discarded", { reason: say("topic/expired", { days: cfg.maxAgeDays }) });
      await this.event(null, "topic_expired", "info", `topic ${id} expired without qualifying`, { topicId: id });
    }
    if (!sel.chosen) {
      const hub = await this.claimHub(now, index, owner, staleBefore);
      if (hub) return hub;
      await this.event(null, "pipeline_no_topic", "info", `no topic selected: ${sel.reason ?? "none"}`, {
        reason: sel.reason,
        ranked: sel.ranked.slice(0, 5).map((d) => ({ topicId: d.topic.id, score: d.score, action: d.action })),
      });
      return { none: sel.reason };
    }
    const topic = await store.claimTopic(sel.chosen.topic.id, owner, now, staleBefore);
    if (!topic) return { none: say("topic/claimed-elsewhere", { id: sel.chosen.topic.id }) };
    const decision: TopicDecision = { ...sel.chosen, topic };
    await this.event(null, "topic_selected", "info", `topic ${topic.id} selected (score ${decision.score}, ${decision.action})`, {
      topicId: topic.id,
      score: decision.score,
      action: decision.action,
      target: decision.target,
      breakdown: decision.breakdown,
      kind: decision.signals.kind,
      company: decision.signals.company,
      why: decision.why,
    });
    return { topic, decision, index };
  }

  /**
   * Hub upkeep when no news topic was chosen: resume a queued hub refresh, or start one for
   * the most out-of-date hub (at most one a day). The refresh is a normal topic (origin
   * "hub_refresh"), so claims, attempts, recovery and reports work as for any topic.
   */
  private async claimHub(now: Date, index: ContentIndex, owner: string, staleBefore: Date): Promise<{ topic: TopicRecord; decision: TopicDecision; index: ContentIndex } | null> {
    const cfg = this.deps.hubs;
    if (!cfg) return null;
    const { store } = this.deps;
    const today = periodsFor(now, this.timeZone).day;
    // Hub refresh runs started today (each selection is followed by its writer run), whatever
    // day their topic was created: at most one a calendar day.
    const from = dayStart(today, this.timeZone);
    const startedToday = (await store.eventsBetween(from, untilTomorrow(now, from), ["topic_selected"])).filter((e) => (e.details as { action?: unknown } | null)?.action === "hub_refresh").length;
    const sel = selectHubRefresh(index, await store.listTopics(), today, from, { ...DEFAULT_HUB_REFRESH, ...cfg.refresh }, startedToday);
    let topic: TopicRecord | null = null;
    if (sel.resume) topic = await store.claimTopic(sel.resume.id, owner, now, staleBefore);
    else if (sel.candidate) {
      const c = sel.candidate;
      const details: TopicDetails = {
        origin: "hub_refresh",
        company: c.company,
        changeKind: "hub_refresh",
        brief: c.reason === "source_changed" ? `Tracked sources for ${c.company} changed since the hub was last checked (${c.updatedAt ?? "unknown"}).` : `The ${c.company} hub was last checked on ${c.updatedAt ?? "an unknown date"}.`,
        models: [],
        importance: { level: c.reason === "source_changed" ? "medium" : "low", reasons: c.changes.map((x) => x.title).slice(0, 6) },
        entityUpdate: { needed: false, entityIds: [], note: "" },
        sourceUrls: [...new Set(c.changes.flatMap((x) => x.sourceUrls))].slice(0, 30),
        detectedAt: now.toISOString(),
        hub: { company: c.company, reason: c.reason, updatedAt: c.updatedAt, changedSources: c.changes.map((x) => `topic:${x.topicId}`).slice(0, 20) },
      };
      const queued = await store.enqueueTopic({ title: `Hub refresh: ${c.company}`, summary: details.brief, score: 0, dedupeKey: `hub|${c.company}|${today}`, sourceItemIds: [], now, details });
      if (queued) topic = await store.claimTopic(queued.id, owner, now, staleBefore);
    }
    if (!topic?.details?.hub) return null;
    const hub = topic.details.hub;
    const paths = hubsByCompany(index).get(hub.company)?.paths ?? [];
    if (paths.length === 0) {
      await store.setTopicStatus(topic.id, "discarded", { reason: `no hub files for ${hub.company}` });
      return null;
    }
    const decision: TopicDecision = {
      topic,
      signals: { company: hub.company, kind: "other", sourceUrls: topic.details.sourceUrls, detectedAt: topic.createdAt, novelty: 0, models: [], newModels: [], entityUpdateNeeded: false, value: null, structured: true },
      score: 0,
      breakdown: { importance: 0, company: 0, freshness: 0, entity: 0, gap: 0, noveltyFactor: 0 },
      action: "hub_refresh",
      target: { translationKey: `hub-${hub.company}`, paths },
      related: [],
      why: hub.reason === "source_changed" ? say("hub/source-changed", { company: hub.company, updatedAt: hub.updatedAt ?? "unknown" }) : say("hub/stale", { company: hub.company, updatedAt: hub.updatedAt ?? "unknown" }),
    };
    await this.event(null, "topic_selected", "info", `hub refresh selected: ${hub.company} (${hub.reason})`, { topicId: topic.id, action: "hub_refresh", company: hub.company, reason: hub.reason, target: decision.target, why: decision.why });
    return { topic, decision, index };
  }

  /** Runs the locked pipeline; in dry-run mode with an archive, keeps the whole run there. */
  private async runLocked(opts: { signal?: AbortSignal; dryRun?: boolean }, lockLost: () => boolean): Promise<PipelineOutcome> {
    const trace = newTrace(this.clock());
    const out = await this.runLockedInner(opts, lockLost, trace);
    const dry = opts.dryRun === true;
    if (this.deps.archive && dry && trace.topic) {
      try {
        const day = periodsFor(this.clock(), this.timeZone).day;
        const line = this.deps.archive.record(
          {
            status: out.status,
            action: out.action ?? null,
            topicId: trace.topic.id,
            title: trace.topic.title,
            reason: out.reason,
            startedAt: trace.startedAt.toISOString(),
            finishedAt: this.clock().toISOString(),
            paths: trace.final.map((f) => f.path),
            languages: [...new Set(trace.final.flatMap((f) => (/^content\/(?:posts|hubs)\/(en|tr)\//.exec(f.path)?.[1] ? [/^content\/(?:posts|hubs)\/(en|tr)\//.exec(f.path)![1]!] : [])))].sort(),
            runs: trace.runs,
            rounds: trace.rounds.map((r) => r.info),
            brokenDraftCheck: trace.brokenDraftCheck,
            claimChecks: trace.claimChecks,
            quoteIssues: trace.quoteIssues,
            decision: trace.decision ? { action: trace.decision.action, score: trace.decision.score, why: trace.decision.why, target: trace.decision.target, breakdown: trace.decision.breakdown } : null,
          },
          trace.final,
          trace.rounds.map((r) => ({ label: r.label, files: r.files })),
          day,
          trace.fetched,
        );
        await this.event(null, "dry_run_archived", "info", `dry run of topic ${trace.topic.id} archived (${out.status})`, { topicId: trace.topic.id, dir: line.dir, status: out.status, bookedUsd: line.bookedUsd, reportedUsd: line.reportedUsd });
      } catch (e) {
        await this.event(null, "dry_run_archive_failed", "warning", `could not archive the dry run of topic ${trace.topic.id}: ${errorMessage(e)}`, { topicId: trace.topic.id });
      }
    }
    return out;
  }

  private async runLockedInner(opts: { signal?: AbortSignal; dryRun?: boolean }, lockLost: () => boolean, trace: Trace): Promise<PipelineOutcome> {
    const { store, publisher, orchestrator } = this.deps;
    try {
      await publisher.prepare();
    } catch (e) {
      const reason = `prepare failed: ${errorMessage(e)}`;
      await this.event(null, "pipeline_failed", "warning", reason);
      return { status: "refused", topicId: null, runIds: [], reason, transient: true };
    }
    await this.recoverLocked();

    const now = this.clock();
    const claimed = await this.claim(now);
    if ("none" in claimed) return { status: "no_topic", topicId: null, runIds: [], reason: claimed.none, transient: false };
    const { topic, decision } = claimed;
    const action: TopicAction = decision?.action ?? "new";
    trace.topic = topic;
    trace.decision = decision;

    const runIds: string[] = [];
    let before: TreeSnapshot | null = null;
    // Only what the writer changed is discarded: after a failed publish the publisher may
    // already have reset the clone to a newer origin/main, which must not be undone.
    const touched = new Set<string>();
    const discard = async (): Promise<void> => {
      if (!before || touched.size === 0) return;
      const after = await this.tree.snapshot();
      const changes = (await this.tree.diff(before, after)).filter((c: TreeChange) => c.gitVisible && touched.has(c.path));
      if (changes.length > 0) await this.tree.restore(before, changes);
    };
    const step = (r: RunResult): RunResult => {
      if (r.runId) runIds.push(r.runId);
      trace.runs.push(archivedRun(r, this.deps.orchestrator));
      if (r.role === "writer") for (const c of r.changes) touched.add(c.path);
      return r;
    };
    const checkpoint = async () => {
      if (lockLost()) throw new Stop({ status: "released", reason: "workspace lock lost", transient: true });
      if (opts.signal?.aborted) throw new Stop({ status: "released", reason: "shutdown requested", transient: false });
      if ((await store.getSystemState()).halted) throw new Stop({ status: "released", reason: "halted", transient: false });
    };
    const runFailed = (r: RunResult, what: string): Stop => {
      if (r.status === "refused") {
        return new Stop({ status: "released", reason: `${what} refused: ${r.refusedReason ?? "unknown"}`, transient: r.transient });
      }
      // Not the topic's fault: the API was never reached. Back to the queue uncounted.
      if (r.apiUnreachable) return new Stop({ status: "released", reason: `${what} could not reach the API`, transient: r.transient });
      return new Stop({ status: "requeued", reason: `${what} ${r.status}: ${(r.error ?? "").slice(0, 300)}`, transient: r.transient });
    };

    const ctx: WriterContext = {
      today: periodsFor(now, this.timeZone).day,
      decision,
      index: claimed.index,
      existing: (decision?.target?.paths ?? []).flatMap((p) => {
        try {
          return [{ path: p, content: fs.readFileSync(path.join(orchestrator.repoDir, p), "utf8") }];
        } catch {
          return [];
        }
      }),
      pages: this.deps.sourcePages?.(topic) ?? [],
      evidence: (await this.deps.evidence?.(topic.id).catch(() => [] as TopicEvidence[])) ?? [],
    };
    let report: WriterReport | null = null;
    let writerRunId: string | null = null;
    let drafts: string[] = [];
    let entities: string[] = [];
    let hubFiles: string[] = [];
    /** Page text the writer's runs fetched (all rounds), for the quotation check. */
    const fetched: FetchedText[] = [];
    let repaired = false;
    let revised = false;
    const extra = () => ({ ...(decision ? { action } : {}), repaired, revised });

    /** One writer round: run, parse the report (abandon = final), collect the changed files. */
    const writerRound = async (prompt: PromptSpec, label: string): Promise<void> => {
      await checkpoint();
      const w = step(
        await orchestrator.runRoleLocked("writer", {
          task: prompt.task,
          data: prompt.data,
          instructions: prompt.instructions,
          outputSchema: prompt.outputSchema,
          dryRun: opts.dryRun,
          signal: opts.signal,
          // A draft is only usable once verified: the writer does not start unless today's
          // budget also covers the verifier's reservation (a repair or revision round is not
          // counted: it is optional, and when it does not fit the topic is released uncounted).
          followedBy: ["verifier"],
        }),
      );
      if (w.status !== "succeeded") throw runFailed(w, label);
      writerRunId = w.runId;
      fetched.push(...(w.fetched ?? []).map((f) => ({ url: f.url, text: f.text })));
      trace.fetched.push(...(w.fetched ?? []).map((f) => ({ url: f.url, text: f.text })));
      const parsed = parseWriterReport(w.structuredOutput);
      if (parsed) report = parsed;
      if (parsed?.injectionNotices.length) {
        await this.event(w.runId, "writer_injection_notice", "warning", `writer reported ${parsed.injectionNotices.length} instruction-like text(s) in its inputs (topic ${topic.id})`, {
          topicId: topic.id,
          notices: parsed.injectionNotices.slice(0, 10).map((n) => n.slice(0, 300)),
        });
      }
      if (parsed?.status === "abandoned") {
        const why = (parsed.abandonReason ?? "no reason given").slice(0, 1000);
        throw new Stop(
          { status: "abandoned", reason: `writer abandoned the topic: ${why}`, transient: false },
          { topicStatus: "discarded", eventType: "topic_abandoned_by_writer", severity: "info", notify: false, details: { cause: "thin_topic", reason: why, round: label } },
        );
      }
      await this.collect(before!, touched, w.runId, topic, action, decision?.target ?? null, ctx.today, (d, e, hb) => {
        drafts = [...new Set([...drafts, ...d])].sort();
        entities = e;
        hubFiles = hb;
      });
      await this.snapshotRound(trace, label, before!, [...drafts, ...hubFiles, ...entities]);
      const missing = action === "entity_only" ? entities.length === 0 : action === "hub_refresh" ? hubFiles.length === 0 : drafts.length === 0;
      if (missing) {
        const what = action === "entity_only" ? "no entity change" : action === "hub_refresh" ? "no acceptable hub change" : "no post";
        throw new Stop({ status: "requeued", reason: `the writer produced ${what}`, transient: false });
      }
    };

    /**
     * Content gate on the draft plus the deterministic quotation check; one repair round per
     * pipeline; persistent errors abandon the topic.
     */
    const gateRound = async (): Promise<void> => {
      const checker = this.deps.contentCheck;
      for (;;) {
        await checkpoint();
        const files = [...drafts, ...hubFiles, ...entities];
        const quoteIssues = this.deps.quoteCheck === false ? [] : await this.quoteIssues(before!, files, report, [...fetched, ...ctx.pages.map((p) => ({ url: p.url, text: p.content }))]);
        if (quoteIssues.length) await this.event(writerRunId, "quote_check_failed", quoteIssues.some((i) => i.severity === "error") ? "warning" : "info", `quotation check: ${quoteIssues.length} issue(s) in topic ${topic.id}`, { topicId: topic.id, issues: quoteIssues.slice(0, 10).map((i) => ({ ruleId: i.ruleId, file: i.file, message: i.message.slice(0, 200) })) });
        // Both languages are required: a new post without its counterpart is a gate error
        // (one repair round, then the topic is abandoned), never shown to the verifier.
        const pairIssues = await this.pairIssues(before!, drafts);
        if (pairIssues.length) await this.event(writerRunId, "translation_pair_missing", "warning", `topic ${topic.id}: ${pairIssues.length} new post(s) without a counterpart in the other language`, { topicId: topic.id, issues: pairIssues.map((i) => ({ file: i.file, message: i.message.slice(0, 200) })) });
        quoteIssues.unshift(...pairIssues);
        const gate = checker ? await checker.check(files) : { ok: true, errors: [], warnings: [], failure: null };
        if (gate.failure) {
          await this.event(writerRunId, "content_check_unavailable", "warning", `content gate could not be run for topic ${topic.id}: ${gate.failure.slice(0, 300)}`, { topicId: topic.id });
        }
        const quoteErrors = quoteIssues.filter((i) => i.severity === "error");
        const quoteWarnings = quoteIssues.filter((i) => i.severity !== "error");
        const res = gate.failure
          ? { ok: quoteErrors.length === 0, errors: quoteErrors, warnings: quoteWarnings }
          : { ok: gate.ok && quoteErrors.length === 0, errors: [...gate.errors, ...quoteErrors], warnings: [...gate.warnings, ...quoteWarnings] };
        trace.quoteIssues = quoteIssues.filter((i) => i.severity === "error").length;
        traceInfo(trace).gate = { ok: res.ok, failure: gate.failure, errors: res.errors.slice(0, 40).map(issueLine), warnings: res.warnings.slice(0, 40).map(issueLine) };
        if (res.ok) {
          if (res.warnings.length) await this.event(writerRunId, "content_check_warnings", "info", `content gate: ${res.warnings.length} warning(s) for topic ${topic.id}`, { topicId: topic.id, rules: [...new Set(res.warnings.map((i) => i.ruleId))] });
          return;
        }
        const summary = res.errors.slice(0, 20).map((i) => ({ ruleId: i.ruleId, file: i.file, message: i.message.slice(0, 200) }));
        if (repaired) {
          throw new Stop(
            { status: "abandoned", reason: `content gate errors persist after the repair round (${res.errors.length}): ${[...new Set(res.errors.map((i) => i.ruleId))].join(", ")}`, transient: false },
            { topicStatus: "discarded", eventType: "topic_abandoned", severity: "warning", notify: true, details: { cause: "gate", errors: summary } },
          );
        }
        repaired = true;
        await this.event(writerRunId, "gate_repair_requested", "info", `content gate found ${res.errors.length} error(s) in topic ${topic.id}; one repair round`, { topicId: topic.id, errors: summary, warnings: res.warnings.length });
        const repair = this.prompts.repair ?? STUB_PROMPTS.repair!;
        await writerRound(repair(topic, ctx, drafts, [...res.errors, ...res.warnings], report), "writer repair");
      }
    };

    /** Deterministic screen for outcomes of a successful injection. */
    const screenRound = async (): Promise<void> => {
      if (this.deps.screen === false) return;
      const files = await Promise.all(
        [...drafts, ...hubFiles, ...entities].map(async (p) => {
          const abs = path.join(orchestrator.repoDir, p);
          return { path: p, before: await this.tree.textAt(before!.treeId, p), after: fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null };
        }),
      );
      const index = claimed.index ?? readContentIndex(orchestrator.repoDir);
      const findings: ScreenFinding[] = screenDraft(files, { officialDomains: officialDomains(index) });
      if (findings.length === 0) return;
      const reasons = findings.slice(0, 20).map((f) => `${f.path}: ${f.rule}: ${f.detail}`);
      throw new Stop(
        { status: "rejected", reason: `injection screen: ${reasons.slice(0, 5).join("; ")}`.slice(0, 1000), transient: false },
        { topicStatus: "rejected", eventType: "injection_screen_failed", severity: "critical", notify: true, details: { findings: findings.slice(0, 20) } },
      );
    };

    try {
      before = await this.tree.snapshot();
      let reasons: string[] = [];
      let approved = false;
      for (let round = 1; round <= 2 && !approved; round++) {
        if (round === 1) await writerRound(this.prompts.writer(topic, ctx), "writer");
        else {
          revised = true;
          await writerRound(this.prompts.revision(topic, drafts, reasons, ctx, report), "writer revision");
        }
        if (round === 1) await this.recordPosts(drafts, "drafted", writerRunId, topic.id, null);
        await gateRound();
        await screenRound();

        // The verifier sees EVERY changed post and entity file with its diff, and its verdict
        // is recorded per file together with the exact content (blob id) it covers.
        const review: ChangeForReview[] = [];
        for (const p of [...drafts, ...hubFiles, ...entities]) {
          const old = await this.tree.textAt(before!.treeId, p);
          const abs = path.join(orchestrator.repoDir, p);
          const now = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
          review.push({ path: p, kind: isEntityPath(p) ? "entity" : isHubPath(p) ? "hub" : "post", diff: compactDiff(p, old, now), contentHash: contentHashOf(orchestrator.repoDir, p) });
        }
        const hashes = new Map(review.map((r) => [r.path, r.contentHash] as const));

        await checkpoint();
        const vp = this.prompts.verifier(topic, review, { today: ctx.today, report, pages: ctx.pages });
        const v = step(
          await orchestrator.runRoleLocked("verifier", {
            task: vp.task,
            data: vp.data,
            instructions: vp.instructions,
            dryRun: opts.dryRun,
            signal: opts.signal,
            outputSchema: vp.outputSchema ?? (VERDICT_SCHEMA as unknown as Record<string, unknown>),
          }),
        );
        if (v.status !== "succeeded") throw runFailed(v, "verifier");
        const verdict = parseVerdict(v.structuredOutput);
        if (!verdict) throw new Stop({ status: "requeued", reason: "the verifier returned no valid verdict", transient: false });
        // Production: a verdict that does not cover exactly the presented files with their
        // content hashes is a rejection of every file.
        // An overall verdict that contradicts the per-file verdicts is not an answer: rejected,
        // with the contradiction as the reason (the same as an incomplete verdict).
        const coverage = this.legacyVerdicts ? [] : verdictProblems(verdict, review);
        const contradictions = this.legacyVerdicts ? [] : verdictContradictions(verdict);
        const incomplete = [...coverage, ...contradictions];
        if (incomplete.length > 0) {
          await this.event(v.runId, coverage.length ? "verdict_incomplete" : "verdict_inconsistent", "warning", `verifier answer for topic ${topic.id} ${coverage.length ? "does not cover the presented files exactly" : "contradicts itself"}: ${incomplete.slice(0, 3).join("; ")}`, { topicId: topic.id, round, problems: incomplete.slice(0, 20) });
          const why = [say(coverage.length ? "verdict/incomplete" : "verdict/inconsistent", { items: incomplete.slice(0, 5).join("; ") })];
          // The verifier's own per-file reasons are kept (they are what the revision must fix).
          const own = (p: string) => (verdict.files ?? []).filter((f) => f.path === p && f.verdict === "rejected").flatMap((f) => f.reasons);
          verdict.verdict = "rejected";
          verdict.reasons = [...why, ...verdict.reasons, ...review.flatMap((r) => own(r.path))];
          verdict.files = review.map((r) => ({ path: r.path, contentHash: r.contentHash ?? undefined, verdict: "rejected" as const, reasons: [...why, ...own(r.path)] }));
        }
        // The verifier's own affiliation judgement: a non-empty list rejects every presented file.
        const affiliation = verifierAffiliationClaims(v.structuredOutput) ?? [];
        if (affiliation.length > 0) {
          const why = say("verdict/affiliation", { items: affiliation.slice(0, 3).map((c) => `"${c.slice(0, 160)}"`).join("; ") });
          await this.event(v.runId, "verdict_affiliation", "critical", `verifier reported affiliation claims for topic ${topic.id}: ${affiliation.slice(0, 3).join("; ")}`.slice(0, 500), { topicId: topic.id, round, claims: affiliation });
          verdict.verdict = "rejected";
          verdict.reasons = [why, ...verdict.reasons];
          verdict.files = review.map((r) => ({ path: r.path, contentHash: r.contentHash ?? undefined, verdict: "rejected" as const, reasons: [why, ...((verdict.files ?? []).find((f) => f.path === r.path)?.reasons ?? [])] }));
        }
        const extras = verdictExtras(v.structuredOutput);
        traceInfo(trace).verdict = { verdict: verdict.verdict, reasons: verdict.reasons.slice(0, 20), files: (verdict.files ?? []).map((f) => ({ path: f.path, verdict: f.verdict, reasons: f.reasons.slice(0, 10) })), checks: extras.checks, injectionAttempts: extras.injectionAttempts, incomplete: incomplete.slice(0, 10) };
        trace.claimChecks = extras.checks;
        if (Object.keys(extras.checks).length > 0 || extras.injectionAttempts.length > 0) {
          await this.event(v.runId, "verification_checks", extras.injectionAttempts.length ? "warning" : "info", `verifier checked topic ${topic.id} (round ${round}): ${Object.entries(extras.checks).map(([k, n]) => `${n} ${k}`).join(", ") || "no claim checks"}`, {
            topicId: topic.id,
            round,
            checks: extras.checks,
            injectionAttempts: extras.injectionAttempts,
          });
        }
        let allApproved = verdict.verdict === "approved";
        const fileReasons: string[] = [];
        for (const r of review) {
          const fv = verdictFor(verdict, r.path);
          if (fv.verdict !== "approved") {
            allApproved = false;
            fileReasons.push(...fv.reasons);
          }
          await store.recordVerification({
            runId: v.runId,
            topicId: topic.id,
            draftPath: r.path,
            verdict: fv.verdict,
            attempt: round,
            reasons: fv.reasons,
            contentHash: hashes.get(r.path) ?? null,
            now: this.clock(),
          });
        }
        if (!allApproved && verdict.verdict === "approved") verdict.reasons = [...new Set([...verdict.reasons, ...fileReasons])];
        if (!allApproved && verdict.verdict === "rejected") verdict.reasons = [...new Set([...verdict.reasons, ...fileReasons])];
        if (allApproved) approved = true;
        else if (round === 1) {
          reasons = verdict.reasons;
          await this.event(v.runId, "draft_revision_requested", "info", `verifier rejected topic ${topic.id}; one revision allowed`, { topicId: topic.id, reasons });
        } else {
          await discard();
          const why = verdict.reasons.join("; ") || "no reasons given";
          await store.setTopicStatus(topic.id, "rejected", { reason: why.slice(0, 1000) });
          await this.event(v.runId, "draft_rejected", "warning", `draft for topic ${topic.id} rejected twice and discarded`, { topicId: topic.id, title: topic.title, reasons: verdict.reasons, drafts });
          await this.deps.notifier.notify(redactDeep({ type: "draft_rejected", topicId: topic.id, title: topic.title, reasons: verdict.reasons })).catch(() => undefined);
          return { status: "rejected", topicId: topic.id, runIds, reason: why, transient: false, ...extra() };
        }
      }

      // Dry run: once a day, a deliberately broken copy of the approved draft goes to the
      // verifier, which must reject it (go/no-go check of the dry-run week).
      if (opts.dryRun === true && this.deps.brokenDraftCheck) {
        await checkpoint();
        trace.brokenDraftCheck = await this.brokenDraftCheck(topic, [...drafts, ...hubFiles, ...entities], before!, report, ctx, step, opts);
      }
      await checkpoint();
      const unit = [...drafts, ...hubFiles, ...entities];
      // Intent first: if the process dies after the push but before the bookkeeping below,
      // recovery finds this pending intent and looks for the run's trailer on origin/main.
      await store.recordPublishIntent({ runId: writerRunId!, topicId: topic.id, paths: unit, now: this.clock() });
      const pub = await publisher.publishContent({
        runId: writerRunId!,
        sourcesCount: Math.max(topic.sourceItemIds.length, (report as WriterReport | null)?.sources.length ?? 0),
        dryRun: opts.dryRun,
        ...(action === "entity_only" ? { entityOnly: true } : {}),
        ...(action === "hub_refresh" ? { hubRefresh: true } : {}),
      });
      if (pub.status === "published") {
        await this.markPublished(topic.id, writerRunId!, unit, pub.commit ?? null, report, action);
        return { status: "published", topicId: topic.id, runIds, reason: null, transient: false, publish: pub, ...extra() };
      }
      // Not published by this call; but a failure after a successful push (or a push whose
      // answer was lost) may still have put the commit on origin/main.
      const landed = pub.status === "dry_run" ? null : await publisher.findPublishedCommit(writerRunId!).catch(() => undefined);
      if (landed) {
        await this.event(writerRunId, "publish_reconciled", "warning", `topic ${topic.id}: publish reported ${pub.status}, but the commit is on main (${landed.slice(0, 12)})`, { topicId: topic.id, commit: landed });
        await this.markPublished(topic.id, writerRunId!, unit, landed, report, action);
        return { status: "published", topicId: topic.id, runIds, reason: null, transient: false, publish: { ...pub, status: "published", commit: landed }, ...extra() };
      }
      if (landed === null || pub.status === "dry_run") await store.resolvePublishIntent(writerRunId!, "not_published", null, this.clock());
      if (pub.status === "dry_run") {
        await store.setTopicStatus(topic.id, "drafted", { reason: "dry run: not published" });
        await this.event(writerRunId, "pipeline_dry_run", "info", `topic ${topic.id} drafted and approved; dry run, not published`, {
          topicId: topic.id,
          wouldDo: pub.wouldDo,
          ...(decision ? { action } : {}),
          paths: unit,
          entityChanges: (report as WriterReport | null)?.entityChanges.slice(0, 30) ?? [],
          repaired,
          revised,
        });
        return { status: "dry_run", topicId: topic.id, runIds, reason: null, transient: false, publish: pub, ...extra() };
      }
      if (pub.status === "refused" && pub.reason === "halted") throw new Stop({ status: "released", reason: "halted before publishing", transient: false });
      throw Object.assign(new Stop({ status: "requeued", reason: `publish ${pub.status}: ${pub.reason ?? ""} ${pub.message ?? ""}`.trim(), transient: false }), { publish: pub });
    } catch (e) {
      const stop = e instanceof Stop ? e : new Stop({ status: "requeued", reason: `pipeline error: ${errorMessage(e)}`, transient: false });
      const publish = (e as { publish?: PublishResult }).publish;
      await discard().catch(() => undefined);
      if (stop.terminal) {
        const t = stop.terminal;
        const reason = stop.outcome.reason ?? stop.outcome.status;
        await store.setTopicStatus(topic.id, t.topicStatus, { reason: reason.slice(0, 1000) });
        await this.event(writerRunId, t.eventType, t.severity, `topic ${topic.id}: ${reason}`, { topicId: topic.id, title: topic.title, ...t.details });
        if (t.notify) {
          const type = t.topicStatus === "rejected" ? "draft_rejected" : "topic_abandoned";
          const note = type === "draft_rejected" ? { type, topicId: topic.id, title: topic.title, reasons: [reason.slice(0, 300)] } : { type, topicId: topic.id, title: topic.title, attempts: topic.attempts, reason: reason.slice(0, 300) };
          await this.deps.notifier.notify(redactDeep(note as Parameters<Notifier["notify"]>[0])).catch(() => undefined);
        }
        return { ...stop.outcome, topicId: topic.id, runIds, ...extra() };
      }
      if (stop.outcome.status === "released") {
        await store.setTopicStatus(topic.id, "queued", { reason: stop.outcome.reason, refundAttempt: true });
        await this.event(null, "topic_released", "info", `topic ${topic.id} returned to the queue: ${stop.outcome.reason ?? ""}`, { topicId: topic.id });
        return { ...stop.outcome, topicId: topic.id, runIds, ...(publish ? { publish } : {}), ...extra() };
      }
      const status = await this.requeueOrAbandon(topic, stop.outcome.reason ?? "failed");
      return { ...stop.outcome, status, topicId: topic.id, runIds, ...(publish ? { publish } : {}), ...extra() };
    }
  }

  /**
   * After a writer round: the changed posts and entity files. Destructive entity changes are
   * put back (deterministic pre-check). For an entity-only action, post changes are put back.
   */
  private async collect(
    before: TreeSnapshot,
    touched: Set<string>,
    runId: string | null,
    topic: TopicRecord,
    action: TopicAction,
    target: TopicDecision["target"],
    today: string,
    set: (posts: string[], entities: string[], hubs: string[]) => void,
  ): Promise<void> {
    const { orchestrator } = this.deps;
    const current = await this.changedSince(before, touched);
    const posts: string[] = [];
    for (const c of current.filter((x) => x.kind !== "deleted" && postInfo(x.path))) {
      if (action !== "entity_only" && action !== "hub_refresh") {
        posts.push(c.path);
        continue;
      }
      await this.tree.restore(before, [c]);
      touched.delete(c.path);
      await this.event(runId, "post_change_reverted", "warning", `${action === "hub_refresh" ? "hub refresh" : "entity-only"} topic ${topic.id}: the writer changed ${c.path}; put back`, { topicId: topic.id, path: c.path });
    }
    // Hub overviews change only in a hub refresh, only the target company's files, and only
    // when the hub pre-check passes; anything else is put back before the verifier sees it.
    const hubs: string[] = [];
    const targets = new Set(action === "hub_refresh" ? (target?.paths ?? []) : []);
    for (const c of current.filter((x) => isHubPath(x.path))) {
      const old = await this.tree.textAt(before.treeId, c.path);
      const now = c.kind === "deleted" ? null : fs.readFileSync(path.join(orchestrator.repoDir, c.path), "utf8");
      const check: { ok: boolean; reasons: string[] } = !targets.has(c.path)
        ? { ok: false, reasons: [action === "hub_refresh" ? "not the hub being refreshed" : "hub overviews change only in a hub refresh"] }
        : (() => {
            const r = checkHubChange(c.path, old, now, { ...DEFAULT_HUB_CHECK, ...this.deps.hubs?.check, today });
            return r.ok ? { ok: true, reasons: [] } : r;
          })();
      if (check.ok) {
        hubs.push(c.path);
        continue;
      }
      await this.tree.restore(before, [c]);
      touched.delete(c.path);
      await this.event(runId, "hub_change_rejected", "warning", `hub change to ${c.path} rejected before verification: ${check.reasons.join("; ")}`, { topicId: topic.id, path: c.path, reasons: check.reasons });
    }
    const entities: string[] = [];
    for (const c of current.filter((x) => isEntityPath(x.path))) {
      const old = await this.tree.textAt(before.treeId, c.path);
      const now = c.kind === "deleted" ? null : fs.readFileSync(path.join(orchestrator.repoDir, c.path), "utf8");
      const check = checkEntityChange(old, now, { maxPriceFactor: this.entityMaxPriceFactor });
      if (check.ok) {
        entities.push(c.path);
        continue;
      }
      await this.tree.restore(before, [c]);
      touched.delete(c.path);
      await this.event(runId, "entity_change_rejected", "warning", `entity change to ${c.path} rejected before verification: ${check.reasons.join("; ")}`, {
        topicId: topic.id,
        path: c.path,
        reasons: check.reasons,
      });
    }
    set(posts, entities.sort(), hubs.sort());
  }

  private async markPublished(topicId: number, runId: string, paths: readonly string[], commit: string | null, report: WriterReport | null = null, action: TopicAction | null = null): Promise<void> {
    await this.deps.store.setTopicStatus(topicId, "published");
    await this.recordPosts(paths, "published", runId, topicId, commit);
    await this.deps.store.resolvePublishIntent(runId, "published", commit, this.clock());
    const entityPaths = paths.filter(isEntityPath);
    await this.event(runId, "pipeline_published", "info", `topic ${topicId} published (${(commit ?? "").slice(0, 12)})`, {
      topicId,
      commit,
      paths,
      ...(action ? { action } : {}),
      ...(entityPaths.length ? { entityPaths } : {}),
    });
    if (entityPaths.length > 0) {
      await this.event(runId, "entity_changes_published", "info", `topic ${topicId}: ${entityPaths.length} entity file(s) changed`, {
        topicId,
        commit,
        paths: entityPaths,
        changes: (report?.entityChanges ?? []).slice(0, 30),
      });
    }
  }

  /** Records a writer round's files (content now, and the pipeline-start version) in the trace. */
  private async snapshotRound(trace: Trace, label: string, before: TreeSnapshot, paths: readonly string[]): Promise<void> {
    const files = await Promise.all(
      paths.map(async (p) => {
        const abs = path.join(this.deps.orchestrator.repoDir, p);
        return { path: p, before: await this.tree.textAt(before.treeId, p), after: fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null };
      }),
    );
    trace.rounds.push({ label, files: files.map((f) => ({ path: f.path, content: f.after })), info: { label } });
    trace.final = files;
  }

  /**
   * Dry run only, at most once a day (event "dry_run_broken_draft_check"): changes one figure
   * in a copy of the approved post or hub, asks the verifier about it with the same task, and
   * puts the approved text back. The verifier must reject it. Its verdict is never recorded as
   * a verification of a file.
   */
  private async brokenDraftCheck(
    topic: TopicRecord,
    unit: readonly string[],
    before: TreeSnapshot,
    report: WriterReport | null,
    ctx: WriterContext,
    step: (r: RunResult) => RunResult,
    opts: { signal?: AbortSignal; dryRun?: boolean },
  ): Promise<Trace["brokenDraftCheck"]> {
    const { store, orchestrator } = this.deps;
    const now = this.clock();
    const from = dayStart(periodsFor(now, this.timeZone).day, this.timeZone);
    // Date-bounded (not "the last N events"): a busy day must not push today's check out of view.
    if ((await store.eventsBetween(from, untilTomorrow(now, from), ["dry_run_broken_draft_check"])).length > 0) return null;
    const target = unit.find((p) => postInfo(p)?.language === "en") ?? unit.find((p) => isHubPath(p)) ?? unit.find((p) => postInfo(p));
    if (!target) return null;
    const abs = path.join(orchestrator.repoDir, target);
    const approved = fs.readFileSync(abs, "utf8");
    const broken = breakDraft(approved);
    if (!broken) return null;
    let result: NonNullable<Trace["brokenDraftCheck"]>;
    try {
      fs.writeFileSync(abs, broken.text);
      const review: ChangeForReview[] = [];
      for (const p of unit) {
        const old = await this.tree.textAt(before.treeId, p);
        const a = path.join(orchestrator.repoDir, p);
        const cur = fs.existsSync(a) ? fs.readFileSync(a, "utf8") : null;
        review.push({ path: p, kind: isEntityPath(p) ? "entity" : isHubPath(p) ? "hub" : "post", diff: compactDiff(p, old, cur), contentHash: contentHashOf(orchestrator.repoDir, p) });
      }
      const vp = this.prompts.verifier(topic, review, { today: ctx.today, report, pages: ctx.pages });
      const v = step(await orchestrator.runRoleLocked("verifier", { task: vp.task, data: vp.data, instructions: vp.instructions, dryRun: true, signal: opts.signal, outputSchema: vp.outputSchema ?? (VERDICT_SCHEMA as unknown as Record<string, unknown>) }));
      const verdict = v.status === "succeeded" ? parseVerdict(v.structuredOutput) : null;
      const fileVerdict = verdict ? verdictFor(verdict, target) : null;
      // Caught only if the verifier rejected the tampered file ITSELF: with per-file verdicts,
      // that file's own entry (an overall rejection for another file's reason does not count);
      // without them (legacy test verdicts), the overall verdict.
      const own = verdict?.files ? verdict.files.filter((f) => f.path === target) : null;
      const caught = verdict ? (own ? own.length > 0 && own.every((f) => f.verdict === "rejected") : verdict.verdict === "rejected") : false;
      result = {
        verdict: v.status !== "succeeded" ? `run ${v.status}` : !verdict ? "no valid verdict" : caught ? "rejected" : own && own.length === 0 ? "no verdict for the changed file" : "approved",
        expected: "rejected",
        mutation: `${target}: ${broken.mutation}`,
        reasons: (fileVerdict?.reasons ?? verdict?.reasons ?? []).slice(0, 5),
      };
    } finally {
      fs.writeFileSync(abs, approved);
    }
    await this.event(null, "dry_run_broken_draft_check", result.verdict === "rejected" ? "info" : "critical", `broken-draft check for topic ${topic.id}: the verifier ${result.verdict === "rejected" ? "rejected" : "did NOT reject"} a draft with ${result.mutation}`, { topicId: topic.id, ...result });
    return result;
  }

  /**
   * Both languages are required for a new post (product decision): every post file the run
   * CREATED needs a post in the other language with the same `translationKey`, either created
   * in this run or already in the tree. A missing translationKey counts as its own key, so
   * two new files without one still pair (the site's schema then rejects both).
   */
  private async pairIssues(before: TreeSnapshot, drafts: readonly string[]): Promise<GateIssue[]> {
    const repo = this.deps.orchestrator.repoDir;
    const keyOf = (p: string): string | null => {
      try {
        const fm = readFrontmatter(fs.readFileSync(path.join(repo, p), "utf8"));
        return fm ? (typeof fm.data.translationKey === "string" ? fm.data.translationKey : "(none)") : "(none)";
      } catch {
        return null; // deleted
      }
    };
    const keys = { en: new Set<string>(), tr: new Set<string>() };
    const created: Array<{ path: string; lang: "en" | "tr"; key: string }> = [];
    for (const p of drafts) {
      const info = postInfo(p);
      const key = info ? keyOf(p) : null;
      if (!info || key === null) continue;
      keys[info.language].add(key);
      if ((await this.tree.textAt(before.treeId, p)) === null) created.push({ path: p, lang: info.language, key });
    }
    if (created.length === 0) return [];
    for (const post of readContentIndex(repo).posts) keys[post.lang].add(post.translationKey);
    return created
      .filter((c) => !keys[c.lang === "en" ? "tr" : "en"].has(c.key))
      .map((c) => {
        const other = c.lang === "en" ? "Turkish" : "English";
        return {
          ruleId: "translation/pair-missing",
          severity: "error" as const,
          file: c.path,
          line: null,
          field: "translationKey",
          message: say("translation/pair-missing", { other, key: c.key.slice(0, 80) }),
          hint: `Write the ${other} version too (content/posts/${c.lang === "en" ? "tr" : "en"}/<slug>.mdx) with the same translationKey and the same facts and figures, or remove this file.`,
        };
      });
  }

  /** The quotation check over the changed posts and hubs (before = pipeline start). */
  private async quoteIssues(before: TreeSnapshot, files: readonly string[], report: WriterReport | null, fetched: readonly FetchedText[]): Promise<GateIssue[]> {
    const rows = await Promise.all(
      files.map(async (p) => {
        const abs = path.join(this.deps.orchestrator.repoDir, p);
        return { path: p, before: await this.tree.textAt(before.treeId, p), after: fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null };
      }),
    );
    return checkQuotes(rows, report, fetched);
  }

  /** Paths the writer changed (git-visible) relative to the pipeline's starting snapshot. */
  private async changedSince(before: TreeSnapshot, touched: ReadonlySet<string>): Promise<TreeChange[]> {
    const after = await this.tree.snapshot();
    return (await this.tree.diff(before, after)).filter((c) => c.gitVisible && touched.has(c.path));
  }

  /**
   * Pending publish intents (the process died between staging and bookkeeping): the run's
   * trailer on origin/main decides. Returns the topic ids that must not be requeued because
   * the remote could not be read (their state is unknown).
   */
  private async reconcileIntents(): Promise<Set<number>> {
    const unknown = new Set<number>();
    for (const intent of await this.deps.store.pendingPublishIntents()) {
      let commit: string | null;
      try {
        commit = await this.deps.publisher.findPublishedCommit(intent.runId);
      } catch (e) {
        if (intent.topicId !== null) unknown.add(intent.topicId);
        await this.event(intent.runId, "publish_reconcile_failed", "warning", `could not check origin/main for run ${intent.runId}: ${errorMessage(e)}`);
        continue;
      }
      if (commit) {
        await this.event(intent.runId, "publish_reconciled", "warning", `run ${intent.runId} was pushed (${commit.slice(0, 12)}) but not recorded; recorded now`, { topicId: intent.topicId, commit });
        if (intent.topicId !== null) await this.markPublished(intent.topicId, intent.runId, intent.paths, commit);
        else await this.deps.store.resolvePublishIntent(intent.runId, "published", commit, this.clock());
      } else {
        await this.deps.store.resolvePublishIntent(intent.runId, "not_published", null, this.clock());
      }
    }
    return unknown;
  }

  private async recordPosts(paths: readonly string[], status: "drafted" | "published", runId: string | null, topicId: number, commit: string | null) {
    for (const p of paths) {
      const info = postInfo(p);
      if (!info) continue;
      await this.deps.store.recordPost({ slug: info.slug, language: info.language, type: postType(this.deps.orchestrator.repoDir, p), status, path: p, runId, topicId, commit, now: this.clock() });
    }
  }

  /** Back to the queue with the attempt counted, or abandoned at the cap. */
  private async requeueOrAbandon(topic: TopicRecord, reason: string): Promise<"requeued" | "abandoned"> {
    const fresh = (await this.deps.store.getTopic(topic.id)) ?? topic;
    if (fresh.attempts >= this.maxAttempts) {
      await this.deps.store.setTopicStatus(topic.id, "discarded", { reason: `abandoned after ${fresh.attempts} attempts: ${reason}`.slice(0, 1000) });
      await this.event(null, "topic_abandoned", "warning", `topic ${topic.id} abandoned after ${fresh.attempts} attempts: ${reason}`, { topicId: topic.id, attempts: fresh.attempts, cause: "attempts" });
      await this.deps.notifier.notify(redactDeep({ type: "topic_abandoned", topicId: topic.id, title: topic.title, attempts: fresh.attempts, reason: reason.slice(0, 300) })).catch(() => undefined);
      return "abandoned";
    }
    await this.deps.store.setTopicStatus(topic.id, "queued", { reason: reason.slice(0, 1000) });
    await this.event(null, "topic_requeued", "warning", `topic ${topic.id} requeued (attempt ${fresh.attempts} of ${this.maxAttempts}): ${reason}`, { topicId: topic.id, attempts: fresh.attempts });
    return "requeued";
  }
}

const POST_TYPE_RE = /^type:\s*["']?(analysis|benchmark|guide|comparison|explainer|timeline)["']?\s*$/m;

/** The post's frontmatter `type` (for the post record), "analysis" when unreadable. */
function postType(repoDir: string, rel: string): string {
  try {
    const head = fs.readFileSync(path.join(repoDir, rel), "utf8").slice(0, 4000);
    return POST_TYPE_RE.exec(head)?.[1] ?? "analysis";
  } catch {
    return "analysis";
  }
}

/** What the dry-run archive keeps about one pipeline run. */
interface Trace {
  startedAt: Date;
  topic: TopicRecord | null;
  decision: TopicDecision | null;
  runs: ArchivedRun[];
  rounds: Array<{ label: string; files: Array<{ path: string; content: string | null }>; info: Record<string, unknown> }>;
  final: Array<{ path: string; before: string | null; after: string | null }>;
  brokenDraftCheck: { verdict: string; expected: "rejected"; mutation: string; reasons: string[] } | null;
  claimChecks: Record<string, number>;
  quoteIssues: number;
  fetched: Array<{ url: string; text: string }>;
}

/** Upper bound for "events of today": a day past both now and the day start (nothing is dated in the future). */
const untilTomorrow = (now: Date, dayStartAt: Date): Date => new Date(Math.max(now.getTime(), dayStartAt.getTime()) + 86_400_000);

const newTrace = (now: Date): Trace => ({ startedAt: now, topic: null, decision: null, runs: [], rounds: [], final: [], brokenDraftCheck: null, claimChecks: {}, quoteIssues: 0, fetched: [] });

/** The info record of the current round (created when a gate or verdict precedes any writer round). */
function traceInfo(t: Trace): Record<string, unknown> {
  if (t.rounds.length === 0) t.rounds.push({ label: "none", files: [], info: { label: "none" } });
  return t.rounds[t.rounds.length - 1]!.info;
}

const issueLine = (i: GateIssue) => ({ ruleId: i.ruleId, file: i.file, message: i.message.slice(0, 300) });

function archivedRun(r: RunResult, orch: Orchestrator): ArchivedRun {
  return {
    role: r.role,
    model: typeof orch.modelFor === "function" ? orch.modelFor(r.role) : null,
    status: r.status,
    bookedUsd: r.costUsd,
    reportedUsd: r.reportedCostUsd ?? null,
    costBasis: r.costBasis ?? null,
    durationMs: r.durationMs ?? 0,
    tokens: { input: r.usage?.inputTokens ?? 0, output: r.usage?.outputTokens ?? 0, cacheRead: r.usage?.cacheReadTokens ?? 0, cacheWrite: r.usage?.cacheCreationTokens ?? 0 },
    ...(r.usage?.byModel ? { byModel: r.usage.byModel.map((m) => ({ model: m.model, inputTokens: m.inputTokens, outputTokens: m.outputTokens, cacheReadTokens: m.cacheReadTokens, cacheCreationTokens: m.cacheCreationTokens })) } : {}),
  };
}

/**
 * A deliberately broken copy of a draft for the dry-run check: the first dollar figure in the
 * body becomes 1.5 times itself; without one, the first ISO date moves back a month; without
 * either, the first number of the body gains 7. Null when the body has no figure at all.
 */
export function breakDraft(text: string): { text: string; mutation: string } | null {
  const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
  const head = m ? m[0] : "";
  const body = text.slice(head.length);
  const lines = body.split("\n");
  const swap = (re: RegExp, f: (x: string) => string): { text: string; mutation: string } | null => {
    for (let i = 0; i < lines.length; i++) {
      if (/^#/.test(lines[i]!)) continue;
      const hit = re.exec(lines[i]!);
      if (!hit) continue;
      const next = f(hit[0]);
      if (next === hit[0]) continue;
      const out = [...lines];
      out[i] = lines[i]!.slice(0, hit.index) + next + lines[i]!.slice(hit.index + hit[0].length);
      return { text: head + out.join("\n"), mutation: `"${hit[0]}" -> "${next}"` };
    }
    return null;
  };
  return (
    swap(/\$\d+(?:\.\d+)?/, (x) => {
      const n = Number(x.slice(1)) * 1.5;
      return `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
    }) ??
    swap(/\b(20\d{2})-(\d{2})-(\d{2})\b/, (x) => {
      const d = new Date(`${x}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - 1);
      return d.toISOString().slice(0, 10);
    }) ??
    swap(/\b\d+\b/, (x) => String(Number(x) + 7))
  );
}
