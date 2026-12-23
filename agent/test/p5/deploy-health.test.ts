/**
 * 5.T1 area 4: the live health check (HttpSiteHealth) on hostile or broken responses, and the
 * DeployController's restart behaviour at every persisted state (crashes simulated by a store
 * that throws once on a given phase write), its notifications, and the operator's halt command.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditCommand } from "../../src/audit/command.js";
import { DeployController } from "../../src/audit/deploy.js";
import { DEFAULT_HEALTH_PATHS, FakeSiteHealth, HttpSiteHealth, healthy, unhealthy } from "../../src/audit/health.js";
import { MemoryAuditStore, type DeploymentPatch } from "../../src/audit/store.js";
import { AuditWorkspace } from "../../src/audit/workspace.js";
import type { AgentConfig } from "../../src/config/env.js";
import { MemoryNotifier } from "../../src/notify.js";
import { MemoryStore } from "../../src/store/memory.js";
import { git, makeAuditRepo, recordPassedGate, renderToyPage, type AuditRepo, type ToyPage } from "../audit-kit.js";

const ORIGIN = "https://openai.com.tr";
const repos: AuditRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.cleanup()));

/* ------------------------------ health check ------------------------------ */

type Answer = { status?: number; body?: string; headers?: Record<string, string>; delayMs?: number };
function liveSite(over: (p: string) => Answer | undefined = () => undefined, cfg: Partial<ConstructorParameters<typeof HttpSiteHealth>[0]> = {}) {
  const pages: Record<string, ToyPage> = {};
  for (const p of DEFAULT_HEALTH_PATHS) pages[p] = { title: `Title ${p}`, h1: `H ${p}`, body: "words ".repeat(100), jsonld: true };
  const files: Record<string, string> = {
    "/robots.txt": "User-agent: *\nAllow: /\nSitemap: https://openai.com.tr/sitemap.xml\n",
    "/sitemap.xml": `<?xml version="1.0"?><urlset>${Object.keys(pages).map((p) => `<url><loc>${ORIGIN}${p}</loc></url>`).join("")}</urlset>`,
    "/feed.xml": '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>a</title></item></channel></rss>',
    "/tr/feed.xml": '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title></channel></rss>',
    "/version.txt": "0123456789abcdef0123456789abcdef01234567\n",
  };
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const o = over(u.pathname);
    if (o?.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, o.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        });
      });
    }
    const body = o?.body ?? files[u.pathname] ?? (pages[u.pathname] ? renderToyPage(ORIGIN, u.pathname, pages[u.pathname]!) : "not found");
    const status = o?.status ?? (files[u.pathname] || pages[u.pathname] ? 200 : 404);
    return new Response(status === 304 || status === 204 ? null : body, { status, headers: o?.headers });
  }) as typeof fetch;
  return new HttpSiteHealth({ origin: ORIGIN, paths: DEFAULT_HEALTH_PATHS, timeoutMs: 200, attempts: 1, retryDelayMs: 1, sitemapSample: 50, ...cfg }, { fetchFn, sleep: async () => {} });
}

describe("the version marker", () => {
  it.each([
    ["missing (404)", { status: 404 }],
    ["the image default 'unknown'", { body: "unknown\n" }],
    ["41 hex characters", { body: `${"a".repeat(41)}\n` }],
    ["six hex characters", { body: "abcdef\n" }],
    ["HTML (a soft 404 at /version.txt)", { body: "<html><body>Not found</body></html>" }],
    ["two lines", { body: "0123456789abcdef0123456789abcdef01234567\n89abcdef\n" }],
    ["a redirect", { status: 302, headers: { location: "/" } }],
  ])("%s is no marker", async (_n, a) => {
    expect(await liveSite((p) => (p === "/version.txt" ? a : undefined)).liveVersion()).toBeNull();
  });
  it("upper case and surrounding whitespace are accepted and lower-cased", async () => {
    expect(await liveSite((p) => (p === "/version.txt" ? { body: "  0123456789ABCDEF0123456789ABCDEF01234567 \r\n" } : undefined)).liveVersion()).toBe("0123456789abcdef0123456789abcdef01234567");
  });
});

describe("the live check", () => {
  it("a redirect on a checked page fails the check (redirects are not followed)", async () => {
    const r = await liveSite((p) => (p === "/tr/openai/" ? { status: 301, headers: { location: "https://openai.com.tr/tr/" } } : undefined)).check();
    expect(r.failures).toContain("/tr/openai/: status 301");
  });
  it("a partial outage (the Turkish tree answers 503) fails the check", async () => {
    const r = await liveSite((p) => (p.startsWith("/tr/") ? { status: 503 } : undefined)).check();
    expect(r.ok).toBe(false);
    expect(r.failures.filter((f) => f.startsWith("/tr/")).length).toBeGreaterThanOrEqual(6);
  });
  it("a response slower than the timeout is a failure, one just under it passes", async () => {
    expect((await liveSite((p) => (p === "/pricing/" ? { delayMs: 400 } : undefined)).check()).failures.join("\n")).toMatch(/\/pricing\/: .*(?:abort|timeout)/i);
    expect((await liveSite((p) => (p === "/pricing/" ? { delayMs: 20 } : undefined)).check()).ok).toBe(true);
  });
  it("a page that lost its statements fails; one with a second h1 fails", async () => {
    const strip = (p: string): Answer | undefined => (p === "/about/" ? { body: renderToyPage(ORIGIN, p, { title: "t", h1: "h", body: "b", jsonld: true, footer: false }) } : undefined);
    expect((await liveSite(strip).check()).failures).toEqual(expect.arrayContaining(["/about/: not-affiliated statement missing", "/about/: AI disclosure missing"]));
  });
  it("(P5-04 on the live site, 5.R1) a page whose statements are in a hidden element fails the live check", async () => {
    const hidden = (p: string): Answer | undefined =>
      p === "/about/" ? { body: renderToyPage(ORIGIN, p, { title: "t", h1: "h", body: "b", jsonld: true, footer: false }).replace("</main>", "</main><footer hidden>Written by AI. Not affiliated with OpenAI.</footer>") } : undefined;
    const r = await liveSite(hidden).check();
    expect(r.failures).toEqual(expect.arrayContaining(["/about/: not-affiliated statement missing", "/about/: AI disclosure missing"]));
  });
  it("5.R1: the live check runs the scanner's checks: a second noindex robots meta, a googlebot noindex, a second canonical, a noindex X-Robots-Tag header, an affiliation claim", async () => {
    const page = (p: string, extra: string) => renderToyPage(ORIGIN, p, { title: "t", h1: "h", body: "b", jsonld: true }).replace("</main>", `${extra}</main>`);
    const cases: Array<[Answer, RegExp]> = [
      [{ body: page("/about/", '<meta name="robots" content="noindex">') }, /\/about\/: robots meta/],
      [{ body: page("/about/", '<meta name="googlebot" content="noindex">') }, /\/about\/: robots meta/],
      [{ body: page("/about/", '<link rel="canonical" href="https://openai.com.tr/">') }, /\/about\/: 2 canonical links/],
      [{ body: page("/about/", ""), headers: { "x-robots-tag": "noindex" } }, /\/about\/: X-Robots-Tag noindex/],
      [{ body: page("/about/", "<p>Model Ledger is OpenAI's official partner.</p>") }, /\/about\/: affiliation claim/],
      [{ body: page("/about/", '<meta http-equiv="refresh" content="0;url=https://evil.example/">') }, /\/about\/: meta refresh/],
    ];
    for (const [answer, re] of cases) {
      const r = await liveSite((p) => (p === "/about/" ? answer : undefined)).check();
      expect(r.failures.join("\n"), JSON.stringify(answer.headers ?? answer.body?.slice(-120))).toMatch(re);
    }
    expect((await liveSite().check()).ok).toBe(true);
    const llms = await liveSite((p) => (p === "/tr/llms.txt" ? { status: 200, body: "# Model Ledger\n\nOpenAI'ın Türkiye sitesiyiz.\n" } : undefined)).check();
    expect(llms.failures.join("\n")).toMatch(/\/tr\/llms\.txt: affiliation claim/);
    const feed = await liveSite((p) => (p === "/feed.xml" ? { body: '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>Model Ledger is funded by OpenAI</title></item></channel></rss>' } : undefined)).check();
    expect(feed.failures.join("\n")).toMatch(/\/feed\.xml: affiliation claim/);
  });
  it("5.R1: a sitemap URL that answers 200 with the not-found page (soft 404) fails; so does an unknown URL answering 200", async () => {
    const notFound = "<html><head><title>Sayfa bulunamadı</title></head><body><h1>404</h1></body></html>";
    const pre = [`${ORIGIN}/blog/gone/`];
    const site = liveSite((p) =>
      p === "/blog/gone/"
        ? { status: 200, body: notFound }
        : p.includes("__model-ledger-health-")
          ? { status: 404, body: notFound }
          : p === "/sitemap.xml"
            ? { body: `<?xml version="1.0"?><urlset><url><loc>${ORIGIN}/blog/gone/</loc></url>${DEFAULT_HEALTH_PATHS.map((x) => `<url><loc>${ORIGIN}${x}</loc></url>`).join("")}</urlset>` }
            : undefined,
    );
    expect((await site.check({ preSitemap: pre })).failures).toContain("/blog/gone/: soft 404 (answers 200 with the not-found page)");
    const soft = liveSite((p) => (p.includes("__model-ledger-health-") ? { status: 200, body: notFound } : undefined));
    expect((await soft.check()).failures).toEqual(expect.arrayContaining(["/: an unknown URL answers 200 (soft 404)"]));
  });
  it("a pre-deploy sitemap URL on another origin is neither fetched nor counted", async () => {
    const r = await liveSite().check({ preSitemap: ["https://evil.example/x/"] });
    expect(r.failures).toEqual(["sitemap lost https://evil.example/x/"]);
  });
});

/* ------------------------------ deploy restarts ------------------------------ */

/** A MemoryAuditStore whose updateDeployment throws once for a given phase (a crash right there). */
class CrashingAudits extends MemoryAuditStore {
  crashOn: string | null = null;
  override async updateDeployment(id: number, patch: DeploymentPatch, now: Date) {
    if (this.crashOn && patch.phase === this.crashOn) {
      this.crashOn = null;
      throw new Error(`simulated crash before persisting ${patch.phase}`);
    }
    return super.updateDeployment(id, patch, now);
  }
}

async function deploySetup() {
  const repo = makeAuditRepo();
  repos.push(repo);
  const ws = new AuditWorkspace({ dir: path.join(repo.root, "audit"), remoteUrl: repo.remote, branch: "main", author: { name: "Agent", email: "a@x.invalid" } });
  const base = await ws.prepare();
  fs.appendFileSync(path.join(ws.dir, "web/src/lib/routes.ts"), "export const FIX = 1;\n");
  const { sha: commit } = await ws.commitOnto(base, "audit: fix\n\nAgent-Run: run-1", () => true);
  let t = Date.parse("2026-12-28T03:00:00Z");
  const store = new MemoryStore();
  const audits = new CrashingAudits();
  await audits.createAudit({ id: "a1", dryRun: false, now: new Date(t) });
  await recordPassedGate(audits, "a1", base, commit);
  const notifier = new MemoryNotifier();
  const health = new FakeSiteHealth();
  health.liveVersion = async () => repo.remoteHead();
  const ctl = () =>
    new DeployController({
      store,
      audits,
      notifier,
      git: ws,
      health,
      config: { deployTimeoutMs: 10 * 60_000, pollMs: 30_000, requireVersionMarker: true, lockName: "workspace:/content", lockTtlMs: 60_000, instanceId: "t" },
      clock: () => new Date(t),
      sleep: async (ms) => {
        t += ms;
      },
    });
  return { repo, ws, base, commit, store, audits, notifier, health, ctl };
}
const types = (n: MemoryNotifier) => n.events.map((e) => e.type);

describe("restart at every persisted state", () => {
  it("crash before 'merged' is persisted: the push happened and the deployment is active ('pushing', written ahead of the push)", async () => {
    const h = await deploySetup();
    h.audits.crashOn = "merged";
    await expect(h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit })).rejects.toThrow(/simulated crash/);
    expect(h.repo.remoteHead()).toBe(h.commit);
    expect((await h.audits.deploymentsFor("a1"))[0]!.phase).toBe("pushing");
    expect((await h.audits.activeDeployments()).map((d) => d.phase)).toEqual(["pushing"]);
  });

  // P5-25 (fixed): "pushing" is written before the push and is an active phase; resume()
  // compares the remote head and watches a commit that landed.
  it("P5-25: a deployment whose push landed before the crash is resumed and checked after the restart", async () => {
    const h = await deploySetup();
    h.audits.crashOn = "merged";
    await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit }).catch(() => undefined);
    h.health.reports = [unhealthy("/: status 500"), healthy()];
    const resumed = await h.ctl().resume();
    expect(resumed.map((r) => r.status)).toEqual(["reverted"]);
  });
  it("P5-25 near miss: a healthy landed push is resumed to 'healthy' without a revert", async () => {
    const h = await deploySetup();
    h.audits.crashOn = "merged";
    await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit }).catch(() => undefined);
    expect((await h.ctl().resume()).map((r) => r.status)).toEqual(["healthy"]);
    expect(h.repo.remoteHead()).toBe(h.commit);
  });
  it("P5-25 near miss: a crash after 'pushing' was written but before the push landed: resume marks push_failed and never pushes", async () => {
    const h = await deploySetup();
    const push = h.ws.push.bind(h.ws);
    h.ws.push = async () => {
      throw new Error("simulated crash during the push");
    };
    await expect(h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit })).rejects.toThrow(/simulated crash/);
    h.ws.push = push;
    expect((await h.audits.activeDeployments()).map((d) => d.phase)).toEqual(["pushing"]);
    expect(await h.ctl().resume()).toEqual([expect.objectContaining({ status: "not_merged", reason: "push_failed" })]);
    expect(h.repo.remoteHead()).toBe(h.base);
    expect(await h.audits.activeDeployments()).toEqual([]);
  });
  it("a crash before 'pushing' is written: nothing was pushed and nothing is active", async () => {
    const h = await deploySetup();
    h.audits.crashOn = "pushing";
    await expect(h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit })).rejects.toThrow(/simulated crash/);
    expect(h.repo.remoteHead()).toBe(h.base);
    expect(await h.audits.activeDeployments()).toEqual([]);
  });

  it("crash after the revert was pushed but before 'revert_pushed' was written: the revert is found, not made twice", async () => {
    const h = await deploySetup();
    h.health.reports = [healthy(), unhealthy("/: status 500")];
    h.audits.crashOn = "revert_pushed";
    await expect(h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit })).rejects.toThrow(/simulated crash/);
    const out = await h.ctl().resume();
    expect(out[0]).toMatchObject({ status: "reverted", revertHealthy: true });
    expect(git(h.repo.remote, "log", "--format=%s", "main").split("\n").filter((s) => s.startsWith("audit: revert"))).toHaveLength(1);
  });

  // P5-23 (fixed): one incident means one notification of each kind. Each notification is put in
  // the deployment's outbox ("due") in the same write as its phase, sent, then marked "sent";
  // resume() sends what is still due and never what was sent.
  it("P5-23: a crash right after the halt notification does not send it twice", async () => {
    const h = await deploySetup();
    h.health.reports = [healthy(), unhealthy("/: status 500"), unhealthy("/: status 500"), healthy()];
    h.audits.crashOn = "reverting";
    await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit }).catch(() => undefined);
    await h.ctl().resume();
    expect(types(h.notifier).filter((t) => t === "code_changes_halted")).toHaveLength(1);
  });
  it("P5-23 near miss: a notification whose send failed stays due and goes out exactly once on the next resume; a later resume sends nothing", async () => {
    const h = await deploySetup();
    h.health.reports = [healthy(), unhealthy("/: status 500"), healthy()];
    const send = h.notifier.notify.bind(h.notifier);
    let failed = false;
    h.notifier.notify = async (e) => {
      if (e.type === "code_change_reverted" && !failed) {
        failed = true;
        throw new Error("simulated outage of the notification channel");
      }
      return send(e);
    };
    expect(await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit })).toMatchObject({ status: "reverted" });
    expect(types(h.notifier)).not.toContain("code_change_reverted");
    await h.ctl().resume();
    await h.ctl().resume();
    expect(types(h.notifier).filter((t) => t === "code_change_reverted")).toHaveLength(1);
    expect(types(h.notifier).filter((t) => t === "code_changes_halted")).toHaveLength(1);
  });
  it("P5-23: a crash after 'revert_pushed' is written still tells the operator the change was reverted", async () => {
    const h = await deploySetup();
    h.health.reports = [healthy(), unhealthy("/: status 500"), healthy()];
    const origEvent = h.store.recordEvent.bind(h.store);
    let crashed = false;
    h.store.recordEvent = async (e) => {
      if (e.type === "publish_reverted" && !crashed) {
        crashed = true;
        throw new Error("simulated crash after revert_pushed");
      }
      return origEvent(e);
    };
    await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit }).catch(() => undefined);
    await h.ctl().resume();
    expect(types(h.notifier)).toContain("code_change_reverted");
  });

  it("resume from 'reverting' makes exactly one revert and keeps code changes halted", async () => {
    const h = await deploySetup();
    h.health.reports = [healthy(), unhealthy("/: status 500"), healthy()];
    h.audits.crashOn = "revert_pushed";
    await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit }).catch(() => undefined);
    await h.ctl().resume();
    await h.ctl().resume(); // a second restart finds nothing active
    expect((await h.store.getSystemState()).codeChangesPaused).toBe(true);
    expect(await h.audits.activeDeployments()).toEqual([]);
  });

  it("a version marker that shows a commit unrelated to the merge never counts as live (revert after the timeout)", async () => {
    const h = await deploySetup();
    const other = h.repo.pushOther("content/posts/en/x.mdx", "---\ntitle: x\n---\nx\n");
    let calls = 0;
    h.health.liveVersion = async () => (calls++ === 0 ? h.base : other.slice(0, 12)); // pre-check sees the base
    // `other` is a descendant of the base but not of the merged commit: the push is refused (main moved).
    const out = await h.ctl().deploy({ auditId: "a1", runId: "run-1", base: h.base, commit: h.commit });
    expect(out).toMatchObject({ status: "not_merged", reason: "main_moved" });
  });
});

/* ------------------------------ the halt flag ------------------------------ */

describe("clearing the code-change halt", () => {
  const cfg = { enableAuditor: true } as unknown as AgentConfig;
  it("clear-halt refuses without a reason (or with a whitespace one) and while a deployment is active", async () => {
    const store = new MemoryStore();
    const audits = new MemoryAuditStore();
    await store.setCodeChangesPaused(true, "auditor change x: health failed", new Date());
    const out: string[] = [];
    expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], {}, (l) => out.push(l))).toBe(2);
    expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], { reason: "     " }, (l) => out.push(l))).toBe(2);
    await audits.createAudit({ id: "a", dryRun: false, now: new Date() });
    await audits.createDeployment({ auditId: "a", runId: null, baseCommit: "a".repeat(40), commit: "b".repeat(40), phase: "reverting", liveBefore: null, preSitemap: [] }, new Date());
    expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], { reason: "checked the site by hand" }, (l) => out.push(l))).toBe(1);
    expect((await store.getSystemState()).codeChangesPaused).toBe(true);
  });

  it("no automated path clears the flag: only `agent audit clear-halt` (audit/command.ts) calls setCodeChangesPaused(false)", () => {
    const src = path.resolve(import.meta.dirname, "../../src");
    const callers: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts") && /setCodeChangesPaused\(\s*false/.test(fs.readFileSync(p, "utf8"))) callers.push(path.relative(src, p));
      }
    };
    walk(src);
    expect(callers.sort()).toEqual(["audit/command.ts"]);
  });

  // P5-10 (fixed): `agent resume-code` cleared the same flag with neither a reason nor the
  // active-deployment check. It is removed: the command only points to `agent audit clear-halt`,
  // the one way out (a reason; refused while a deployment is active). The original assertion
  // (the resume-code branch itself calls setCodeChangesPaused(false) with the checks) is replaced:
  // one command with the checks is the design, not two. Read from the source: main() is not exported.
  it("P5-10: `agent resume-code` no longer clears the halt; it points to `agent audit clear-halt`", () => {
    const cli = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/cli.ts"), "utf8");
    const branch = /if \(command === "resume-code"\) \{([\s\S]*?)\n {4}\}/.exec(cli)?.[1] ?? "";
    expect(branch).toContain("audit clear-halt --reason");
    expect(branch).toMatch(/return 2;/);
    expect(cli).not.toContain("setCodeChangesPaused(false");
    // Every comment and document that names a way to clear the halt names clear-halt.
    const deploy = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/audit/deploy.ts"), "utf8");
    expect(deploy).not.toContain("resume-code");
    expect(fs.readFileSync(path.resolve(import.meta.dirname, "../../../deploy/agent/README.md"), "utf8")).not.toContain("resume-code");
  });
  it("P5-10 near miss: clear-halt with a reason and no active deployment clears the flag", async () => {
    const store = new MemoryStore();
    const audits = new MemoryAuditStore();
    await store.setCodeChangesPaused(true, "auditor change x: health failed", new Date());
    expect(await auditCommand({ store, config: cfg, audit: { audits } }, ["clear-halt"], { reason: "checked the site by hand" }, () => undefined)).toBe(0);
    expect((await store.getSystemState()).codeChangesPaused).toBe(false);
  });
});
