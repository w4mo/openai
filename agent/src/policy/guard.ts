/**
 * Per-tool-call guard (enforcement layer a). Default deny: a call is allowed only
 * if the tool is in the role's list, every field of its input is one the guard knows
 * (fail closed on anything new), and its arguments pass the path, search, shell or URL
 * policy. The same function backs the SDK PreToolUse hook and canUseTool callback,
 * and the fake runtime used in tests.
 *
 * createToolGuard judges the input exactly as given. The orchestrator wraps it with
 * rewriteToolInput (search exclusions, see policy/search.ts) and judges the rewritten
 * input, which the runtime then hands to the SDK as `updatedInput`.
 */
import type { RoleDefinition } from "../roles/registry.js";
import { ALLOW, checkRead, checkWrite, deny, type Verdict } from "./paths.js";
import { nodeFs, resolveRepoPath, type FsProbe } from "./resolve.js";
import { checkPatternPiece, constrainGrep, findSecretInScope, globSelector, parseGrepGlob } from "./search.js";
import { checkShell } from "./shell.js";
import { checkFetchUrl } from "./urls.js";

export interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

export type ToolDecision = Verdict & {
  toolName: string;
  /** The input the tool must run with instead of the model's (search exclusions). */
  updatedInput?: Record<string, unknown>;
};

/** Tools that the SDK adds itself and that carry no side effects. */
const SDK_INTERNAL_TOOLS = new Set(["StructuredOutput"]);

/**
 * Every input field the guard understands, per tool (SDK 0.3.354, sdk-tools.d.ts). A field
 * outside this list denies the call: a future field that names a second path or host must
 * be reviewed before it can pass.
 */
export const KNOWN_FIELDS: Record<string, readonly string[]> = {
  Read: ["file_path", "offset", "limit", "pages", "allow_large"],
  Write: ["file_path", "content"],
  Edit: ["file_path", "old_string", "new_string", "replace_all"],
  Glob: ["pattern", "path"],
  Grep: ["pattern", "path", "glob", "output_mode", "-B", "-A", "-C", "context", "-n", "-i", "-o", "type", "head_limit", "offset", "multiline"],
  Bash: ["command", "run_in_background", "dangerouslyDisableSandbox", "timeout", "description", "allowed_domains"],
  WebFetch: ["url", "prompt", "offset"],
  WebSearch: ["query", "allowed_domains", "blocked_domains"],
};

function unknownFields(toolName: string, input: Record<string, unknown>): Verdict {
  const known = KNOWN_FIELDS[toolName];
  if (!known) return ALLOW;
  const extra = Object.keys(input).filter((k) => !known.includes(k));
  if (extra.length > 0) return deny("unknown_field", `unreviewed input field(s) for ${toolName}: ${extra.slice(0, 5).join(", ")}`);
  if (toolName === "Bash" && input.allowed_domains !== undefined && !(Array.isArray(input.allowed_domains) && input.allowed_domains.length === 0)) {
    return deny("unknown_field", "Bash may not name network hosts (allowed_domains)");
  }
  return ALLOW;
}

/**
 * Rewrites a call's input before it is judged: Grep gets the secret exclusions appended
 * to `glob`. Returns null when nothing changes (or the input cannot be rewritten; the
 * guard then denies the original).
 */
export function rewriteToolInput(call: ToolCall): Record<string, unknown> | null {
  if (call.toolName !== "Grep") return null;
  const c = constrainGrep(call.input);
  return c.ok ? c.input : null;
}

export function createToolGuard(
  role: RoleDefinition,
  repoRoot: string,
  probe: FsProbe = nodeFs,
): (call: ToolCall) => ToolDecision {
  const cwd = repoRoot;
  const with_ = (toolName: string, v: Verdict): ToolDecision => ({ ...v, toolName });

  const readPath = (raw: unknown): Verdict & { rel?: string } => {
    const r = resolveRepoPath(raw, cwd, repoRoot, probe);
    if (!r.ok) return deny(r.code, r.reason);
    const v = checkRead(r.rel);
    return v.ok ? { ...v, rel: r.rel } : v;
  };

  const writePath = (raw: unknown): Verdict => {
    const r = resolveRepoPath(raw, cwd, repoRoot, probe);
    if (!r.ok) return deny(r.code, r.reason);
    if (r.exists && r.nlink > 1) return deny("hard_link", `${r.rel} has multiple hard links`);
    return checkWrite(r.rel, role.writeGlobs, role.writeDeny);
  };

  const scopeVerdict = (scopeRel: string, selects: (rel: string) => boolean): Verdict => {
    const s = findSecretInScope(repoRoot, scopeRel, selects);
    if (s.tooLarge) return deny("secret_path", "the search scope is too large to verify against the secret-read policy; narrow the path");
    if (s.found) return deny("secret_path", "the search scope contains files covered by the secret-read policy; narrow the path or pattern");
    return ALLOW;
  };

  return ({ toolName, input }) => {
    if (SDK_INTERNAL_TOOLS.has(toolName)) return with_(toolName, ALLOW);
    if (!(role.tools as readonly string[]).includes(toolName)) {
      return with_(toolName, deny("tool_not_allowed", `tool ${toolName} is not available to the ${role.id} role`));
    }
    const fields = unknownFields(toolName, input);
    if (!fields.ok) return with_(toolName, fields);
    switch (toolName) {
      case "Read":
        return with_(toolName, readPath(input.file_path));
      case "Glob": {
        const where = readPath(input.path ?? ".");
        if (!where.ok) return with_(toolName, where);
        if (typeof input.pattern !== "string" || input.pattern.length === 0) return with_(toolName, deny("invalid_path", "pattern must be a non-empty string"));
        const p = checkPatternPiece(input.pattern);
        if (!p.ok) return with_(toolName, p);
        return with_(toolName, scopeVerdict(where.rel ?? "", globSelector(input.pattern, where.rel ?? "")));
      }
      case "Grep": {
        const where = readPath(input.path ?? ".");
        if (!where.ok) return with_(toolName, where);
        if (typeof input.pattern !== "string") return with_(toolName, deny("invalid_path", "pattern must be a string"));
        if (input.type !== undefined && (typeof input.type !== "string" || !/^[a-z0-9_+-]{1,30}$/i.test(input.type))) {
          return with_(toolName, deny("invalid_path", "type must be a plain rg file-type name"));
        }
        const glob = parseGrepGlob(input.glob);
        if (!glob.ok) return with_(toolName, glob.verdict);
        // With the exclusions in place no secret-policy file can be returned; without them
        // the scope itself must hold none.
        if (glob.constrained) return with_(toolName, ALLOW);
        return with_(toolName, scopeVerdict(where.rel ?? "", () => true));
      }
      case "Write":
      case "Edit":
        return with_(toolName, writePath(input.file_path));
      case "Bash":
        return with_(toolName, checkShell(input, role.shell));
      case "WebFetch":
        if (!role.web.fetch) return with_(toolName, deny("web_not_allowed", "web fetch is not allowed"));
        return with_(toolName, checkFetchUrl(input.url, role.web.allowedDomains));
      case "WebSearch":
        if (!role.web.search) return with_(toolName, deny("web_not_allowed", "web search is not allowed"));
        return with_(toolName, ALLOW);
      default:
        return with_(toolName, deny("tool_not_allowed", `tool ${toolName} has no policy and is denied`));
    }
  };
}

/**
 * The guard as the runtimes use it: rewrites the input first (search exclusions), judges
 * the rewritten input, and returns it as `updatedInput` when it differs.
 */
export function createRewritingGuard(role: RoleDefinition, repoRoot: string, probe: FsProbe = nodeFs): (call: ToolCall) => ToolDecision {
  const check = createToolGuard(role, repoRoot, probe);
  return (call) => {
    const rewritten = (role.tools as readonly string[]).includes(call.toolName) ? rewriteToolInput(call) : null;
    if (!rewritten) return check(call);
    const d = check({ toolName: call.toolName, input: rewritten });
    return d.ok ? { ...d, updatedInput: rewritten } : d;
  };
}
