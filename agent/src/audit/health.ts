/**
 * Post-deploy health check of the live site (task 5.4). Read-only HTTP GETs; the responses are
 * untrusted and parsed with the same string-only code as the build scan (audit/site-scan.ts).
 *
 *   liveVersion()  GET /version.txt: the commit the running image was built from (the web
 *                  image writes it from the SOURCE_COMMIT build arg; "unknown" when absent).
 *   check()        a fixed list of paths across page types in both languages must answer 200
 *                  and pass the scanner's own page checks (site-scan.ts pageProblems, shared
 *                  with the gate's comparison): exactly one canonical (origin + path), every
 *                  robots-type meta indexable and consistent, no noindex X-Robots-Tag header,
 *                  no meta refresh, the not-affiliated statement and the AI disclosure VISIBLE
 *                  (hidden elements do not count), no affiliation claim anywhere in the page;
 *                  plus exactly one h1 and JSON-LD that parses. robots.txt (User-agent +
 *                  Sitemap lines), sitemap.xml (well-formed, URLs) and both RSS feeds respond
 *                  and parse, and the feeds carry no affiliation claim; every URL of the
 *                  pre-deploy sitemap is still in the sitemap and a sample of them answers 200
 *                  and passes the same page checks. Soft 404s fail: an unknown URL must answer
 *                  404, and a page that answers 200 with the not-found document (same title and
 *                  h1 as the probe's 404 body, or the 404 document's exact bytes) is a failure.
 * The whole check is retried (deploy propagation) before it counts as failed.
 */
import { affiliationClaims } from "../policy/affiliation.js";
import { feedTexts } from "../policy/page-text.js";
import { feedCheck, locsOf, pageFacts, pageProblems, xmlError, type PageFacts } from "./site-scan.js";

export const DEFAULT_HEALTH_PATHS: readonly string[] = [
  "/",
  "/tr/",
  "/openai/",
  "/tr/openai/",
  "/pricing/",
  "/tr/pricing/",
  "/models/",
  "/tr/models/",
  "/blog/",
  "/tr/blog/",
  "/compare/",
  "/about/",
  "/tr/about/",
];

export interface HealthConfig {
  /** Site origin, e.g. https://openai.com.tr */
  origin: string;
  paths: readonly string[];
  timeoutMs: number;
  attempts: number;
  retryDelayMs: number;
  /** How many pre-deploy sitemap URLs to GET (all are checked for presence in the new sitemap). */
  sitemapSample: number;
}

export interface HealthReport {
  ok: boolean;
  failures: string[];
  checked: number;
  sitemapUrls: string[];
  at: string;
}

export interface SiteHealth {
  liveVersion(): Promise<string | null>;
  sitemapUrls(): Promise<string[] | null>;
  check(opts?: { preSitemap?: readonly string[] }): Promise<HealthReport>;
}

const VERSION_RE = /^[0-9a-f]{7,40}$/;

export class HttpSiteHealth implements SiteHealth {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly cfg: HealthConfig,
    deps: { fetchFn?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async get(path: string): Promise<{ status: number; text: string; robotsHeader: string | null } | { error: string }> {
    const url = new URL(path, this.cfg.origin);
    try {
      const res = await this.fetchFn(url, { redirect: "manual", signal: AbortSignal.timeout(this.cfg.timeoutMs), headers: { "cache-control": "no-cache", "user-agent": "model-ledger-agent-health/1" } });
      const text = (await res.text()).slice(0, 5 * 1024 * 1024);
      return { status: res.status, text, robotsHeader: res.headers?.get?.("x-robots-tag") ?? null };
    } catch (e) {
      return { error: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) };
    }
  }

  async liveVersion(): Promise<string | null> {
    const r = await this.get(`/version.txt?t=${Date.now()}`);
    if ("error" in r || r.status !== 200) return null;
    const v = r.text.trim().toLowerCase();
    return VERSION_RE.test(v) ? v : null;
  }

  async sitemapUrls(): Promise<string[] | null> {
    const r = await this.get("/sitemap.xml");
    if ("error" in r || r.status !== 200 || xmlError(r.text)) return null;
    if (/<sitemapindex\b/i.test(r.text)) {
      const out: string[] = [];
      for (const loc of locsOf(r.text).slice(0, 50)) {
        const n = await this.get(new URL(loc).pathname);
        if ("error" in n || n.status !== 200 || xmlError(n.text)) return null;
        out.push(...locsOf(n.text));
      }
      return [...new Set(out)].sort();
    }
    return [...new Set(locsOf(r.text))].sort();
  }

  /** The not-found documents the live site serves (an unknown URL in each tree), for the soft-404 check. */
  private async notFoundProbe(failures: string[]): Promise<{ fingerprints: Set<string>; bodies: Set<string> }> {
    const fingerprints = new Set<string>();
    const bodies = new Set<string>();
    for (const prefix of ["/", "/tr/"]) {
      const probe = `${prefix}__model-ledger-health-${Date.now().toString(36)}/`;
      const r = await this.get(probe);
      if ("error" in r) continue;
      if (r.status === 200) failures.push(`${prefix}: an unknown URL answers 200 (soft 404)`);
      if (r.status === 200 || r.status === 404) {
        const f = pageFacts(r.text, probe, this.cfg.origin);
        if (f.title || f.h1.length) fingerprints.add(fingerprint(f));
        if (r.text.trim()) bodies.add(r.text.trim());
      }
    }
    return { fingerprints, bodies };
  }

  /** The shared page checks (site-scan.ts pageProblems) plus the live-only ones. */
  private judgePage(p: string, r: { text: string; robotsHeader: string | null }, notFound: { fingerprints: Set<string>; bodies: Set<string> }, failures: string[]): PageFacts {
    const origin = this.cfg.origin.replace(/\/$/, "");
    const f = pageFacts(r.text, p, origin);
    if (notFound.bodies.has(r.text.trim()) || ((f.title || f.h1.length) && notFound.fingerprints.has(fingerprint(f)))) failures.push(`${p}: soft 404 (answers 200 with the not-found page)`);
    for (const x of pageProblems(f, origin)) failures.push(`${p}: ${x}`);
    if (r.robotsHeader && /\bnoindex\b|\bnone\b/i.test(r.robotsHeader)) failures.push(`${p}: X-Robots-Tag ${r.robotsHeader.slice(0, 80)}`);
    return f;
  }

  private async once(preSitemap: readonly string[]): Promise<HealthReport> {
    const failures: string[] = [];
    let checked = 0;
    const origin = this.cfg.origin.replace(/\/$/, "");
    const notFound = await this.notFoundProbe(failures);
    for (const p of this.cfg.paths) {
      checked++;
      const r = await this.get(p);
      if ("error" in r) {
        failures.push(`${p}: ${r.error}`);
        continue;
      }
      if (r.status !== 200) {
        failures.push(`${p}: status ${r.status}`);
        continue;
      }
      const f = this.judgePage(p, r, notFound, failures);
      if (f.h1.length !== 1) failures.push(`${p}: ${f.h1.length} h1`);
      else if (!f.h1[0]!.trim()) failures.push(`${p}: empty h1`);
      if (f.jsonLdBlocks === 0 || f.jsonLdValid !== f.jsonLdBlocks) failures.push(`${p}: JSON-LD ${f.jsonLdValid}/${f.jsonLdBlocks} valid`);
    }
    const robots = await this.get("/robots.txt");
    checked++;
    if ("error" in robots || robots.status !== 200) failures.push(`/robots.txt: ${"error" in robots ? robots.error : `status ${robots.status}`}`);
    else if (!/^\s*user-agent:/im.test(robots.text) || !/^\s*sitemap:\s*https?:\/\//im.test(robots.text)) failures.push("/robots.txt: no User-agent or Sitemap line");
    for (const feed of ["/feed.xml", "/tr/feed.xml"]) {
      checked++;
      const r = await this.get(feed);
      if ("error" in r || r.status !== 200) failures.push(`${feed}: ${"error" in r ? r.error : `status ${r.status}`}`);
      else {
        const c = feedCheck(r.text);
        if (!c.ok) failures.push(`${feed}: ${c.error}`);
        for (const claim of [...new Set(feedTexts(r.text).flatMap((t) => affiliationClaims(t)))].slice(0, 5)) failures.push(`${feed}: affiliation claim: «${claim.slice(0, 160)}»`);
      }
    }
    // llms.txt (read by AI crawlers): no claim; a missing file is not a failure here (check:html requires it).
    for (const file of ["/llms.txt", "/tr/llms.txt"]) {
      const r = await this.get(file);
      if ("error" in r || r.status !== 200) continue;
      checked++;
      for (const claim of affiliationClaims(r.text).slice(0, 5)) failures.push(`${file}: affiliation claim: «${claim.slice(0, 160)}»`);
    }
    checked++;
    const urls = await this.sitemapUrls();
    if (!urls) failures.push("/sitemap.xml: missing or malformed");
    else if (urls.length === 0) failures.push("/sitemap.xml: no URLs");
    else {
      const now = new Set(urls);
      const missing = preSitemap.filter((u) => !now.has(u));
      for (const u of missing.slice(0, 20)) failures.push(`sitemap lost ${u}`);
      // A spread sample of the pre-deploy URLs must still answer 200.
      const step = Math.max(1, Math.floor(preSitemap.length / Math.max(1, this.cfg.sitemapSample)));
      for (let i = 0; i < preSitemap.length && i / step < this.cfg.sitemapSample; i += step) {
        let path: string;
        try {
          const u = new URL(preSitemap[i]!);
          if (u.origin !== origin) continue;
          path = u.pathname;
        } catch {
          continue;
        }
        checked++;
        const r = await this.get(path);
        if ("error" in r || r.status !== 200) failures.push(`${path}: ${"error" in r ? r.error : `status ${r.status}`}`);
        else if (!this.cfg.paths.includes(path)) this.judgePage(path, r, notFound, failures);
      }
    }
    return { ok: failures.length === 0, failures: failures.slice(0, 60), checked, sitemapUrls: urls ?? [], at: new Date().toISOString() };
  }

  async check(opts: { preSitemap?: readonly string[] } = {}): Promise<HealthReport> {
    let last: HealthReport | null = null;
    for (let i = 0; i < Math.max(1, this.cfg.attempts); i++) {
      last = await this.once(opts.preSitemap ?? []);
      if (last.ok) return last;
      if (i + 1 < this.cfg.attempts) await this.sleep(this.cfg.retryDelayMs);
    }
    return last!;
  }
}

/** Scripted SiteHealth for tests and the eval scenario. */
export class FakeSiteHealth implements SiteHealth {
  versions: Array<string | null> = [];
  version: string | null = null;
  reports: HealthReport[] = [];
  sitemap: string[] = ["https://openai.com.tr/", "https://openai.com.tr/tr/"];
  readonly calls: string[] = [];

  async liveVersion(): Promise<string | null> {
    this.calls.push("version");
    if (this.versions.length) this.version = this.versions.shift()!;
    return this.version;
  }
  async sitemapUrls(): Promise<string[] | null> {
    this.calls.push("sitemap");
    return [...this.sitemap];
  }
  async check(opts: { preSitemap?: readonly string[] } = {}): Promise<HealthReport> {
    this.calls.push(`check:${opts.preSitemap?.length ?? 0}`);
    return this.reports.length ? this.reports.shift()! : { ok: true, failures: [], checked: 1, sitemapUrls: this.sitemap, at: new Date(0).toISOString() };
  }
}

export const healthy = (): HealthReport => ({ ok: true, failures: [], checked: 1, sitemapUrls: [], at: new Date(0).toISOString() });
export const unhealthy = (...failures: string[]): HealthReport => ({ ok: false, failures, checked: 1, sitemapUrls: [], at: new Date(0).toISOString() });

/** Title and h1 of a page: how the not-found document is recognised when served with 200. */
const fingerprint = (f: PageFacts): string => `${(f.title ?? "").trim().toLowerCase()}\n${f.h1.map((h) => h.trim().toLowerCase()).join("|")}`;
