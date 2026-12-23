/**
 * ClaudeRuntime: runs one headless Claude Agent SDK query with a role's limits.
 *
 * Per the SDK permission docs (code.claude.com/docs/en/agent-sdk/permissions), checks
 * run in this order: hooks, deny rules, ask rules, permission mode, allow rules,
 * canUseTool. So the guard is installed as a PreToolUse hook with no matcher (it
 * sees every call, including ones an allow rule or mode would approve) and
 * onFailure "block" (a crashing guard denies instead of failing open). The same
 * guard is also the canUseTool callback. On top of that:
 * - `tools` limits which built-in tools exist at all; risky tools the role lacks are
 *   also listed by bare name in `disallowedTools`, which removes them;
 * - permissionMode "dontAsk" turns anything not approved by the hook into a denial;
 * - settingSources [] and strictMcpConfig ignore any settings, hooks, CLAUDE.md or
 *   MCP servers found in the repository the agent is working on;
 * - the subprocess gets a minimal environment (no DATABASE_URL), with
 *   CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 so shell commands do not see the API key;
 * - roles with a shell get the SDK's OS sandbox (see sandboxFor below), failing closed
 *   if the sandbox is unavailable;
 * - a PreToolUse allow may carry `updatedInput` (docs: agent-sdk/hooks, "Modify tool
 *   input": updatedInput inside hookSpecificOutput, paired with permissionDecision
 *   "allow"); the guard uses it to add the secret exclusions to every Grep;
 * - a PostToolUse hook scans every tool result for registered secrets and replaces it
 *   with a redacted copy via `updatedToolOutput` (docs: agent-sdk/hooks, Outputs: "To
 *   replace the tool's output before Claude sees it, set updatedToolOutput, which works for
 *   built-in and MCP tools"); the final text and structured output are redacted too;
 * - the Claude Code process is spawned through the run's containment (own process group,
 *   per-run environment marker) so the orchestrator can kill everything the run started.
 */
import fs from "node:fs";
import path from "node:path";
import {
  query,
  type HookCallback,
  type Options,
  type PostToolUseHookInput,
  type PreToolUseHookInput,
  type SDKResultMessage,
  type SandboxSettings,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { SECRET_READ_DENY } from "../policy/paths.js";
import { containsRegisteredSecret, errorMessage, redact, redactDeep } from "../util/redact.js";
import { ZERO_USAGE, type TokenUsage } from "../store/types.js";
import type { AgentConfig } from "../config/env.js";
import type { AgentRuntime, RuntimeRequest, RuntimeResult, RuntimeStatus } from "./types.js";

/** Built-in tools that can change state or spawn work, removed unless the role has them. */
const RISKY_TOOLS = ["Bash", "Write", "Edit", "NotebookEdit", "Agent", "Task", "Monitor", "Skill", "WebFetch", "WebSearch"];

/** Declarative read denials, in addition to the guard (Read rules also cover Grep and Glob). */
const SECRET_READ_RULES = ["Read(**/.env)", "Read(**/.env.*)", "Read(**/.npmrc)", "Read(**/*.pem)", "Read(**/.git/**)"];

const PASSTHROUGH_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TZ"];

const TRANSIENT_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);
const TRANSIENT_TEXT = /overloaded|rate.?limit|timed? ?out|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket hang up|network/i;

/** Connection-level failures: the request never got an HTTP response. */
export const NO_CONTACT_NETWORK = /can'?t reach the api|connection error|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|getaddrinfo|socket hang up|fetch failed|unable to connect/i;
/** Authentication failures: the API refused the credential before any model work. */
export const NO_CONTACT_AUTH = /invalid api key|invalid x-api-key|authentication_error|authentication failed|not logged in|please run \/login|oauth token (has )?expired/i;

/** Marks the SDK's own error messages that are presented as assistant messages. */
const SYNTHETIC_MODEL = "<synthetic>";

/**
 * Builds the subprocess environment. The credential scrub is only switched on for roles
 * that have a shell: those are the only ones that start subprocesses which could read
 * it. On Linux the scrub also makes Claude Code create placeholder files in the working
 * directory (see tree/runtime-artifacts.ts), so roles without a shell do not pay for it.
 */
export function buildSdkEnv(
  config: Pick<AgentConfig, "auth" | "apiKey">,
  source: NodeJS.ProcessEnv = process.env,
  opts: { scrub?: boolean } = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV) {
    const v = source[key];
    if (v !== undefined) env[key] = v;
  }
  if (config.auth === "api-key" && config.apiKey) env.ANTHROPIC_API_KEY = config.apiKey;
  if (opts.scrub !== false) env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = "1";
  Object.assign(env, {
    CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_AGENT_SDK_CLIENT_APP: "model-ledger-agent/0.1",
  });
  return env;
}

/** A token count from the SDK, or 0 when it is not a non-negative finite number. */
const tok = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

function sumUsage(result: SDKResultMessage): TokenUsage {
  const models = Object.values(result.modelUsage ?? {});
  if (models.length === 0) {
    return {
      inputTokens: tok(result.usage?.input_tokens),
      outputTokens: tok(result.usage?.output_tokens),
      cacheReadTokens: tok(result.usage?.cache_read_input_tokens),
      cacheCreationTokens: tok(result.usage?.cache_creation_input_tokens),
    };
  }
  const total = models.reduce<TokenUsage>(
    (acc, m) => ({
      inputTokens: acc.inputTokens + tok(m.inputTokens),
      outputTokens: acc.outputTokens + tok(m.outputTokens),
      cacheReadTokens: acc.cacheReadTokens + tok(m.cacheReadInputTokens),
      cacheCreationTokens: acc.cacheCreationTokens + tok(m.cacheCreationInputTokens),
    }),
    { ...ZERO_USAGE },
  );
  // Per model, so each model's tokens are priced at that model's rates (the main model and
  // the helper models, e.g. the small model WebFetch runs pages through).
  total.byModel = Object.entries(result.modelUsage ?? {}).map(([key, m]) => ({
    model: typeof m.canonicalModel === "string" && m.canonicalModel ? m.canonicalModel : key,
    inputTokens: tok(m.inputTokens),
    outputTokens: tok(m.outputTokens),
    cacheReadTokens: tok(m.cacheReadInputTokens),
    cacheCreationTokens: tok(m.cacheCreationInputTokens),
    ...(m.cacheCreationEphemeral1hInputTokens !== undefined ? { cacheWrite1hTokens: tok(m.cacheCreationEphemeral1hInputTokens) } : {}),
    ...(typeof m.costUSD === "number" && Number.isFinite(m.costUSD) && m.costUSD >= 0 ? { costUsd: m.costUSD } : {}),
  }));
  return total;
}

const totalTokens = (u: TokenUsage): number => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;

/**
 * The cost to report, given the SDK's total_cost_usd (a client-side estimate per the
 * cost-tracking docs, which may be missing or zeroed after a crash). Only a finite positive
 * number is taken as is. Zero is accepted only when no tokens were used and the run either
 * succeeded or provably never reached the API; NaN, missing, null, negative, infinite, or
 * zero with tokens used, are unknown (null): the orchestrator then charges the reservation.
 */
export function reportedCost(raw: unknown, usage: TokenUsage, status: RuntimeStatus, apiContact: RuntimeResult["apiContact"]): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (apiContact === "none") return 0;
  if (raw === 0 && totalTokens(usage) === 0 && status === "success") return 0;
  return null;
}

/**
 * The OS sandbox for a shell role (docs: code.claude.com/docs/en/sandbox-reference and
 * settings-reference, "sandbox.filesystem"):
 *  - writes: the working directory is writable by default and `denyWrite` blocks "paths
 *    inside a directory that is otherwise writable", so every top-level entry of the clone
 *    other than the role's directories is listed in denyWrite (.git, agent/, deploy/, root
 *    files...). On Linux an entry for a path that does not exist has no effect, so a NEW
 *    top-level file stays creatable: the post-run tree check catches and removes it;
 *  - reads: every secret-read pattern under the clone, plus the given directories (deploy
 *    key), in denyRead ("Any other wildcard works only after the first directory name of
 *    the entry's full path" on Linux, which holds for <clone>/**\/.env);
 *  - network: no allowed domains and strictAllowlist (hosts outside the allowlist are
 *    denied instead of prompting; with permissionMode dontAsk they are blocked anyway).
 */
export function sandboxFor(req: Pick<RuntimeRequest, "cwd" | "shellWritableDirs" | "shellDenyRead">): SandboxSettings {
  const writable = new Set(req.shellWritableDirs);
  let entries: string[];
  try {
    entries = fs.readdirSync(req.cwd);
  } catch {
    entries = [];
  }
  const denyWrite = entries.filter((e) => !writable.has(e)).map((e) => path.join(req.cwd, e));
  for (const d of req.shellWritableDirs) denyWrite.push(path.join(req.cwd, d, ".git"), path.join(req.cwd, d, ".env"));
  const denyRead = [...(req.shellDenyRead ?? [])];
  for (const p of SECRET_READ_DENY) {
    denyRead.push(path.join(req.cwd, p));
    if (p.startsWith("**/")) denyRead.push(path.join(req.cwd, p.slice(3)));
  }
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    filesystem: {
      allowWrite: req.shellWritableDirs.map((d) => path.join(req.cwd, d)),
      denyWrite: [...new Set(denyWrite)],
      denyRead: [...new Set(denyRead)],
    },
    network: { allowedDomains: [], strictAllowlist: true },
  } as SandboxSettings;
}

function statusOf(result: SDKResultMessage): RuntimeStatus {
  switch (result.subtype) {
    case "success":
      return result.is_error ? "error" : "success";
    case "error_max_budget_usd":
      return "budget_exceeded";
    case "error_max_turns":
      return "max_turns";
    default:
      return "error";
  }
}

export class ClaudeRuntime implements AgentRuntime {
  constructor(private readonly config: Pick<AgentConfig, "auth" | "apiKey">) {}

  async run(req: RuntimeRequest): Promise<RuntimeResult> {
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    req.signal.addEventListener("abort", onAbort, { once: true });

    const guardHook: HookCallback = async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      const pre = input as PreToolUseHookInput;
      const toolInput = (pre.tool_input && typeof pre.tool_input === "object" ? pre.tool_input : {}) as Record<string, unknown>;
      const decision = await req.guard({ toolName: pre.tool_name, input: toolInput });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: decision.ok ? "allow" : "deny",
          permissionDecisionReason: decision.ok ? "allowed by role policy" : `Denied by policy: ${decision.reason}`,
          // updatedInput replaces the whole input (docs: hooks, "Tool blocked unexpectedly"),
          // so the guard returns the complete rewritten object.
          ...(decision.ok && decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
        },
      };
    };

    // Second layer behind the read policy: nothing a tool returns reaches the model with a
    // registered secret in it.
    const outputHook: HookCallback = async (input) => {
      if (input.hook_event_name !== "PostToolUse") return {};
      const post = input as PostToolUseHookInput;
      let text: string;
      try {
        text = typeof post.tool_response === "string" ? post.tool_response : JSON.stringify(post.tool_response ?? null);
      } catch {
        text = String(post.tool_response);
      }
      const clean = !containsRegisteredSecret(text) && redact(text) === text;
      try {
        req.onToolResult?.({ toolName: post.tool_name, input: post.tool_input, output: clean ? text : redact(text) });
      } catch {
        // Recording is best effort; it never changes what the model sees.
      }
      if (clean) return {};
      req.onOutputRedacted?.(post.tool_name);
      return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: redactDeep(post.tool_response) } };
    };

    const stderrTail: string[] = [];
    const options: Options = {
      cwd: req.cwd,
      model: req.model,
      systemPrompt: req.systemPrompt,
      tools: [...req.tools],
      disallowedTools: [...RISKY_TOOLS.filter((t) => !(req.tools as readonly string[]).includes(t)), ...SECRET_READ_RULES],
      permissionMode: "dontAsk",
      hooks: {
        PreToolUse: [{ hooks: [guardHook], onFailure: "block", timeout: 30 }],
        PostToolUse: [{ hooks: [outputHook], timeout: 30 }],
      },
      canUseTool: async (toolName, input) => {
        const d = await req.guard({ toolName, input });
        return d.ok ? { behavior: "allow", updatedInput: d.updatedInput ?? input } : { behavior: "deny", message: `Denied by policy: ${d.reason}` };
      },
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      persistSession: false,
      maxTurns: req.maxTurns,
      maxBudgetUsd: req.maxBudgetUsd,
      abortController: abort,
      env: { ...buildSdkEnv(this.config, process.env, { scrub: req.shell !== null }), ...(req.containment?.env() ?? {}) },
      stderr: (data) => {
        stderrTail.push(redact(data));
        if (stderrTail.length > 20) stderrTail.shift();
      },
      ...(req.containment ? { spawnClaudeCodeProcess: (o: SpawnOptions) => req.containment!.spawn(o) as unknown as SpawnedProcess } : {}),
      ...(req.outputSchema ? { outputFormat: { type: "json_schema" as const, schema: req.outputSchema } } : {}),
      // On Linux the env scrub turns off the sandbox's default hidden-credentials list (docs:
      // sandbox-reference, "Credentials hidden by default"), so the deploy key directory and
      // every secret pattern are denied explicitly (sandboxFor).
      ...(req.shell ? { sandbox: sandboxFor(req) } : {}),
      // Settings and the sandbox config go to Claude Code over stdin, not on its command line
      // where other users of the machine can read them (SDK Options.settingsDelivery; needs
      // Claude Code 2.1.327+, the bundled CLI is newer).
      settingsDelivery: "initialize",
    };

    let result: SDKResultMessage | null = null;
    let authSource: string | null = null;
    let thrown: unknown = null;
    let sawInit = false;
    let firstModelOutputAt: number | null = null;
    const syntheticErrors: string[] = [];
    const retryStatuses: Array<number | null> = [];
    try {
      for await (const message of query({ prompt: req.prompt, options })) {
        if (message.type === "system" && message.subtype === "init") {
          sawInit = true;
          authSource = message.apiKeySource;
        }
        if (message.type === "system" && message.subtype === "api_retry") retryStatuses.push(message.error_status);
        if (message.type === "assistant") {
          if (message.message?.model === SYNTHETIC_MODEL) syntheticErrors.push(String(message.error ?? "unknown"));
          else firstModelOutputAt ??= Date.now();
        }
        if (message.type === "result") result = message;
      }
    } catch (e) {
      // A single-shot query throws after yielding an error result; keep the result if we have one.
      thrown = e;
    } finally {
      req.signal.removeEventListener("abort", onAbort);
    }

    if (result) {
      const status = statusOf(result);
      const errors = "errors" in result ? result.errors.map(redact) : [];
      if (status !== "success" && result.subtype === "success" && result.result) errors.push(redact(result.result));
      if (status !== "success" && thrown) errors.push(errorMessage(thrown));
      const apiStatus = "api_error_status" in result ? result.api_error_status : null;
      const usage = sumUsage(result);
      const rawCost: unknown = result.total_cost_usd;
      const contact = classifyContact({
        status,
        costUsd: typeof rawCost === "number" && Number.isFinite(rawCost) ? rawCost : 0,
        usage,
        firstModelOutputAt,
        syntheticErrors,
        retryStatuses,
        apiStatus: typeof apiStatus === "number" ? apiStatus : null,
        errors,
      });
      return {
        status,
        costUsd: reportedCost(rawCost, usage, status, contact.apiContact),
        usage,
        numTurns: Number.isSafeInteger(result.num_turns) ? result.num_turns : 0,
        text: result.subtype === "success" && typeof result.result === "string" ? redact(result.result) : null,
        structuredOutput: result.subtype === "success" ? redactDeep(result.structured_output) : undefined,
        errors,
        transient:
          status === "error" &&
          contact.noContactReason !== "auth" &&
          ((typeof apiStatus === "number" && TRANSIENT_STATUS.has(apiStatus)) ||
            errors.some((e) => TRANSIENT_TEXT.test(e)) ||
            contact.noContactReason === "network"),
        authSource,
        ...contact,
        firstModelOutputAt,
      };
    }

    const errors = [thrown ? errorMessage(thrown) : "the SDK ended without a result", ...stderrTail.slice(-5)];
    // A process that failed before its init message never sent a request.
    const neverStarted = !sawInit && !req.signal.aborted && firstModelOutputAt === null;
    return {
      status: req.signal.aborted ? "aborted" : "error",
      costUsd: neverStarted ? 0 : null,
      usage: { ...ZERO_USAGE },
      numTurns: 0,
      text: null,
      structuredOutput: undefined,
      errors,
      transient: !req.signal.aborted && errors.some((e) => TRANSIENT_TEXT.test(e)),
      authSource,
      apiContact: neverStarted ? "none" : "unknown",
      firstModelOutputAt,
    };
  }
}

/**
 * Decides whether a finished run provably never reached the model: it failed, no real
 * (non-synthetic) assistant message arrived, the SDK reports zero cost and zero tokens,
 * and the failure is a connection/DNS or authentication error. Anything else is "made"
 * (a model response arrived) or "unknown".
 */
export function classifyContact(r: {
  status: RuntimeStatus;
  costUsd: number;
  usage: TokenUsage;
  firstModelOutputAt: number | null;
  syntheticErrors: readonly string[];
  retryStatuses: ReadonlyArray<number | null>;
  apiStatus: number | null;
  errors: readonly string[];
}): Pick<RuntimeResult, "apiContact" | "noContactReason"> {
  if (r.firstModelOutputAt !== null) return { apiContact: "made" };
  const tokens = r.usage.inputTokens + r.usage.outputTokens + r.usage.cacheReadTokens + r.usage.cacheCreationTokens;
  if (r.status === "success" || r.costUsd > 0 || tokens > 0) return { apiContact: "unknown" };
  const text = r.errors.join("\n");
  const auth = r.syntheticErrors.includes("authentication_failed") || r.apiStatus === 401 || NO_CONTACT_AUTH.test(text);
  if (auth) return { apiContact: "none", noContactReason: "auth" };
  const onlyConnectionRetries = r.retryStatuses.length > 0 && r.retryStatuses.every((s) => s === null);
  const network = NO_CONTACT_NETWORK.test(text) && (r.retryStatuses.length === 0 || onlyConnectionRetries) && r.apiStatus === null;
  if (network) return { apiContact: "none", noContactReason: "network" };
  return { apiContact: "unknown" };
}
