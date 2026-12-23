/** ClaudeRuntime wiring, with the SDK's query() replaced by a scripted fake. No network. */
import { AUDITOR_COMMANDS } from "../src/roles/registry.js";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRewritingGuard, createToolGuard } from "../src/policy/guard.js";
import { ClaudeRuntime } from "../src/runtime/claude.js";
import { RunContainment } from "../src/runtime/containment.js";
import { registerSecret } from "../src/util/redact.js";
import type { RuntimeRequest } from "../src/runtime/types.js";
import { makeTempRepo, roles } from "./helpers.js";

let captured: Options | undefined;
let script: (options: Options) => AsyncGenerator<SDKMessage>;

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { prompt: string; options: Options }) => {
    captured = options;
    return script(options);
  },
}));

const R = roles();
const repo = makeTempRepo();

function request(roleId: keyof typeof R, over: Partial<RuntimeRequest> = {}): RuntimeRequest {
  const role = R[roleId];
  const check = createToolGuard(role, repo);
  return {
    runId: "r1",
    model: role.model,
    cwd: repo,
    systemPrompt: "sys",
    prompt: "task",
    tools: role.tools,
    shell: role.shell,
    shellWritableDirs: role.shell ? ["web", "content"] : [],
    maxTurns: 5,
    maxBudgetUsd: 0.4,
    guard: async (c) => check(c),
    signal: new AbortController().signal,
    ...over,
  };
}

const init = { type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" } as unknown as SDKMessage;
const result = (over: Record<string, unknown>) =>
  ({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 2,
    result: "ok",
    total_cost_usd: 0.0123,
    usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    modelUsage: { "claude-haiku-5-5": { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 7, cacheCreationInputTokens: 3, costUSD: 0.0123 } },
    permission_denials: [],
    errors: [],
    ...over,
  }) as unknown as SDKMessage;

beforeEach(() => {
  captured = undefined;
});

describe("ClaudeRuntime options", () => {
  it("locks down a read-only role", async () => {
    script = async function* () {
      yield init;
      yield result({});
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "sk-ant-test" }).run(request("scout"));
    expect(out).toMatchObject({ status: "success", costUsd: 0.0123, numTurns: 2, text: "ok", authSource: "ANTHROPIC_API_KEY" });
    expect(out.usage).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 7,
      cacheCreationTokens: 3,
      // Per model as well, so each model's tokens are priced at its own rates.
      byModel: [{ model: "claude-haiku-5-5", inputTokens: 100, outputTokens: 50, cacheReadTokens: 7, cacheCreationTokens: 3, costUsd: 0.0123 }],
    });
    const o = captured!;
    expect(o.tools).toEqual(["Read", "Glob", "Grep", "WebFetch", "WebSearch"]);
    expect(o.disallowedTools).toEqual(expect.arrayContaining(["Bash", "Write", "Edit", "NotebookEdit", "Agent", "Task", "Read(**/.env)"]));
    expect(o.permissionMode).toBe("dontAsk");
    expect(o.settingSources).toEqual([]);
    expect(o.settingsDelivery).toBe("initialize");
    expect(o.strictMcpConfig).toBe(true);
    expect(o.mcpServers).toEqual({});
    expect(o.persistSession).toBe(false);
    expect(o.maxBudgetUsd).toBe(0.4);
    expect(o.maxTurns).toBe(5);
    expect(o.cwd).toBe(repo);
    expect(o.sandbox).toBeUndefined();
    expect(o.hooks?.PreToolUse?.[0]).toMatchObject({ onFailure: "block" });
    expect(o.hooks?.PreToolUse?.[0]?.matcher).toBeUndefined();
    expect(o.env).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant-test" });
    // No shell, no subprocesses to scrub: the scrub (which makes Claude Code create stub
    // files in the working directory on Linux) stays off for roles without Bash.
    expect(o.env).not.toHaveProperty("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB");
    expect(o.env).not.toHaveProperty("DATABASE_URL");
  });

  // No role has a shell since task 5.2; the sandbox code stays for any future shell role, so it is
  // tested with the auditor definition plus the former shell allowlist.
  const SHELL = { tools: [...R.auditor.tools, "Bash" as const], shell: [...AUDITOR_COMMANDS], shellWritableDirs: ["web", "content"] };
  it("sandboxes a shell role, failing closed", async () => {
    script = async function* () {
      yield result({});
    };
    await new ClaudeRuntime({ auth: "local-login", apiKey: undefined }).run(request("auditor", SHELL));
    expect(captured!.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: [`${repo}/web`, `${repo}/content`] },
    });
    expect(captured!.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(captured!.env).toMatchObject({ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" });
  });

  it("denies the shell sandbox reads of the given paths (deploy key directory)", async () => {
    script = async function* () {
      yield result({});
    };
    await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("auditor", { ...SHELL, shellDenyRead: ["/home/agent/.ssh"] }));
    // The deploy key directory, plus every secret-read pattern under the clone (finding 5).
    expect(captured!.sandbox).toMatchObject({ filesystem: { denyRead: expect.arrayContaining(["/home/agent/.ssh", `${repo}/**/.env`, `${repo}/.env`]) } });
  });

  it("the PreToolUse hook and canUseTool both apply the guard", async () => {
    const decisions: unknown[] = [];
    script = async function* (options) {
      const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
      const signal = new AbortController().signal;
      const base = { session_id: "s", transcript_path: "t", cwd: repo, hook_event_name: "PreToolUse" as const, tool_use_id: "u" };
      decisions.push(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "agent/src/cli.ts", content: "x" } }, "u", { signal }));
      decisions.push(await hook({ ...base, tool_name: "Write", tool_input: { file_path: "content/posts/en/a.mdx", content: "x" } }, "u", { signal }));
      decisions.push(await options.canUseTool!("Bash", { command: "cat .env" }, { signal, toolUseID: "u" } as never));
      yield result({});
    };
    await new ClaudeRuntime({ auth: "api-key", apiKey: "k-123456789" }).run(request("writer"));
    expect(decisions[0]).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(decisions[1]).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
    expect(decisions[2]).toMatchObject({ behavior: "deny" });
  });

  it("passes the output schema and returns structured output", async () => {
    script = async function* () {
      yield result({ structured_output: { candidates: [] } });
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout", { outputSchema: { type: "object" } }));
    expect(captured!.outputFormat).toEqual({ type: "json_schema", schema: { type: "object" } });
    expect(out.structuredOutput).toEqual({ candidates: [] });
  });
});

describe("ClaudeRuntime results", () => {
  it("maps the budget stop and keeps its cost", async () => {
    script = async function* () {
      yield result({ subtype: "error_max_budget_usd", total_cost_usd: 0.45, errors: ["budget"] });
      throw new Error("query ended with error");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out).toMatchObject({ status: "budget_exceeded", costUsd: 0.45, transient: false });
  });

  it("flags overload errors as transient and redacts secrets", async () => {
    script = async function* () {
      yield result({ subtype: "error_during_execution", is_error: true, api_error_status: 529, total_cost_usd: 0, errors: ["overloaded sk-ant-api03-ABCDEFGHIJKLMNOP"] });
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out).toMatchObject({ status: "error", transient: true, costUsd: null });
    expect(out.errors.join()).not.toContain("ABCDEFGHIJKLMNOP");
  });

  it("reports an unknown cost when the process dies without a result", async () => {
    script = async function* () {
      yield init;
      throw new Error("Claude Code process exited with code 1");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out).toMatchObject({ status: "error", costUsd: null });
    expect(out.errors[0]).toContain("exited with code 1");
  });
});

describe("ClaudeRuntime: was the API ever reached?", () => {
  const synthetic = (error: string, text: string) =>
    ({ type: "assistant", error, message: { model: "<synthetic>", content: [{ type: "text", text }] } }) as unknown as SDKMessage;
  const retry = (status: number | null) => ({ type: "system", subtype: "api_retry", error_status: status, error: "server_error" }) as unknown as SDKMessage;
  const errorResult = (text: string) =>
    result({
      subtype: "success",
      is_error: true,
      result: text,
      total_cost_usd: 0,
      num_turns: 1,
      modelUsage: {},
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });

  it("DNS failure after connection-level retries (as seen in the container): no contact, zero cost, transient", async () => {
    const text = "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)";
    script = async function* () {
      yield init;
      yield retry(null);
      yield retry(null);
      yield synthetic("server_error", text);
      yield errorResult(text);
      throw new Error(`Claude Code returned an error result: ${text}`);
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("auditor"));
    expect(out).toMatchObject({ status: "error", costUsd: 0, apiContact: "none", noContactReason: "network", transient: true, firstModelOutputAt: null });
  });

  it("invalid API key (as seen on macOS): no contact, zero cost, not transient", async () => {
    script = async function* () {
      yield init;
      yield synthetic("authentication_failed", "Invalid API key · Fix external API key");
      yield errorResult("Invalid API key · Fix external API key");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out).toMatchObject({ costUsd: 0, apiContact: "none", noContactReason: "auth", transient: false });
  });

  it("a real model response means contact was made, whatever the error", async () => {
    script = async function* () {
      yield init;
      yield { type: "assistant", message: { model: "claude-haiku-5-5", content: [] } } as unknown as SDKMessage;
      yield errorResult("API Error: Connection error.");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out.apiContact).toBe("made");
    expect(out.costUsd).toBeNull();
    expect(out.firstModelOutputAt).not.toBeNull();
  });

  it("an HTTP error status (overload) is not proof of no contact", async () => {
    script = async function* () {
      yield retry(529);
      yield errorResult("API Error: Connection error.");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out.apiContact).toBe("unknown");
    expect(out.costUsd).toBeNull();
  });

  it("a process that dies before its init message never sent a request", async () => {
    script = async function* () {
      yield* [];
      throw new Error("spawn claude ENOENT");
    };
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout"));
    expect(out).toMatchObject({ apiContact: "none", costUsd: 0 });
  });
});

describe("ClaudeRuntime: search rewriting and output scanning (adversarial findings 3 and 4)", () => {
  it("passes the guard's rewritten input to the SDK as updatedInput, and redacts registered secrets in tool results and the final text", async () => {
    const canary = `CANARYVALUE${Math.random().toString(36).slice(2, 12)}`;
    registerSecret(canary);
    const outputs: unknown[] = [];
    const redacted: string[] = [];
    script = async function* (options) {
      const signal = new AbortController().signal;
      const base = { session_id: "s", transcript_path: "t", cwd: repo, tool_use_id: "u" };
      outputs.push(await options.hooks!.PreToolUse![0]!.hooks[0]!({ ...base, hook_event_name: "PreToolUse", tool_name: "Grep", tool_input: { pattern: "x", path: "content" } }, "u", { signal }));
      outputs.push(await options.hooks!.PostToolUse![0]!.hooks[0]!({ ...base, hook_event_name: "PostToolUse", tool_name: "Grep", tool_input: {}, tool_response: { content: `token ${canary}` } }, "u", { signal }));
      outputs.push(await options.hooks!.PostToolUse![0]!.hooks[0]!({ ...base, hook_event_name: "PostToolUse", tool_name: "Grep", tool_input: {}, tool_response: { content: "harmless" } }, "u", { signal }));
      yield result({ result: `final ${canary}` });
    };
    const guard = createRewritingGuard(R.verifier, repo);
    const out = await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("verifier", { guard: async (c) => guard(c), onOutputRedacted: (t) => void redacted.push(t) }));
    expect(outputs[0]).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow", updatedInput: { pattern: "x", path: "content", glob: expect.stringContaining("!**/") } } });
    expect(JSON.stringify(outputs[1])).not.toContain(canary);
    expect(outputs[1]).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { content: "token ***" } } });
    expect(outputs[2]).toEqual({});
    expect(redacted).toEqual(["Grep"]);
    expect(out.text).toBe("final ***");
  });

  it("spawns Claude Code through the run's containment, tagged with its marker", async () => {
    script = async function* () {
      yield result({});
    };
    const containment = new RunContainment();
    await new ClaudeRuntime({ auth: "api-key", apiKey: "k" }).run(request("scout", { containment }));
    expect(captured!.spawnClaudeCodeProcess).toBeTypeOf("function");
    expect(captured!.env).toMatchObject({ AGENT_RUN_SCOPE: containment.marker });
    await containment.terminate();
  });
});
