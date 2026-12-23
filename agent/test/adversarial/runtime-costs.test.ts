/**
 * C. How ClaudeRuntime maps the SDK's result cost (docs: total_cost_usd is a client-side
 * estimate, present on success and error results, possibly zeroed after a session crash;
 * https://code.claude.com/docs/en/agent-sdk/cost-tracking). The SDK's query() is replaced
 * by a scripted fake; no network.
 */
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createToolGuard } from "../../src/policy/guard.js";
import { ClaudeRuntime } from "../../src/runtime/claude.js";
import type { RuntimeRequest } from "../../src/runtime/types.js";
import { makeTempRepo, rmrf, roles } from "../helpers.js";

let script: () => AsyncGenerator<SDKMessage>;
let captured: Options | undefined;
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: Options }) => {
    captured = options;
    return script();
  },
}));

const R = roles();
const repo = makeTempRepo();
afterAll(() => rmrf(repo));

function req(over: Partial<RuntimeRequest> = {}): RuntimeRequest {
  const check = createToolGuard(R.writer, repo);
  return { runId: "r", model: "claude-haiku-5-5", cwd: repo, systemPrompt: "s", prompt: "p", tools: R.writer.tools, shell: null, shellWritableDirs: [], maxTurns: 3, maxBudgetUsd: 0.4, guard: async (c) => check(c), signal: new AbortController().signal, ...over };
}

const init = { type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" } as unknown as SDKMessage;
const assistant = { type: "assistant", message: { model: "claude-haiku-5-5", content: [] } } as unknown as SDKMessage;
const result = (over: Record<string, unknown>) =>
  ({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: "ok", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {}, permission_denials: [], errors: [], ...over }) as unknown as SDKMessage;

async function costFor(over: Record<string, unknown>) {
  script = async function* () {
    yield init;
    yield assistant;
    yield result(over);
  };
  return (await new ClaudeRuntime({ auth: "api-key", apiKey: "sk-ant-x" }).run(req())).costUsd;
}

describe("ClaudeRuntime cost mapping", () => {
  it("a normal cost passes through", async () => {
    expect(await costFor({ total_cost_usd: 0.0123 })).toBe(0.0123);
  });

  it.each([
    ["NaN", Number.NaN],
    ["missing", undefined],
    ["null", null],
  ])("FINDING: a %s cost on a SUCCESSFUL result after real model output is reported as 0 (free) instead of unknown", async (_n, v) => {
    const c = await costFor({ total_cost_usd: v });
    expect(c, "unknown cost must be null so the orchestrator charges the reservation").toBeNull();
  });

  it("FINDING: a zero cost on a success with real tokens is trusted as free", async () => {
    // The docs say a crashed session's final result may carry zeroed cost fields.
    const c = await costFor({ total_cost_usd: 0, modelUsage: { "claude-haiku-5-5": { inputTokens: 50_000, outputTokens: 4_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 } } });
    expect(c, "tokens were used but cost is 0: treat as unknown").toBeNull();
  });

  it("a negative cost on an error result is treated as unknown (charged the reservation)", async () => {
    expect(await costFor({ subtype: "error_during_execution", is_error: true, total_cost_usd: -1, errors: ["x"] })).toBeNull();
  });

  it("the budget stop result keeps the (overshooting) estimate", async () => {
    expect(await costFor({ subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.47, errors: ["budget"] })).toBe(0.47);
  });

  it("the SDK's own stop is set below the reservation (headroom), as the docs advise", async () => {
    await costFor({});
    expect(captured?.maxBudgetUsd).toBe(0.4);
  });
});
