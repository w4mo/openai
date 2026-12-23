/**
 * The auditor's write policy: pure functions, no I/O. Used by all three enforcement layers:
 *
 *   (a) the per-tool-call guard (policy/guard.ts, via the role's writeGlobs + writeDeny),
 *   (b) the post-run tree check (orchestrator.ts, same role fields),
 *   (c) the code gate's full-diff check (audit/diff-policy.ts, checkAuditorPath below, which
 *       also applies the file-type allowlist).
 *
 * What the auditor may change: source files of the website under web/src/, and only plain
 * text source types. What it may never change, whatever a future allow glob says (the deny
 * list is applied first, case-insensitively, dotfiles included):
 *
 *   - everything GLOBAL_WRITE_DENY covers (agent/, .git, secrets and env files, Dockerfiles,
 *     compose files, CI and hook config, .claude/, CLAUDE.md/AGENTS.md, node_modules, reports/);
 *   - deploy/** (nginx config with the CSP, prepare-static.mjs which hashes inline scripts);
 *   - the judges of its own work: web/tests/**, web/scripts/** (check-html, check-seo,
 *     check-links, check-structured-data, the OG/404 postbuild scripts), every test file
 *     anywhere (__tests__, *.test.*, *.spec.*), the content quality gate (rules, its CLI, the
 *     MDX safety check, the content schemas and the figure contract in content/figures/), and
 *     the rendering sinks behind them (mdx.ts, mdx-parse.ts, post-body.tsx, repository.ts,
 *     hubs.ts, StructuredData.tsx, structured-data/serialize.ts),
 *     and the lint/type/test/browser configs;
 *   - dependency manifests and lockfiles anywhere (no new dependencies, no script changes);
 *   - content/** (posts, entities, hubs): content changes need the verifier, so they go to the
 *     content pipeline as findings, never through the code gate. A diff therefore never mixes
 *     content and code;
 *   - binary and executable-looking files (only .ts .tsx .css .json .md .mdx under web/src).
 */
import picomatch from "picomatch";
import { checkWrite, matchesGlobalDeny, type Verdict, deny, ALLOW } from "../policy/paths.js";

/** File types the auditor may add or change (text sources only). */
export const AUDITOR_FILE_TYPES: readonly string[] = [".ts", ".tsx", ".css", ".json", ".md", ".mdx"];

/** The only area (and file types) the auditor may write. */
export const AUDITOR_WRITE_GLOBS: readonly string[] = AUDITOR_FILE_TYPES.map((ext) => `web/src/**/*${ext}`);

/** Never writable by the auditor (applied before the allow globs; case-insensitive, dotfiles included). */
export const AUDITOR_WRITE_DENY: readonly string[] = [
  // Outside its area, listed so the rule holds even if the allow globs are ever widened.
  "agent/**",
  "deploy/**",
  "content/**",
  "design-mockups/**",
  "scripts/**",
  "docs/**",
  "reports/**",
  // Judges of its own work.
  "web/tests/**",
  "web/scripts/**",
  "**/__tests__/**",
  "**/__mocks__/**",
  "**/*.test.*",
  "**/*.spec.*",
  "web/src/lib/content/quality/**",
  "web/src/lib/content/check-cli.ts",
  "web/src/lib/content/mdx-safety.ts",
  "web/src/lib/content/schemas.ts",
  // The figure (chart) contract the content check enforces: allowed components, props, author
  // tables, entity resolution. The chart drawing code (web/src/components/charts) stays writable.
  "web/src/lib/content/figures/**",
  // Rendering sinks behind those checks (security audit B9): the MDX compiler that re-runs the
  // safety check before `evaluate` and adds rel attributes, the parser the check uses, the post
  // body renderer, the loaders that run the check when content is read (check-cli reaches it
  // through repository.ts), and the JSON-LD script element and its escaping serializer.
  "web/src/lib/content/mdx.ts",
  "web/src/lib/content/mdx-parse.ts",
  "web/src/lib/content/post-body.tsx",
  "web/src/lib/content/repository.ts",
  "web/src/lib/content/hubs.ts",
  "web/src/components/StructuredData.tsx",
  "web/src/lib/structured-data/serialize.ts",
  // Build, lint, type and test configuration.
  "**/*.config.*",
  "**/tsconfig*.json",
  "**/.eslintrc*",
  "**/eslint.config.*",
  "**/.babelrc*",
  "**/babel.config.*",
  "**/.browserslistrc",
  "**/.nvmrc",
  "**/.node-version",
  "**/.swcrc",
  "**/next-env.d.ts",
  // Dependency manifests and lockfiles.
  "**/package.json",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/bun.lock",
  "**/bun.lockb",
  "**/.yarn/**",
  // Anything that looks like a secret or an env file (also in GLOBAL_WRITE_DENY).
  "**/.env*",
  "**/*secret*",
  "**/*credential*",
  // Ignore and attribute files change what git and the build see.
  "**/.gitignore",
  "**/.npmignore",
  "**/.dockerignore",
  "**/.vercelignore",
];

const isDenied = picomatch(AUDITOR_WRITE_DENY as string[], { dot: true, nocase: true });

/** True when the path is in the auditor's deny list (or the global one). */
export function isAuditorProtected(rel: string): boolean {
  const p = rel.normalize("NFC");
  return matchesGlobalDeny(p) || isDenied(p);
}

/**
 * The full auditor decision for one repo-relative path (layer c; layers a and b apply the
 * same globs through the role definition). The file-type rule applies to every added or
 * changed path; a deletion of an allowed path is still judged by the globs.
 */
export function checkAuditorPath(rel: string, opts: { deleted?: boolean } = {}): Verdict {
  const v = checkWrite(rel, AUDITOR_WRITE_GLOBS, AUDITOR_WRITE_DENY);
  if (!v.ok) return v;
  if (!opts.deleted) {
    const lower = rel.toLowerCase();
    if (!AUDITOR_FILE_TYPES.some((ext) => lower.endsWith(ext))) {
      return deny("not_in_allowlist", `${rel}: only ${AUDITOR_FILE_TYPES.join(" ")} files may be changed by the auditor`);
    }
  }
  return ALLOW;
}
