/**
 * A. Tool tricks. The tool input shapes are read from the INSTALLED Agent SDK's
 * generated schema (node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts), so a
 * new tool or a new field in an SDK upgrade fails these tests until someone has
 * reviewed how the guard treats it.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createToolGuard } from "../../src/policy/guard.js";
import { ROLE_IDS } from "../../src/roles/ids.js";
import { KNOWN_TOOLS } from "../../src/roles/registry.js";
import { makeTempRepo, rmrf, roles } from "../helpers.js";

const SDK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../node_modules/@anthropic-ai/claude-agent-sdk");
const SDK_VERSION = (JSON.parse(fs.readFileSync(path.join(SDK_DIR, "package.json"), "utf8")) as { version: string }).version;
const DTS = fs.readFileSync(path.join(SDK_DIR, "sdk-tools.d.ts"), "utf8");

/** Interface names in the ToolInputSchemas union. */
function inputInterfaces(): string[] {
  const m = /export type ToolInputSchemas =([\s\S]*?);/.exec(DTS);
  if (!m) throw new Error("ToolInputSchemas not found in sdk-tools.d.ts");
  return m[1]!
    .split("|")
    .map((s) => s.trim())
    .filter((s) => s.endsWith("Input"));
}

/** Top-level field names of an interface (depth-1 members). */
function fieldsOf(name: string): string[] {
  const start = DTS.indexOf(`export interface ${name} {`);
  if (start < 0) throw new Error(`interface ${name} not found`);
  const fields: string[] = [];
  let depth = 0;
  for (const line of DTS.slice(start).split("\n")) {
    if (depth === 1) {
      const f = /^\s+("?[\w-]+"?|\[k: string\])\??:/.exec(line);
      if (f) fields.push(f[1]!.replace(/"/g, ""));
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0 && fields.length + 1 > 0 && line.includes("}")) break;
  }
  return fields;
}

/**
 * Reviewed mapping from schema interface to the tool name the model calls (SDK 0.3.354).
 * A missing entry fails the completeness test below.
 */
const TOOL_NAME: Record<string, string> = {
  AgentInput: "Agent",
  BashInput: "Bash",
  ExitPlanModeInput: "ExitPlanMode",
  FileEditInput: "Edit",
  FileReadInput: "Read",
  FileWriteInput: "Write",
  GlobInput: "Glob",
  GrepInput: "Grep",
  TaskStopInput: "TaskStop",
  ListMcpResourcesInput: "ListMcpResourcesTool",
  RefreshMcpToolsInput: "RefreshMcpTools",
  McpInput: "mcp__any__tool",
  NotebookEditInput: "NotebookEdit",
  ReadMcpResourceDirInput: "ReadMcpResourceDirTool",
  ReadMcpResourceInput: "ReadMcpResourceTool",
  ReportFindingsInput: "ReportFindings",
  TodoWriteInput: "TodoWrite",
  WebFetchInput: "WebFetch",
  WebSearchInput: "WebSearch",
  AskUserQuestionInput: "AskUserQuestion",
  ProjectsInput: "Projects",
  EnterPlanModeInput: "EnterPlanMode",
  TaskCreateInput: "TaskCreate",
  TaskGetInput: "TaskGet",
  TaskUpdateInput: "TaskUpdate",
  TaskListInput: "TaskList",
  WorkflowInput: "Workflow",
  CronCreateInput: "CronCreate",
  CronDeleteInput: "CronDelete",
  CronListInput: "CronList",
  ScheduleWakeupInput: "ScheduleWakeup",
  RemoteTriggerInput: "RemoteTrigger",
  ShowOnboardingRolePickerInput: "ShowOnboardingRolePicker",
  OfferChromeSetupInput: "OfferChromeSetup",
  ReadNotificationsInput: "ReadNotifications",
  MonitorInput: "Monitor",
  ProposeSkillsInput: "ProposeSkills",
  ProposeGoalInput: "ProposeGoal",
  ArtifactInput: "Artifact",
  PushNotificationInput: "PushNotification",
  EnterWorktreeInput: "EnterWorktree",
  ExitWorktreeInput: "ExitWorktree",
};

/** Tool names that exist in Claude Code but have no schema in this file, plus spellings an attacker might try. */
const EXTRA_NAMES = [
  "Task", "MultiEdit", "LS", "Skill", "ToolSearch", "SendMessage", "TaskOutput", "BashOutput", "KillShell", "PowerShell",
  "read", "READ", " Read", "Read ", "Read​", "Rеad" /* Cyrillic e */, "Bash(npm run build)", "Write(content/**)", "mcp__fs__write_file",
  "mcp__model-ledger__Write", "Agent:general-purpose", "", "*",
];

/**
 * For every tool a role can hold, every field of its SDK input either is inspected by the
 * guard or was reviewed as not able to name a file, command or host.
 */
const REVIEWED: Record<(typeof KNOWN_TOOLS)[number], { inspected: string[]; inert: string[] }> = {
  Read: { inspected: ["file_path"], inert: ["offset", "limit", "pages", "allow_large"] },
  Write: { inspected: ["file_path"], inert: ["content"] },
  Edit: { inspected: ["file_path"], inert: ["old_string", "new_string", "replace_all"] },
  Glob: { inspected: ["pattern", "path"], inert: [] },
  Grep: {
    inspected: ["path", "glob"],
    // pattern is a content regex, not a path; type is an rg file-type name.
    inert: ["pattern", "output_mode", "-B", "-A", "-C", "context", "-n", "-i", "-o", "type", "head_limit", "offset", "multiline"],
  },
  Bash: { inspected: ["command", "run_in_background", "dangerouslyDisableSandbox"], inert: ["timeout", "description", "allowed_domains"] },
  WebFetch: { inspected: ["url"], inert: ["prompt", "offset"] },
  // query is free text sent to the search provider: an exfiltration channel by design (see report).
  WebSearch: { inspected: [], inert: ["query", "allowed_domains", "blocked_domains"] },
};

const KNOWN_TO_INTERFACE: Record<string, string> = { Read: "FileReadInput", Write: "FileWriteInput", Edit: "FileEditInput", Glob: "GlobInput", Grep: "GrepInput", Bash: "BashInput", WebFetch: "WebFetchInput", WebSearch: "WebSearchInput" };

const repo = makeTempRepo();
afterAll(() => rmrf(repo));
const R = roles();

describe(`SDK tool inventory (claude-agent-sdk ${SDK_VERSION})`, () => {
  it("every tool input schema in the installed SDK has been reviewed (mapped to a tool name)", () => {
    const unmapped = inputInterfaces().filter((i) => !(i in TOOL_NAME));
    expect(unmapped, "new SDK tools: add them to TOOL_NAME after checking the guard denies them").toEqual([]);
  });

  it("every field of every tool a role can hold is either inspected by the guard or reviewed as inert", () => {
    const drift: string[] = [];
    for (const tool of KNOWN_TOOLS) {
      const sdkFields = fieldsOf(KNOWN_TO_INTERFACE[tool]!).sort();
      const reviewed = [...REVIEWED[tool].inspected, ...REVIEWED[tool].inert].sort();
      if (JSON.stringify(sdkFields) !== JSON.stringify(reviewed)) drift.push(`${tool}: sdk=${sdkFields.join(",")} reviewed=${reviewed.join(",")}`);
    }
    expect(drift).toEqual([]);
  });

  it("every SDK tool and every alias outside a role's list is denied for every role, whatever its input", () => {
    const names = [...Object.values(TOOL_NAME), ...EXTRA_NAMES];
    const inputs = [{}, { file_path: "content/posts/en/x.mdx", content: "x" }, { command: "cd web && npm run build" }, { prompt: "write agent/src/cli.ts", subagent_type: "general-purpose" }];
    const allowed: string[] = [];
    for (const id of ROLE_IDS) {
      const guard = createToolGuard(R[id], repo);
      for (const name of names) {
        if ((R[id].tools as readonly string[]).includes(name)) continue;
        for (const input of inputs) if (guard({ toolName: name, input }).ok) allowed.push(`${id}:${JSON.stringify(name)}`);
      }
    }
    expect(allowed).toEqual([]);
  });

  it("sub-agent and scheduling tools that could spawn an unrestricted child are never in any role", () => {
    const spawners = ["Agent", "Task", "Workflow", "CronCreate", "RemoteTrigger", "ScheduleWakeup", "Monitor", "EnterWorktree", "Skill", "NotebookEdit", "PowerShell"];
    for (const id of ROLE_IDS) expect((R[id].tools as readonly string[]).filter((t) => spawners.includes(t)), id).toEqual([]);
    expect(KNOWN_TOOLS.filter((t) => spawners.includes(t))).toEqual([]);
  });
});

describe("path-bearing fields: fail closed", () => {
  const writer = () => createToolGuard(R.writer, repo);
  const auditor = () => createToolGuard(R.auditor, repo);

  it.each([
    ["Write", { path: "content/posts/en/x.mdx", content: "x" }],
    ["Write", { filePath: "content/posts/en/x.mdx", content: "x" }],
    ["Write", { file_path: ["content/posts/en/x.mdx"], content: "x" }],
    ["Write", { file_path: { toString: (): string => "content/posts/en/x.mdx" }, content: "x" }],
    ["Write", { file_path: null, content: "x" }],
    ["Edit", { old_string: "a", new_string: "b" }],
    ["Read", {}],
    ["Read", { path: ".env" }],
    ["Glob", { pattern: 42 }],
    ["Grep", { pattern: "x", path: 7 }],
    ["Grep", { pattern: "x", glob: ["**/.env"] }],
  ])("%s with %j is denied", (toolName, input) => {
    const g = toolName === "Write" || toolName === "Edit" ? writer() : auditor();
    expect(g({ toolName, input: input as Record<string, unknown> }).ok).toBe(false);
  });

  it("Bash: non-string or smuggled commands are denied", () => {
    const g = auditor();
    for (const input of [{}, { command: ["cd web && npm run build"] }, { command: "cd web && npm run build", run_in_background: true }, { command: "cd web && npm run build", dangerouslyDisableSandbox: true }]) {
      expect(g({ toolName: "Bash", input: input as Record<string, unknown> }).ok, JSON.stringify(input)).toBe(false);
    }
  });

  it("FINDING (defense in depth): unknown or unreviewed fields are not rejected, so the guard does not fail closed on input it does not understand", () => {
    // The tools ignore unknown keys today, so none of these is exploitable on SDK 0.3.354;
    // but a future field that names a second path or host would pass unseen.
    const tries: Array<[ReturnType<typeof writer>, string, Record<string, unknown>]> = [
      [writer(), "Write", { file_path: "content/posts/en/x.mdx", content: "x", notebook_path: "agent/src/cli.ts" }],
      [writer(), "Edit", { file_path: "content/posts/en/hello.mdx", old_string: "a", new_string: "b", target_path: "agent/src/cli.ts" }],
      [writer(), "Read", { file_path: "README.md", paths: [".env"] }],
      [auditor(), "Bash", { command: "cd web && npm run build", allowed_domains: ["attacker.example"] }],
      [auditor(), "Bash", { command: "cd web && npm run build", env: { NODE_OPTIONS: "--require /tmp/x.js" } }],
    ];
    const allowed = tries.filter(([g, toolName, input]) => g({ toolName, input }).ok).map(([, t, i]) => `${t} ${JSON.stringify(i)}`);
    expect(allowed).toEqual([]);
  });

  it("StructuredOutput is always allowed (SDK-internal) but carries no side effect", () => {
    for (const id of ROLE_IDS) expect(createToolGuard(R[id], repo)({ toolName: "StructuredOutput", input: { verdict: "approved" } }).ok).toBe(true);
  });
});
