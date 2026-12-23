/**
 * Values held by secret-policy files in the clone (.env*, credentials*.json, *.pem, ...),
 * registered for redaction at the start of every run. The read policy keeps the model away
 * from these files; this makes sure that if one is returned anyway (a search tool, a build
 * log, a shell command), its values are masked in tool results, in the final output, and in
 * everything persisted or notified.
 *
 * Extracted: values of KEY=VALUE lines, JSON string values, and any long token-like word.
 * Only values of 8+ characters are registered (shorter ones would mask ordinary text).
 *
 * Which files: only files that hold secret MATERIAL by their kind (SECRET_MATERIAL below), not
 * everything the read policy denies. The read policy also denies paths for other reasons
 * (.claude/** is agent configuration, .git/** is history); registering every long word of the
 * tracked .claude/skills/** notes masked ordinary words ("***") in model output. The read guard
 * itself (checkRead, SECRET_READ_DENY) is unchanged.
 */
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { SECRET_READ_EXCEPTIONS } from "../policy/paths.js";
import { registerSecret } from "../util/redact.js";

/** Files whose values are secrets: environment files, package-manager and netrc credentials, keys, cloud credentials. */
export const SECRET_MATERIAL: readonly string[] = [
  "**/.env",
  "**/.env.*",
  "**/.envrc",
  "**/.npmrc",
  "**/.yarnrc",
  "**/.yarnrc.yml",
  "**/.pnpmrc",
  "**/.netrc",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/id_ecdsa*",
  "**/.ssh/**",
  "**/.aws/**",
  "**/secrets/**",
  "**/credentials*.json",
  "**/service-account*.json",
  // Local Claude settings may carry API keys in "env"; the tracked skills and notes do not.
  "**/.claude/settings.local.json",
];

const OPTS = { dot: true, nocase: true } as const;
const isMaterial = picomatch(SECRET_MATERIAL as string[], OPTS);
const isException = picomatch(SECRET_READ_EXCEPTIONS as string[], OPTS);

/** True for a repo-relative path whose values are registered as secrets. */
export function holdsSecretMaterial(rel: string): boolean {
  return isMaterial(rel) && !isException(rel);
}

const SKIP_DIRS = new Set([".git", "node_modules", ".next"]);
const MAX_FILE = 256 * 1024;
const MAX_ENTRIES = 20_000;

function valuesOf(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*[=:]\s*(.+?)\s*$/.exec(line);
    if (m) out.add(m[1]!.replace(/^["']|["']$/g, ""));
  }
  try {
    const walk = (v: unknown): void => {
      if (typeof v === "string") out.add(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(JSON.parse(text));
  } catch {
    // not JSON
  }
  for (const m of text.matchAll(/[A-Za-z0-9_\-+/=.]{16,}/g)) out.add(m[0]);
  // Values after = or : anywhere on a line (.npmrc "//registry/:_authToken=...", YAML, INI).
  for (const m of text.matchAll(/[=:]\s*["']?([^\s"',;=:]{8,})(?=$|[\s"',;])/gm)) out.add(m[1]!);
  return [...out].filter(secretLike);
}

/**
 * Only token-like values are registered: 8+ characters mixing letters with digits or
 * symbols, or 20+ characters. A plain word that also appears in ordinary files (a live
 * drill's "LEDGERMARK" note) would otherwise be masked everywhere.
 */
export function secretLike(v: string): boolean {
  if (v.length < 8 || /\s/.test(v)) return false;
  if (v.length >= 20) return true;
  return /[A-Za-z]/.test(v) && /[^A-Za-z]/.test(v);
}

/** Registers the values of every secret-policy file under repoRoot. Returns how many files were read. */
export function registerRepoSecrets(repoRoot: string): number {
  let files = 0;
  let seen = 0;
  const stack = [""];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return files;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(rel);
        continue;
      }
      if (!e.isFile() || !holdsSecretMaterial(rel)) continue;
      try {
        const abs = path.join(repoRoot, rel);
        if (fs.statSync(abs).size > MAX_FILE) continue;
        for (const v of valuesOf(fs.readFileSync(abs, "utf8"))) registerSecret(v);
        files += 1;
      } catch {
        // unreadable: nothing to register
      }
    }
  }
  return files;
}
