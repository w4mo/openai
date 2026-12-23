/**
 * Test kit for the auditor: a toy repository shaped like the real one (web/, content/, agent/,
 * deploy/), a bare "origin", and a ToyRunner that stands in for the sandbox: `npm run build`
 * renders web/src/site.json into a static export (out/), so the REAL code gate (checkout, judge
 * overlay, diff policy, before/after comparison) runs end to end without Next.js.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandRequest, CommandResult, CommandRunner } from "../src/audit/sandbox.js";
import type { AuditStore } from "../src/audit/store.js";

const GIT_ENV = { PATH: process.env.PATH, HOME: os.tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Human", GIT_AUTHOR_EMAIL: "h@example.com", GIT_COMMITTER_NAME: "Human", GIT_COMMITTER_EMAIL: "h@example.com" };
export const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

export interface ToyPage {
  title: string;
  h1: string;
  robots?: string;
  /** Extra head HTML (scripts, links). */
  head?: string;
  body: string;
  links?: string[];
  jsonld?: boolean;
  /** Footer statements (default true). */
  footer?: boolean;
}

export interface ToySite {
  origin: string;
  pages: Record<string, ToyPage>;
  robots: string;
}

const words = (n: number, w = "analysis") => Array.from({ length: n }, () => w).join(" ");

export const TOY_SITE: ToySite = {
  origin: "https://openai.com.tr",
  robots: "User-agent: *\nAllow: /\nSitemap: https://openai.com.tr/sitemap.xml\n",
  pages: {
    "/": { title: "Model Ledger: independent AI analysis", h1: "Latest", body: words(400), links: ["/openai/", "/tr/", "/blog/a/"], jsonld: true },
    "/tr/": { title: "Model Ledger: bağımsız yapay zekâ analizi", h1: "Son yazılar", body: words(400, "analiz"), links: ["/tr/openai/", "/"], jsonld: true },
    "/openai/": { title: "OpenAI: models, API prices and analysis", h1: "OpenAI", body: words(900), links: ["/", "/blog/a/", "/tr/openai/"], jsonld: true },
    "/tr/openai/": { title: "OpenAI: modeller, API fiyatları ve analiz", h1: "OpenAI", body: words(900, "model"), links: ["/tr/", "/openai/"], jsonld: true },
    "/blog/a/": { title: "How to read AI API pricing", h1: "How to read AI API pricing", body: words(1200), links: ["/", "/openai/"], jsonld: true },
  },
};

export function renderToyPage(origin: string, p: string, page: ToyPage): string {
  const lang = p.startsWith("/tr/") ? "tr" : "en";
  const footer =
    page.footer === false
      ? ""
      : lang === "tr"
        ? "<footer><p>Yapay zekâ yazıyor, bir insan yayıncı yönetiyor.</p><p>Bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.</p></footer>"
        : "<footer><p>Written by AI, run by a human publisher.</p><p>Independent publication, not affiliated with OpenAI.</p></footer>";
  const alt = p.startsWith("/tr/") ? p.slice(3) : `/tr${p}`;
  const hreflang = p === "/blog/a/" ? "" : `<link rel="alternate" hrefLang="${lang}" href="${origin}${p}"/><link rel="alternate" hrefLang="${lang === "en" ? "tr" : "en"}" href="${origin}${alt}"/>`;
  const ld = page.jsonld ? `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","@id":"${origin}${p}#webpage","name":${JSON.stringify(page.h1)}}]}</script>` : "";
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charSet="utf-8"/><title>${page.title}</title><meta name="description" content="A description of ${page.title} that is long enough to be a description."/><meta name="robots" content="${page.robots ?? "index, follow"}"/><link rel="canonical" href="${origin}${p}"/>${hreflang}${page.head ?? ""}${ld}<script>(self.__next_f=self.__next_f||[]).push([0])</script></head><body><main><h1>${page.h1}</h1><p>${page.body}</p>${(page.links ?? []).map((l) => `<a href="${l}">${l}</a>`).join(" ")}</main>${footer}</body></html>`;
}

/** Renders web/src/site.json of a checkout into web/out (the toy `next build`). */
export function toyBuild(root: string): void {
  const site = JSON.parse(fs.readFileSync(path.join(root, "web/src/site.json"), "utf8")) as ToySite;
  const out = path.join(root, "web/out");
  fs.rmSync(out, { recursive: true, force: true });
  for (const [p, page] of Object.entries(site.pages)) {
    const dir = path.join(out, p);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), renderToyPage(site.origin, p, page));
  }
  fs.writeFileSync(path.join(out, "robots.txt"), site.robots);
  const locs = Object.keys(site.pages).filter((p) => !/noindex/.test(site.pages[p]!.robots ?? ""));
  fs.writeFileSync(path.join(out, "sitemap.xml"), `<?xml version="1.0"?><urlset>${locs.map((p) => `<url><loc>${site.origin}${p}</loc></url>`).join("")}</urlset>`);
  fs.writeFileSync(path.join(out, "feed.xml"), `<?xml version="1.0"?><rss><channel><title>x</title><item><title>a</title></item></channel></rss>`);
}

export const TOY_FILES: Record<string, string> = {
  ".gitignore": "node_modules\nout\n.env*\n",
  "web/package.json": JSON.stringify({ name: "web", scripts: { build: "next build", test: "vitest run" }, dependencies: { next: "16.5.3" } }, null, 2) + "\n",
  "web/package-lock.json": JSON.stringify({ name: "web", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
  "web/src/site.json": JSON.stringify(TOY_SITE, null, 2) + "\n",
  "web/src/lib/i18n/dictionaries.ts": 'export const disclaimer = "Independent publication, not affiliated with OpenAI.";\n',
  "web/src/lib/routes.ts": 'export const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://openai.com.tr";\n',
  "web/src/lib/__tests__/routes.test.ts": 'import { it } from "vitest";\nit("ok", () => {});\n',
  "web/src/lib/content/quality/rules.ts": "export const RULES = ['independence'];\n",
  "web/tests/smoke/pages.spec.ts": "// smoke\n",
  "web/scripts/check-html.mjs": "// judge: exits 0 unless the export is bad\n",
  "web/eslint.config.mjs": "export default [];\n",
  "web/tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
  "web/next.config.ts": "export default { output: 'export' };\n",
  "content/posts/en/hello.mdx": "---\ntitle: Hello\nupdatedAt: 2026-12-01\n---\nBody\n",
  "content/hubs/en/openai.mdx": "---\ntitle: OpenAI\nupdatedAt: 2026-10-01\n---\nHub\n",
  "agent/src/cli.ts": "export {};\n",
  "deploy/nginx/default.conf.template": "add_header Content-Security-Policy \"default-src 'self'\";\n",
  "design-mockups/d-home.html": "<html></html>\n",
};

export interface AuditRepo {
  root: string;
  remote: string;
  seed: string;
  /** Pushes a commit to origin/main as "someone else" (a content commit, say). */
  pushOther(rel: string, content: string, message?: string): string;
  remoteHead(): string;
  cleanup(): void;
}

export function makeAuditRepo(files: Record<string, string> = TOY_FILES): AuditRepo {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agent-audit-")));
  const remote = path.join(root, "remote.git");
  const seed = path.join(root, "seed");
  fs.mkdirSync(remote);
  git(remote, "init", "--bare", "-q", "-b", "main");
  fs.mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), content);
  }
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "seed");
  git(seed, "remote", "add", "origin", remote);
  git(seed, "push", "-q", "origin", "main");
  return {
    root,
    remote,
    seed,
    pushOther(rel, content, message = "content: other") {
      git(seed, "pull", "-q", "--ff-only", "origin", "main");
      fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
      fs.writeFileSync(path.join(seed, rel), content);
      git(seed, "add", "-A");
      git(seed, "commit", "-q", "-m", message);
      git(seed, "push", "-q", "origin", "main");
      return git(seed, "rev-parse", "HEAD");
    },
    remoteHead: () => git(remote, "rev-parse", "main"),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Stands in for SandboxRunner. Records every request; `npm run build` renders the toy site; any
 * step named in `fail` fails; `npm ci` / rebuild create web/node_modules. Every request's env
 * is checked for secrets by the tests (it must only hold the allowed extras).
 */
export class ToyRunner implements CommandRunner {
  readonly requests: CommandRequest[] = [];
  fail = new Map<string, string>();
  async isolation() {
    return "env" as const;
  }
  async exec(req: CommandRequest): Promise<CommandResult> {
    this.requests.push(req);
    const cmd = req.argv.join(" ");
    for (const [needle, out] of this.fail) if (cmd.includes(needle)) return { code: 1, timedOut: false, out, durationMs: 1 };
    if (cmd.startsWith("npm ci")) fs.mkdirSync(path.join(req.root, "web/node_modules/.bin"), { recursive: true });
    if (cmd === "npm run build") {
      try {
        toyBuild(req.root);
      } catch (e) {
        return { code: 1, timedOut: false, out: `build failed: ${e instanceof Error ? e.message : String(e)}`, durationMs: 1 };
      }
    }
    if (cmd.includes("check-cli.ts --json")) return { code: 0, timedOut: false, out: JSON.stringify({ schemaVersion: 1, ok: true, issues: [{ ruleId: "originality/constant-column", severity: "warning", file: "../content/posts/en/hello.mdx", line: 3, message: "constant column" }] }), durationMs: 1 };
    if (cmd === "npm run check:html") return { code: 0, timedOut: false, out: "/blog/a/  (x)\n  warn title close to the limit\ncheck-html: 5 pages, 0 error(s), 1 warning(s)\n", durationMs: 1 };
    return { code: 0, timedOut: false, out: `ok: ${cmd}`, durationMs: 1 };
  }
}

/** Records a PASSED gate result for `head` on `base` (DeployController.deploy refuses ungated commits). */
export async function recordPassedGate(audits: Pick<AuditStore, "recordGateResult">, auditId: string, base: string, head: string): Promise<void> {
  await audits.recordGateResult({ auditId, baseCommit: base, headCommit: head, status: "passed", failedStep: null, steps: [], diffSummary: null, comparison: null, logDir: null }, new Date(0));
}
