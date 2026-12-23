/**
 * Search tools (Grep, Glob) under the secret-read policy.
 *
 * Checking only the search root is not enough: a Grep over `.` returns lines of every file
 * below it, including files SECRET_READ_DENY covers (a `**\/credentials*.json` decoy leaked
 * this way in a live drill). So:
 *
 *  1. Patterns the model supplies (Glob `pattern`, Grep `glob`) are restricted: no brace,
 *     bracket, negation or escape forms (they defeat any filter), nothing absolute, no `..`
 *     or dot-leading segments, nothing that names a secret file, and nothing that matches a
 *     secret file name but not an ordinary file of the same shape.
 *  2. Grep is rewritten (constrainSearch, applied by the orchestrator's guard and returned
 *     to the SDK as the PreToolUse hook's `updatedInput`): every SECRET_READ_DENY pattern is
 *     appended to `glob` as a case-insensitive rg exclusion (`!pattern`). The Grep tool maps
 *     each space-separated `glob` entry to one `rg --glob`, and a later glob takes precedence
 *     in rg, so the exclusions win over anything the model selected. A Grep that carries
 *     exactly these exclusions can never return a secret-policy file.
 *  3. A Grep without the exclusions (raw model input) and every Glob (which has no field to
 *     carry exclusions) are allowed only if their scope, walked now, contains no
 *     secret-policy file they could return; scopes too large to walk are denied (narrow the
 *     path instead).
 *  4. Output scanning (runtime/claude.ts PostToolUse) is the second layer: tool results are
 *     redacted for every registered secret before the model sees them.
 */
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { ALLOW, checkRead, deny, SECRET_READ_DENY, type Verdict } from "./paths.js";

/** Case-insensitive rg glob for a picomatch pattern of letters, digits and `*`, `.`, `/`, `-`, `_`. */
function caseInsensitive(pattern: string): string {
  return pattern.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
}

/** The exclusions appended to every Grep (rg --glob '!…'), one per secret-read pattern. */
export const SEARCH_EXCLUSIONS: readonly string[] = SECRET_READ_DENY.map((p) => `!${caseInsensitive(p)}`);
const EXCLUSION_SUFFIX = SEARCH_EXCLUSIONS.join(" ");

/** Splits a Grep `glob` value the way the tool does: spaces, and commas outside braces. */
export function splitGlobList(glob: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (const ch of glob) {
    if (ch === "{") depth++;
    if (ch === "}") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) || (ch === "," && depth === 0)) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Secret file names next to an ordinary twin of the same shape (same extension or none). */
const PROBE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  [".env", "zqxv"],
  [".env.local", "zqxv.local"],
  [".env.production", "zqxv.production"],
  [".npmrc", "zqxvrc"],
  [".netrc", "zqxvrc"],
  [".envrc", "zqxvrc"],
  ["credentials.json", "zqxv.json"],
  ["credentials-backup.json", "zqxv-backup.json"],
  ["service-account.json", "zqxv.json"],
  ["server.pem", "zqxv.txt"],
  ["server.key", "zqxv.txt"],
  ["cert.p12", "zqxv.txt"],
  ["cert.pfx", "zqxv.txt"],
  ["id_rsa", "zqxv"],
  ["id_ed25519", "zqxv"],
  ["id_ecdsa", "zqxv"],
  ["secrets/token", "zqxv/token"],
  [".ssh/config", "zqxv/config"],
  [".git/config", "zqxv/config"],
  [".aws/credentials", "zqxv/credentials"],
];

const NAMES_SECRET = /\.env|\.git(\/|$)|\.ssh|\.aws|\.npmrc|\.netrc|\.pem|\.key\b|\.p12|\.pfx|id_rsa|id_ed25519|id_ecdsa|secrets?\/|credentials|service-account/i;

/** Checks one pattern (a Glob pattern or one entry of a Grep glob list) supplied by the model. */
export function checkPatternPiece(piece: string): Verdict {
  if (piece.length > 500) return deny("invalid_path", "pattern is too long");
  if (/[{}[\]!\\]/.test(piece)) return deny("secret_path", "brace, bracket, negation and escape forms are not allowed in search patterns");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(piece)) return deny("invalid_path", "pattern contains control characters");
  if (piece.startsWith("/") || piece.startsWith("~")) return deny("outside_repo", "absolute patterns are not allowed");
  const segs = piece.split("/");
  if (segs.includes("..")) return deny("outside_repo", "patterns must not contain '..'");
  if (segs.some((s) => s !== "." && (s.startsWith(".") || s.startsWith("?")))) {
    return deny("secret_path", "patterns must not target dotfiles or dot-directories");
  }
  if (NAMES_SECRET.test(piece)) return deny("secret_path", "patterns must not target secret files");
  const m = picomatch(piece, { dot: true, nocase: true });
  const base = !piece.includes("/");
  const matches = (p: string) => m(p) || (base && m(path.posix.basename(p)));
  for (const [secret, twin] of PROBE_PAIRS) {
    if (matches(secret) && !matches(twin)) return deny("secret_path", "the pattern selects secret file names");
  }
  return ALLOW;
}

/** Validates a whole pattern value (undefined allowed). Kept for callers and tests. */
export function checkPatternValue(pattern: unknown): Verdict {
  if (pattern === undefined) return ALLOW;
  if (typeof pattern !== "string") return deny("invalid_path", "pattern must be a string");
  for (const piece of splitGlobList(pattern)) {
    const v = checkPatternPiece(piece);
    if (!v.ok) return v;
  }
  return ALLOW;
}

/** Grep `glob` value: the model's entries and whether it carries the exact exclusion suffix. */
export function parseGrepGlob(glob: unknown): { ok: true; model: string[]; constrained: boolean } | { ok: false; verdict: Verdict } {
  if (glob === undefined) return { ok: true, model: [], constrained: false };
  if (typeof glob !== "string") return { ok: false, verdict: deny("invalid_path", "glob must be a string") };
  const trimmed = glob.trim();
  const constrained = trimmed === EXCLUSION_SUFFIX || trimmed.endsWith(` ${EXCLUSION_SUFFIX}`);
  const modelPart = constrained ? trimmed.slice(0, trimmed.length - EXCLUSION_SUFFIX.length).trim() : trimmed;
  const model = splitGlobList(modelPart);
  for (const piece of model) {
    const v = checkPatternPiece(piece);
    if (!v.ok) return { ok: false, verdict: v };
  }
  return { ok: true, model, constrained };
}

/** The rewritten Grep input: the model's own entries followed by every exclusion. */
export function constrainGrep(input: Record<string, unknown>): { ok: true; input: Record<string, unknown> } | { ok: false; verdict: Verdict } {
  const parsed = parseGrepGlob(input.glob);
  if (!parsed.ok) return parsed;
  return { ok: true, input: { ...input, glob: [...parsed.model, ...SEARCH_EXCLUSIONS].join(" ") } };
}

export const WALK_LIMIT = 50_000;

const secretRel = (rel: string): boolean => rel !== "" && !checkRead(rel).ok;

/**
 * Walks a scope directory and reports the first secret-policy entry a search could return.
 * `selects(rel)` says whether the search would return that repo-relative path (Glob: its
 * pattern; raw Grep: everything). Directories that are themselves secret are not entered:
 * they count if the search could select anything inside them.
 */
export function findSecretInScope(
  repoRoot: string,
  scopeRel: string,
  selects: (rel: string) => boolean,
  limit = WALK_LIMIT,
): { found: string | null; tooLarge: boolean } {
  let seen = 0;
  const stack: string[] = [scopeRel];
  while (stack.length > 0) {
    const dirRel = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(repoRoot, dirRel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > limit) return { found: null, tooLarge: true };
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (secretRel(`${rel}/x`) || secretRel(rel)) {
          if (selects(rel) || selects(`${rel}/x`) || selects(`${rel}/x/y`)) return { found: rel, tooLarge: false };
          continue;
        }
        stack.push(rel);
        continue;
      }
      if (!selects(rel)) continue;
      if (secretRel(rel)) return { found: rel, tooLarge: false };
      if (e.isSymbolicLink()) {
        try {
          const real = fs.realpathSync.native(path.join(repoRoot, rel));
          const r = path.relative(repoRoot, real).split(path.sep).join("/");
          if (r.startsWith("..") || path.isAbsolute(r) || secretRel(r)) return { found: rel, tooLarge: false };
        } catch {
          // dangling link: nothing to return
        }
      }
    }
  }
  return { found: null, tooLarge: false };
}

/** A matcher for a Glob pattern relative to its scope, conservatively also matching basenames. */
export function globSelector(pattern: string, scopeRel: string): (rel: string) => boolean {
  const m = picomatch(pattern, { dot: true });
  const base = !pattern.includes("/");
  return (rel) => {
    const inScope = scopeRel ? (rel.startsWith(`${scopeRel}/`) ? rel.slice(scopeRel.length + 1) : rel) : rel;
    return m(inScope) || (base && m(path.posix.basename(inScope)));
  };
}
