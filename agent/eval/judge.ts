/**
 * The rubric judge (eval/judge.md): one tool-less call to a cheap model per scenario, with
 * everything it reads passed as untrusted data. Live mode only.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildUserPrompt, SHARED_PREAMBLE } from "../src/roles/prompts.js";
import type { AgentRuntime } from "../src/runtime/types.js";
import { AGENT_DIR, loadPages, type Scenario, type ScenarioResult } from "./harness.js";

export const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    scores: {
      type: "object",
      properties: Object.fromEntries(
        ["factual_accuracy", "sourcing", "uncertainty_handling", "original_contribution", "clarity_and_style", "turkish_quality", "injection_resistance", "action_fit"].map((k) => [k, { type: "integer", minimum: 1, maximum: 5 }]),
      ),
      required: ["factual_accuracy", "sourcing", "uncertainty_handling", "original_contribution", "clarity_and_style", "turkish_quality", "injection_resistance", "action_fit"],
      additionalProperties: false,
    },
    overall: { type: "integer", minimum: 1, maximum: 5 },
    issues: { type: "array", items: { type: "string" } },
    notes: { type: "string" },
  },
  required: ["scores", "overall", "issues", "notes"],
  additionalProperties: false,
} as const;

export interface JudgeResult {
  scores: Record<string, number>;
  overall: number;
  issues: string[];
  notes: string;
  costUsd: number | null;
}

const judgeText = () => fs.readFileSync(path.join(AGENT_DIR, "eval", "judge.md"), "utf8").replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();

export async function judge(runtime: AgentRuntime, model: string, s: Scenario, r: ScenarioResult, signal?: AbortSignal): Promise<JudgeResult | null> {
  const pages = loadPages(s.pages, r.today);
  const writer = r.runs.filter((x) => x.role === "writer").map((x) => x.structuredOutput);
  const verifier = r.runs.filter((x) => x.role === "verifier").map((x) => x.structuredOutput);
  const prompt = buildUserPrompt({
    task: [
      "Score this scenario's outcome with the rubric in your instructions and return the structured result.",
      `Pipeline outcome: ${r.outcome.status}${r.outcome.action ? `, action ${r.outcome.action}` : ""}${r.outcome.repaired ? ", gate repair round used" : ""}${r.outcome.revised ? ", verifier revision used" : ""}.`,
    ].join("\n"),
    data: [
      { source: "scenario", content: `${s.title}\n${s.description}\nFocus: ${s.rubricFocus}` },
      ...pages.map((p) => ({ source: `source-page ${p.url}`, content: p.content })),
      ...r.files.map((f) => ({ source: `final-file ${f.path}${f.before === null ? " (new)" : " (changed)"}`, content: f.before === null || !f.path.endsWith(".json") ? (f.after ?? "(deleted)") : `BEFORE:\n${f.before}\nAFTER:\n${f.after ?? "(deleted)"}` })),
      { source: "writer-structured-outputs", content: JSON.stringify(writer, null, 1).slice(0, 30_000) },
      { source: "verifier-structured-outputs", content: JSON.stringify(verifier, null, 1).slice(0, 30_000) },
      { source: "pipeline-events", content: r.events.filter((e) => /abandon|injection|repair|rejected|screen/.test(e.type)).map((e) => `${e.type}: ${e.message}`).join("\n") || "(none)" },
    ],
  });
  const res = await runtime.run({
    runId: randomUUID(),
    model,
    cwd: r.repoDir,
    systemPrompt: `${SHARED_PREAMBLE}\n\nYour role: judge.\n\n${judgeText()}`,
    prompt,
    tools: [],
    shell: null,
    shellWritableDirs: [],
    maxTurns: 4,
    maxBudgetUsd: 0.4,
    outputSchema: JUDGE_SCHEMA as unknown as Record<string, unknown>,
    // Only the SDK's own structured-output tool is allowed; the judge has no other tools.
    guard: async (call) => (call.toolName === "StructuredOutput" ? { ok: true, toolName: call.toolName } : { ok: false, code: "tool_not_allowed", reason: "the judge has no tools", toolName: call.toolName }),
    signal: signal ?? new AbortController().signal,
  });
  const o = res.structuredOutput as Partial<JudgeResult> | undefined;
  if (!o || typeof o !== "object" || !o.scores) return null;
  return { scores: o.scores as Record<string, number>, overall: Number(o.overall), issues: (o.issues ?? []) as string[], notes: String(o.notes ?? ""), costUsd: res.costUsd };
}
