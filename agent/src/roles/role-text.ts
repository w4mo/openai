/**
 * Versioned role instructions (agent/src/roles/text/*.md), appended to the shared preamble
 * as the role's system prompt (roles/prompts.ts ROLE_INSTRUCTIONS). Each file
 * starts with an HTML comment stating its version and intent; the comment is stripped here.
 *
 * The texts are instruction-layer only. What a role can do is enforced by the registry, the
 * per-call guard and the post-run tree check; nothing in these files grants a permission.
 *
 * Guidance the prompts follow (read 2026-12-22):
 *  - Prompting best practices (be explicit and give the reason; XML-tagged sections; examples
 *    in <example> tags; ground long-document work in quotes; research: clear success
 *    criteria and verification across sources):
 *    https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
 *  - Prompting Claude Opus 5.5 (writer model: fewer wrong figures and wrong citations;
 *    unattended runs: name the kinds of early stop to avoid; mark pasted/untrusted text with
 *    tags carrying a random id, as wrapUntrusted does):
 *    https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5
 *  - Prompting Claude Sonnet 5.5 (verifier model: use the search/fetch tools to check
 *    specifics that may have changed "even when you feel confident"; structured outputs for
 *    reasoning tasks; resistance to indirect injection from tool results):
 *    https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5
 *  - Agent SDK structured outputs (outputFormat json_schema, draft-07; the result's
 *    structured_output; error_max_structured_output_retries; keep schemas focused):
 *    https://code.claude.com/docs/en/agent-sdk/structured-outputs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "text");

export type RoleTextName = "writer" | "verifier" | "auditor";

const cache = new Map<RoleTextName, string>();

/** The role text without its header comment. Throws if the file is missing or empty. */
export function roleText(name: RoleTextName): string {
  const hit = cache.get(name);
  if (hit) return hit;
  const raw = fs.readFileSync(path.join(DIR, `${name}.md`), "utf8");
  const text = raw.replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();
  if (!text) throw new Error(`role text ${name} is empty`);
  cache.set(name, text);
  return text;
}

/** "writer.md, version N" from the header, for run records. */
export function roleTextVersion(name: RoleTextName): string {
  const raw = fs.readFileSync(path.join(DIR, `${name}.md`), "utf8");
  return /version\s+(\d+)/.exec(raw)?.[1] ?? "unknown";
}
