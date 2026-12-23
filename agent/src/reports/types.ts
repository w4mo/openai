/**
 * Report data structures. Everything here is plain data (strings, numbers,
 * ISO timestamps) so a report can be serialised, compared in tests and rendered
 * deterministically. Money is integer micro-dollars, as everywhere else.
 */
import type { Micros } from "../budget.js";
import type { RoleId } from "../roles/ids.js";
import type { AgentEvent, RunRecord, RunStatus, SourceRecord, StateTransition, SystemState, TopicRecord } from "../store/types.js";
import type { SearchRaw, SearchReport } from "./search.js";
import type { PipelineEventRow, WouldPublishRow } from "./pipeline-events.js";

export type { PipelineEventRow, WouldPublishRow } from "./pipeline-events.js";

/** A data category the store may not expose yet: "unavailable" is different from "zero". */
export type Availability<T> = { available: true; value: T } | { available: false; missing: string };

// ---- Inputs ---------------------------------------------------------------

export interface PostRecord {
  slug: string;
  language: "en" | "tr";
  /** Content type, e.g. "analysis", "model-page". */
  type: string;
  status: "published" | "drafted";
  at: Date;
}

export interface VerificationRecord {
  topicId: number | null;
  /** The verifier run that gave the verdict (one run covers every file of a round); older sources may omit it. */
  runId?: string | null;
  topicTitle: string | null;
  draftPath: string;
  verdict: "approved" | "rejected";
  attempt: number;
  reasons: string[];
  createdAt: Date;
}

/**
 * Report data categories. gather.ts implements all of them from the Store; a caller can
 * override one. If one were missing, its section would say the data is not recorded.
 */
export interface ReportExtras {
  posts?(from: Date, to: Date): Promise<PostRecord[]>;
  verifications?(from: Date, to: Date): Promise<VerificationRecord[]>;
  topics?(from: Date, to: Date): Promise<TopicRecord[]>;
  queueLength?(): Promise<number>;
  /** Number of source checks (scans) made in the window. */
  sourceScans?(from: Date, to: Date): Promise<number>;
  /** Number of new source items stored in the window. */
  newSourceItems?(from: Date, to: Date): Promise<number>;
  /** Search Console snapshots for a report month and the one before it (monthly report only). */
  search?(month: string): Promise<Omit<SearchRaw, "month" | "targetQuery" | "countries">>;
}

export interface ReportCaps {
  dailyMicros: Micros;
  monthlyMicros: Micros;
}

export interface ReportInputs {
  kind: "day" | "month";
  /** "YYYY-MM-DD" or "YYYY-MM" */
  key: string;
  timeZone: string;
  /** Half-open window [from, to) of the report. */
  from: Date;
  to: Date;
  /** Start of the month containing `from`. */
  monthFrom: Date;
  /** The generation time; only used to bound open-ended intervals, never rendered. */
  now: Date;
  caps: ReportCaps;
  state: SystemState;
  /** Runs started in [monthFrom, to). */
  runs: RunRecord[];
  /** Events created in [from, to). */
  events: AgentEvent[];
  /** Halt/resume and code pause/resume transitions before `to`, oldest first. */
  stateHistory: StateTransition[];
  sources: SourceRecord[];
  /** Current failure streaks from the source check log. */
  sourceStreaks: Array<{ sourceId: number; failingSince: Date; failures: number }>;
  posts: Availability<PostRecord[]>;
  verifications: Availability<VerificationRecord[]>;
  topics: Availability<TopicRecord[]>;
  queueLength: Availability<number>;
  sourceScans: Availability<number>;
  newSourceItems: Availability<number>;
  /** Search Console snapshots (monthly reports only; unavailable for daily ones). */
  search: Availability<SearchRaw>;
  /** True when the store returned so many rows that older ones may have been cut off. */
  runsTruncated: boolean;
  /** The agent runs in dry-run mode (the report then shows what would have been published). */
  dryRun?: boolean;
  eventsTruncated: boolean;
}

// ---- Daily report ---------------------------------------------------------

export interface AttentionItem {
  code: "halted" | "code_paused" | "monthly_cap" | "source_broken" | "repeated_rejection" | "injection_suspected" | "broken_draft_not_rejected";
  text: string;
}

export interface RoleSpend {
  role: RoleId;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costMicros: Micros;
}

export interface RunRow {
  id: string;
  startedAt: string;
  role: RoleId;
  model: string;
  status: RunStatus;
  durationMs: number | null;
  costMicros: Micros;
  dryRun: boolean;
  /** One-line, redacted, truncated outcome or error. */
  summary: string;
  /** Finished after the end of the report window (attributed by start time). */
  spansMidnight: boolean;
}

export interface PostRow {
  slug: string;
  language: "en" | "tr";
  type: string;
  status: "published" | "drafted";
  at: string;
}

export interface RejectionRow {
  at: string;
  topic: string;
  draftPath: string;
  attempt: number;
  reasons: string[];
}

export interface TopicRow {
  id: number;
  title: string;
  score: number;
  status: string;
}

export interface FailingSource {
  name: string;
  url: string;
  consecutiveFailures: number;
  /** Whole days since the last success, or null if there never was one. */
  daysSinceSuccess: number | null;
  /** Whole days since the current failure streak began (from the check log), if known. */
  daysFailing: number | null;
  /** ISO time of the first failed check of the current streak, if known. */
  failingSince: string | null;
  lastError: string | null;
}

export type SecurityCategory = "permission_denied" | "tree_violation" | "budget_stop" | "halt" | "code_pause" | "revert";

export interface SecurityEntry {
  at: string;
  category: SecurityCategory;
  role: RoleId | null;
  runId: string | null;
  severity: string;
  /** Redacted, truncated description of what was attempted or what happened. */
  what: string;
}

export interface DailyReport {
  date: string;
  timeZone: string;
  windowStart: string;
  windowEnd: string;
  /** 24 normally, 23 or 25 on a DST change. */
  dayLengthHours: number;
  status: {
    halted: { reason: string | null; since: string | null } | null;
    codeChangesPaused: { reason: string | null } | null;
  };
  attention: AttentionItem[];
  spend: {
    day: { spentMicros: Micros; capMicros: Micros; percent: number };
    month: { spentMicros: Micros; capMicros: Micros; percent: number };
    byRole: RoleSpend[];
  };
  runs: RunRow[];
  runCountsByStatus: Array<{ status: RunStatus; count: number }>;
  content: {
    posts: Availability<PostRow[]>;
    rejections: Availability<RejectionRow[]>;
    topics: Availability<TopicRow[]>;
    queueLength: Availability<number>;
    /** Content-pipeline bookkeeping from the audit log (selection, abandons, repair rounds, entity changes, ...). */
    pipeline: PipelineEventRow[];
    /** Dry run: drafts approved and not published ("would have published"). */
    wouldPublish: WouldPublishRow[];
    /** Whether the agent runs in dry-run mode (the section is always shown then). */
    dryRun: boolean;
  };
  sources: {
    registered: number;
    enabled: number;
    scans: Availability<number>;
    newItems: Availability<number>;
    failing: FailingSource[];
  };
  security: {
    counts: Record<SecurityCategory, number>;
    entries: SecurityEntry[];
    /** Role runs turned away because the system was halted (no run row exists for these). */
    refusedWhileHalted: number;
  };
  warnings: string[];
}

// ---- Monthly report -------------------------------------------------------

export interface MonthlyReport {
  month: string;
  timeZone: string;
  windowStart: string;
  windowEnd: string;
  spend: { spentMicros: Micros; capMicros: Micros; percent: number; byRole: RoleSpend[] };
  posts: Availability<{ published: Array<{ language: "en" | "tr"; count: number }>; drafted: number }>;
  verification: Availability<{ approved: number; rejected: number; rejectionRatePercent: number | null }>;
  runsByStatus: Array<{ status: RunStatus; count: number }>;
  totalRuns: number;
  failureReasons: Array<{ reason: string; count: number }>;
  haltedDays: string[];
  currentlyHalted: boolean;
  /** Search section; unavailable when no snapshot exists for the month. */
  search: Availability<SearchReport>;
  warnings: string[];
}
