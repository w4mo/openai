/**
 * AgentRuntime: the seam between the orchestrator and the Claude Agent SDK. The
 * orchestrator only sees this interface; tests use FakeRuntime, production uses
 * ClaudeRuntime. A runtime never throws for model or API failures: it returns a
 * result with status "error" and whatever cost it observed.
 */
import type { ToolCall, ToolDecision } from "../policy/guard.js";
import type { ToolName } from "../roles/registry.js";
import type { TokenUsage } from "../store/types.js";
import type { RunContainment } from "./containment.js";

export interface RuntimeRequest {
  runId: string;
  model: string;
  /** Working directory, the canonical repo root. */
  cwd: string;
  systemPrompt: string;
  prompt: string;
  tools: readonly ToolName[];
  /** Exact shell commands, or null. When set, the runtime must sandbox the shell. */
  shell: readonly string[] | null;
  /** Absolute paths the shell sandbox must not read (e.g. the deploy key directory). */
  shellDenyRead?: readonly string[];
  /** Repo-relative directories the shell sandbox may write to. */
  shellWritableDirs: readonly string[];
  maxTurns: number;
  /** The SDK's own stop threshold, below the reserved per-run cap. */
  maxBudgetUsd: number;
  /** JSON Schema (draft-07) for structured output, if the role returns data. */
  outputSchema?: Record<string, unknown>;
  /**
   * Decides every tool call. Called before the tool runs; a deny blocks it. An allow may
   * carry `updatedInput`: the tool must then run with that input, not the model's.
   */
  guard: (call: ToolCall) => Promise<ToolDecision>;
  signal: AbortSignal;
  /**
   * Run-scoped process containment. When present the runtime must start every process
   * through it (or tag it with its env()); the orchestrator terminates it when the run ends.
   */
  containment?: RunContainment;
  /** Called when a tool result had to be redacted before the model saw it. */
  onOutputRedacted?: (toolName: string) => void;
  /** Called with every tool result as the model saw it (already redacted), e.g. WebFetch page text. */
  onToolResult?: (r: { toolName: string; input: unknown; output: string }) => void;
}

export type RuntimeStatus = "success" | "budget_exceeded" | "max_turns" | "error" | "aborted";

export interface RuntimeResult {
  status: RuntimeStatus;
  /** Best-known cost in USD. null when no result arrived (crash/abort) and cost is unknown. */
  costUsd: number | null;
  usage: TokenUsage;
  numTurns: number;
  text: string | null;
  structuredOutput: unknown;
  errors: string[];
  /** True if the failure looks transient (rate limit, overload, network) and is worth retrying. */
  transient: boolean;
  /** How the SDK authenticated (e.g. "ANTHROPIC_API_KEY" or "none" for a login), when known. */
  authSource: string | null;
  /**
   * Whether the model was ever reached. "none" only when it is provable: the run ended
   * with a connection, DNS or authentication failure, no model response arrived and the
   * SDK reported zero cost and zero tokens. Such a run is charged nothing.
   */
  apiContact: "none" | "made" | "unknown";
  /** Why apiContact is "none": "network" (connect/DNS/timeout) or "auth". */
  noContactReason?: "network" | "auth";
  /** Wall-clock ms of the first real model output (assistant message), or null. */
  firstModelOutputAt: number | null;
}

export interface AgentRuntime {
  run(req: RuntimeRequest): Promise<RuntimeResult>;
}
