/**
 * robots.txt (RFC 9309 subset): groups by User-agent, Allow/Disallow with `*` and `$`,
 * longest matching rule wins and Allow wins a tie. Our group is the one whose user-agent is
 * exactly our product token (case-insensitive); otherwise the `*` group. A missing file (4xx) allows everything; an unreachable
 * one (5xx, network) is reported so the caller skips the source this scan instead of guessing.
 */
import { FetchFailure, ROBOTS_TOKEN, type SafeFetcher } from "./fetcher.js";

interface Rule {
  allow: boolean;
  pattern: string;
}

export interface RobotsRules {
  rules: Rule[];
  crawlDelaySec: number | null;
}

export const ALLOW_ALL: RobotsRules = { rules: [], crawlDelaySec: null };

export function parseRobots(text: string, token = ROBOTS_TOKEN): RobotsRules {
  interface Group {
    agents: string[];
    rules: Rule[];
    delay: number | null;
  }
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === "allow" || field === "disallow") {
      // An empty Disallow means "allow everything"; it adds no rule.
      if (value) cur.rules.push({ allow: field === "allow", pattern: value });
    } else if (field === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) cur.delay = n;
    }
  }
  // RFC 9309 2.2.1: the group is the one whose user-agent value is OUR product token (compared
  // case-insensitively; a "/version" suffix is not part of the token). A name that merely is a
  // substring of the token ("bot", "ledger") is another crawler's group. Groups naming us are
  // combined; with none, the "*" groups are.
  const ours = (a: string): boolean => a.split("/")[0]!.trim() === token.toLowerCase();
  const named = groups.filter((g) => g.agents.some(ours));
  const chosen = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  return { rules: chosen.flatMap((g) => g.rules), crawlDelaySec: chosen.map((g) => g.delay).find((d) => d !== null) ?? null };
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp("^" + body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
  return re.test(path);
}

export function robotsAllows(robots: RobotsRules, pathAndQuery: string): boolean {
  let best: { len: number; allow: boolean } | null = null;
  for (const r of robots.rules) {
    if (!matches(r.pattern, pathAndQuery)) continue;
    const len = r.pattern.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

/** Caches robots.txt per origin for the lifetime of one scan. */
export class RobotsCache {
  private readonly byOrigin = new Map<string, Promise<RobotsRules>>();

  constructor(private readonly fetcher: SafeFetcher) {}

  /** Throws FetchFailure("robots_unavailable") when robots.txt could not be read reliably. */
  async rulesFor(origin: string): Promise<RobotsRules> {
    let p = this.byOrigin.get(origin);
    if (!p) {
      p = this.load(origin);
      this.byOrigin.set(origin, p);
    }
    return p;
  }

  async check(url: string): Promise<void> {
    const u = new URL(url);
    const rules = await this.rulesFor(u.origin);
    if (!robotsAllows(rules, u.pathname + u.search)) throw new FetchFailure("robots_disallowed", `blocked by ${u.origin}/robots.txt`);
  }

  private async load(origin: string): Promise<RobotsRules> {
    try {
      const res = await this.fetcher.fetch({ url: `${origin}/robots.txt`, accept: "text/plain,*/*;q=0.5" });
      return parseRobots(res.body ?? "");
    } catch (e) {
      if (e instanceof FetchFailure && e.kind === "http_error" && e.httpStatus !== null && e.httpStatus >= 400 && e.httpStatus < 500 && e.httpStatus !== 429) return ALLOW_ALL;
      if (e instanceof FetchFailure && e.kind === "url_refused") throw e;
      throw new FetchFailure("robots_unavailable", `robots.txt unavailable for ${origin}: ${(e as Error).message}`);
    }
  }
}
