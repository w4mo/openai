/**
 * The judges of an auditor change and everything they import (P5-08).
 *
 * A judge is any file the gate runs to decide about a change: test files, the checker scripts
 * (web/scripts), the content-gate CLI and its rules, the Playwright and Vitest configs and
 * their helpers (web/tests), the lint and build configs: every code file under web/ that the
 * static protection (audit/policy.ts isAuditorProtected, gate.ts isJudge) already covers.
 * Protecting the judge's own bytes is not enough when it imports a module the change may edit
 * (the content gate CLI imports the content repository; the browser suites import routes and
 * dictionaries): the change would edit the judge's behaviour. So the transitive import closure
 * of every judge is computed FROM THE BASE COMMIT and every file in it is protected the same
 * way: the tool guard and the post-run tree check deny writes to it (orchestrator RunInput
 * extraWriteDeny), the diff policy refuses a change to it, and the gate checkout overlays it
 * from the base.
 *
 * Imports are read with the TypeScript parser (static imports, export-from, import(), require()
 * and `vi.mock`/`vi.importActual` string arguments) and resolved like the web package does:
 * relative paths, the "@/" alias (web/src), extension and index resolution, and a few
 * aliases of the Vitest configs (server-only). Package imports (node_modules) end the walk.
 * A non-literal import in a judge cannot be followed: the judge's whole directory is then
 * added (fail closed).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import type { GitRunner } from "../publish/git.js";
import { isAuditorProtected } from "./policy.js";

const execFileP = promisify(execFile);

const CODE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

/** Paths of the test and checker harness that are judges whatever the static deny list says. */
export function isJudgePath(p: string): boolean {
  return /^web\/(?:tests|scripts)\//i.test(p) || /^web\/[^/]*\.(?:config\.[a-z]+|json)$/i.test(p) || /(?:^|\/)__tests__\//i.test(p);
}

/** Roots of the closure: code files under web/ that are protected or judges. */
export function isJudgeRoot(p: string): boolean {
  return /^web\//.test(p) && CODE.test(p) && !/(?:^|\/)node_modules\//.test(p) && (isAuditorProtected(p) || isJudgePath(p));
}

/** Module specifiers a file imports (string literals only); `dynamic` when one is not a literal. */
export function importsOf(file: string, source: string): { specs: string[]; dynamic: boolean } {
  const kind = /\.[jt]sx$/i.test(file) ? ts.ScriptKind.TSX : /\.(?:m|c)?js$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path.basename(file), source, ts.ScriptTarget.Latest, true, kind);
  const specs: string[] = [];
  let dynamic = false;
  const lit = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const s = lit(n.moduleSpecifier);
      if (s) specs.push(s);
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      const s = lit(n.moduleReference.expression);
      if (s) specs.push(s);
      else dynamic = true;
    } else if (ts.isImportTypeNode(n)) {
      // type-only: not executed
    } else if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      const isResolve = ts.isPropertyAccessExpression(callee) && callee.name.text === "resolve" && ts.isIdentifier(callee.expression) && callee.expression.text === "require";
      const isViMock = ts.isPropertyAccessExpression(callee) && /^(?:mock|doMock|importActual|importMock)$/.test(callee.name.text) && ts.isIdentifier(callee.expression) && callee.expression.text === "vi";
      if (isImport || isRequire || isResolve || isViMock) {
        const s = lit(n.arguments[0]);
        if (s) specs.push(s);
        else if (isImport || isRequire) dynamic = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { specs, dynamic };
}

/** Resolves a specifier from `fromRel` (repo-relative) against the tree at `root`; null for packages and misses. */
export function resolveImport(root: string, fromRel: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.posix.join("web/src", spec.slice(2));
  else if (spec === "server-only") base = "web/src/lib/content/__tests__/server-only-stub.ts";
  else if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  else return null;
  if (base.startsWith("../") || path.posix.isAbsolute(base)) return null;
  const exists = (rel: string) => {
    try {
      return fs.statSync(path.join(root, rel)).isFile();
    } catch {
      return false;
    }
  };
  if (exists(base)) return base;
  // "./x.js" written for a TypeScript file.
  const noJs = base.replace(/\.(?:m|c)?js$/, "");
  for (const ext of EXTENSIONS) if (exists(`${noJs}${ext}`)) return `${noJs}${ext}`;
  for (const ext of EXTENSIONS) if (exists(`${base}${ext}`)) return `${base}${ext}`;
  for (const ext of EXTENSIONS) if (exists(`${base}/index${ext}`)) return `${base}/index${ext}`;
  return null;
}

export interface JudgeClosure {
  /** Every repo-relative file in the closure (roots included), sorted. */
  files: string[];
  /** Files in the closure that are NOT statically protected (the ones this computation adds). */
  added: string[];
  /** Judges with an import that could not be followed (their directory was added). */
  unresolvedDynamic: string[];
}

/** Lists repo-relative files under `root/web` (no node_modules, out, .next). */
function listWeb(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (/^(?:node_modules|out|\.next|test-results|playwright-report|\.git)$/.test(e.name)) continue;
        walk(r);
      } else if (e.isFile()) out.push(r);
    }
  };
  walk("web");
  return out.sort();
}

/**
 * The judge import closure of the tree at `root` (a checkout of the BASE commit: the closure is
 * always computed from the base, so a change cannot remove an import to make a file writable).
 */
export function judgeClosure(root: string): JudgeClosure {
  const all = listWeb(root);
  const roots = all.filter(isJudgeRoot);
  const seen = new Set<string>(roots);
  const queue = [...roots];
  const unresolvedDynamic: string[] = [];
  while (queue.length) {
    const rel = queue.shift()!;
    if (!CODE.test(rel)) continue;
    let src: string;
    try {
      src = fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      continue;
    }
    const { specs, dynamic } = importsOf(rel, src);
    if (dynamic && isJudgeRoot(rel)) {
      unresolvedDynamic.push(rel);
      const dir = path.posix.dirname(rel);
      for (const f of all) {
        if (f.startsWith(`${dir}/`) && !seen.has(f)) {
          seen.add(f);
          queue.push(f);
        }
      }
    }
    for (const s of specs) {
      const r = resolveImport(root, rel, s);
      if (r && !seen.has(r)) {
        seen.add(r);
        queue.push(r);
      }
    }
  }
  const files = [...seen].sort();
  return { files, added: files.filter((f) => !isAuditorProtected(f) && !isJudgePath(f)), unresolvedDynamic };
}

/** A membership test over a closure (NFC, case-insensitive like the static deny list). */
export function closureMatcher(files: readonly string[]): (p: string) => boolean {
  const set = new Set(files.map((f) => f.normalize("NFC").toLowerCase()));
  return (p) => set.has(p.normalize("NFC").replace(/^\.\//, "").toLowerCase());
}

const closureCache = new Map<string, JudgeClosure>();

/**
 * The judge import closure of a commit, from git (the commit's web/ tree extracted to a
 * temporary directory). Cached per commit id: a commit's tree never changes.
 */
export async function judgeClosureAt(git: GitRunner, commit: string, tmpParent = os.tmpdir()): Promise<JudgeClosure> {
  const hit = closureCache.get(commit);
  if (hit) return hit;
  const dir = fs.mkdtempSync(path.join(tmpParent, "audit-judges-"));
  const tar = `${dir}.tar`;
  try {
    const tree = (await git.run(["ls-tree", "--name-only", commit, "--", "web"])).stdout.trim();
    if (tree) {
      await git.run(["archive", "--format=tar", "-o", tar, commit, "--", "web"]);
      await execFileP("tar", ["-xf", tar, "-C", dir]);
    }
    const c = judgeClosure(dir);
    if (closureCache.size > 20) closureCache.delete(closureCache.keys().next().value!);
    closureCache.set(commit, c);
    return c;
  } finally {
    fs.rmSync(tar, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
