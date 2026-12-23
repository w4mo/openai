/**
 * FakeRuntime: a scripted stand-in for the SDK. Each step is a tool call (sent
 * through the real guard and executed only if allowed), a cost increment, an
 * unguarded side effect (simulating a write the tool layer did not see, e.g. by a
 * shell script), a runtime start-up effect (simulating files the Claude Code process
 * itself creates before the model acts), a crash, a hang until aborted, an API that
 * cannot be reached, or a final output. Costs are checked against maxBudgetUsd after
 * every step, like the SDK does.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { ToolDecision } from "../policy/guard.js";
import { ZERO_USAGE, type TokenUsage } from "../store/types.js";
import type { AgentRuntime, RuntimeRequest, RuntimeResult } from "./types.js";

export type FakeStep =
  | { kind: "tool"; toolName: string; input: Record<string, unknown> }
  | { kind: "cost"; usd: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheCreationTokens?: number; model?: string }
  | { kind: "sideEffect"; run: (cwd: string) => Promise<void> }
  /** Runs before the model is considered to have acted (start-up of the runtime process). */
  | { kind: "startup"; run: (cwd: string) => Promise<void> }
  | { kind: "crash"; error: string; transient?: boolean }
  /** The API was never reached: ends the run like the SDK does, with zero cost. */
  | { kind: "unreachable"; reason: "network" | "auth"; error?: string }
  | { kind: "hang" }
  | { kind: "output"; text?: string; structured?: unknown }
  /** A tool result as the runtime reports it (e.g. a WebFetch page), without executing anything. */
  | { kind: "toolResult"; toolName: string; input: Record<string, unknown>; output: string };

export type FakeScript = readonly FakeStep[] | ((req: RuntimeRequest, call: number) => readonly FakeStep[]);

export class FakeRuntime implements AgentRuntime {
  readonly requests: RuntimeRequest[] = [];
  readonly decisions: ToolDecision[] = [];

  constructor(private readonly script: FakeScript) {}

  async run(req: RuntimeRequest): Promise<RuntimeResult> {
    this.requests.push(req);
    const steps = typeof this.script === "function" ? this.script(req, this.requests.length - 1) : this.script;
    let cost = 0;
    const usage: TokenUsage = { ...ZERO_USAGE };
    let turns = 0;
    let text: string | null = null;
    let structured: unknown = undefined;
    let firstModelOutputAt: number | null = null;
    const acted = () => {
      firstModelOutputAt ??= Date.now();
    };
    const base = () => ({ usage, structuredOutput: undefined, errors: [] as string[], transient: false, authSource: "fake", apiContact: "made" as const, firstModelOutputAt });

    for (const step of steps) {
      if (req.signal.aborted) return { ...base(), status: "aborted", costUsd: cost, numTurns: turns, text };
      switch (step.kind) {
        case "tool": {
          acted();
          turns += 1;
          const decision = await req.guard({ toolName: step.toolName, input: step.input });
          this.decisions.push(decision);
          if (decision.ok) await this.execute(req.cwd, step.toolName, decision.updatedInput ?? step.input);
          break;
        }
        case "cost":
          acted();
          cost += step.usd;
          usage.inputTokens += step.inputTokens ?? 0;
          usage.outputTokens += step.outputTokens ?? 0;
          usage.cacheReadTokens += step.cacheReadTokens ?? 0;
          usage.cacheCreationTokens += step.cacheCreationTokens ?? 0;
          if (step.model) {
            const m = (usage.byModel ??= []).find((x) => x.model === step.model);
            const add = { inputTokens: step.inputTokens ?? 0, outputTokens: step.outputTokens ?? 0, cacheReadTokens: step.cacheReadTokens ?? 0, cacheCreationTokens: step.cacheCreationTokens ?? 0 };
            if (m) for (const k of Object.keys(add) as Array<keyof typeof add>) m[k] += add[k];
            else usage.byModel.push({ model: step.model, ...add });
          }
          if (cost >= req.maxBudgetUsd) {
            return { ...base(), status: "budget_exceeded", costUsd: cost, numTurns: turns, text, errors: ["max budget reached"] };
          }
          break;
        case "sideEffect":
          await step.run(req.cwd);
          break;
        case "startup":
          if (firstModelOutputAt !== null) throw new Error("FakeRuntime: a startup step must come before the model acts");
          await step.run(req.cwd);
          break;
        case "crash":
          return {
            ...base(),
            status: "error",
            costUsd: null,
            numTurns: turns,
            text,
            errors: [step.error],
            transient: step.transient ?? false,
            apiContact: "unknown",
          };
        case "unreachable":
          return {
            ...base(),
            status: "error",
            costUsd: 0,
            numTurns: 1,
            text: null,
            errors: [step.error ?? (step.reason === "network" ? "API Error: Can't reach the API server (EAI_AGAIN)" : "Invalid API key")],
            transient: step.reason === "network",
            apiContact: "none",
            noContactReason: step.reason,
          };
        case "hang":
          await new Promise<void>((resolve) => {
            if (req.signal.aborted) return resolve();
            req.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { ...base(), status: "aborted", costUsd: null, numTurns: turns, text, errors: ["aborted"], apiContact: "unknown" };
        case "toolResult":
          acted();
          req.onToolResult?.({ toolName: step.toolName, input: step.input, output: step.output });
          break;
        case "output":
          acted();
          text = step.text ?? null;
          structured = step.structured;
          break;
      }
    }
    return { ...base(), status: "success", costUsd: cost, numTurns: turns, text, structuredOutput: structured };
  }

  /** Minimal effects for the file tools so tests can observe what an allowed call did. */
  private async execute(cwd: string, toolName: string, input: Record<string, unknown>): Promise<void> {
    if ((toolName === "Write" || toolName === "Edit") && typeof input.file_path === "string") {
      const target = path.resolve(cwd, input.file_path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, String(input.content ?? input.new_string ?? ""));
    }
  }
}
