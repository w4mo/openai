/**
 * Deterministic pre-check for company hub overviews (content/hubs/{en,tr}/{company}.mdx),
 * run by the content pipeline before the verifier is asked and again by the publisher on
 * the exact bytes it stages. A hub is the company page's long-form overview and carries the
 * site's statement of independence, so a run may refresh it but never:
 *
 *  - create or delete a hub (hubs are added and removed by people), or hide it (draft: true);
 *  - change its `lang` or `company`;
 *  - shrink the body by more than the configured fraction of its words (default 30%);
 *  - lose the independence statement (the site, "independent" and "not affiliated with
 *    <the hub's company>" in English; "bağımsız" + "<company> ile bağlantılı değil" /
 *    "bağlantısı yok" in Turkish; see policy/affiliation.ts), move it out of the section it
 *    was in (same `##` heading), or drop it from the description;
 *  - claim affiliation, partnership, endorsement or official status for the site, anywhere
 *    in its public text (frontmatter strings included; policy/affiliation.ts);
 *
 * Frontmatter is read with the site's own YAML parser and options (util/frontmatter.ts), so
 * "draft: True" or a block-scalar summary item is seen as the site will render it.
 *  - lose sources: the count may not fall, and at most `maxRemovedSources` URLs (default 1)
 *    may be replaced;
 *  - be changed without bumping `updatedAt` (to `today` when given), or leave any source's
 *    `retrievedAt` different from the new `updatedAt` (a refresh re-fetches every source, so
 *    both dates move together).
 *
 * Everything else (new sections, reworded text, new figures) passes this check and still
 * needs the verifier's approval of the exact content.
 */
import { readFrontmatter } from "../util/frontmatter.js";
import { contentAffiliationClaims, contentFileAffiliationClaims, hasIndependenceStatement, mentionsIndependence } from "./affiliation.js";
import { say } from "../reasons/catalog.js";

export const HUB_RE = /^content\/hubs\/(en|tr)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.mdx$/;
export const isHubPath = (p: string): boolean => HUB_RE.test(p);

export interface HubCheckOptions {
  /** Largest accepted loss of body words, as a fraction (0.3 = at most 30% fewer words). */
  maxShrink: number;
  /** Source URLs that may be replaced in one refresh. */
  maxRemovedSources: number;
  /** YYYY-MM-DD the new updatedAt must equal (the pipeline's today); unchecked when absent. */
  today?: string;
}

export const DEFAULT_HUB_CHECK: HubCheckOptions = { maxShrink: 0.3, maxRemovedSources: 1 };

export type HubCheck = { ok: true } | { ok: false; reasons: string[] };

interface ParsedHub {
  fm: Record<string, unknown>;
  body: string;
  sources: Array<{ url: string; retrievedAt: string }>;
}

/** Parsed with the site's own YAML parser and options (util/frontmatter.ts): what the site renders is what is checked. */
function parse(text: string): ParsedHub | null {
  const parsed = readFrontmatter(text);
  if (!parsed) return null;
  const fm = parsed.data;
  const sources = (Array.isArray(fm.sources) ? fm.sources : []).flatMap((s) =>
    s && typeof s === "object" && !Array.isArray(s) ? [{ url: String((s as Record<string, unknown>).url ?? ""), retrievedAt: String((s as Record<string, unknown>).retrievedAt ?? "") }] : [],
  );
  return { fm, body: parsed.body, sources };
}

const words = (s: string): number => (s.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? []).length;

/** `##` sections: heading text -> body text. */
function sections(body: string): Map<string, string> {
  const out = new Map<string, string>();
  let head = "";
  let buf: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      out.set(head, buf.join("\n"));
      head = h[1]!;
      buf = [];
    } else buf.push(line);
  }
  out.set(head, buf.join("\n"));
  return out;
}

/**
 * A whole hub file's affiliation claims, as checkHubChange judges them (frontmatter parsed, source
 * titles with their URL and publisher, the body as text). The text rule (affiliationClaims) is not
 * re-exported here: run on a whole file it judges a covered company's own source title as the
 * site's words.
 */
export { contentFileAffiliationClaims };

/** The `##` heading of the section holding the independence statement (naming `company` when given), or null if there is none. */
export function independenceSection(body: string, lang: "en" | "tr", company?: string): string | null {
  for (const [head, text] of sections(body)) if (hasIndependenceStatement(text, lang, company)) return head;
  return null;
}

export function checkHubChange(path: string, oldText: string | null, newText: string | null, opts: HubCheckOptions = DEFAULT_HUB_CHECK): HubCheck {
  const m = HUB_RE.exec(path);
  if (!m) return { ok: false, reasons: [say("hub/not-hub-path", { path })] };
  const lang = m[1] as "en" | "tr";
  if (newText === null) return { ok: false, reasons: [say("hub/deleted")] };
  if (oldText === null) return { ok: false, reasons: [say("hub/created")] };
  if (newText.trim() === "") return { ok: false, reasons: [say("hub/emptied")] };
  const before = parse(oldText);
  const after = parse(newText);
  if (!after) return { ok: false, reasons: [say("hub/no-frontmatter")] };
  if (!before) return { ok: true }; // nothing to compare against; the site's gate validates it
  const reasons: string[] = [];
  const s = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));

  for (const key of ["lang", "company"]) if (s(before.fm[key]) !== s(after.fm[key])) reasons.push(say("field/changed", { field: key }));
  if (after.fm.draft === true && before.fm.draft !== true) reasons.push(say("hub/hidden"));

  const wb = words(before.body);
  const wa = words(after.body);
  if (wb > 0 && wa < wb * (1 - opts.maxShrink)) reasons.push(say("hub/shrank", { before: wb, after: wa, percent: Math.round(opts.maxShrink * 100) }));

  // The statement must name the covered company (the hub's own `company`) and the site.
  const company = s(before.fm.company) || m[2]!;
  const head = independenceSection(before.body, lang, company);
  if (head !== null) {
    const now = sections(after.body);
    if (!now.has(head)) reasons.push(say("hub/independence-section-removed", { section: head || "(lead)" }));
    else if (!hasIndependenceStatement(now.get(head)!, lang, company)) {
      reasons.push(say("hub/independence-statement-removed", { section: head || "(lead)", company }));
    }
  } else if (mentionsIndependence(before.body, lang) && !mentionsIndependence(after.body, lang)) {
    reasons.push(say("hub/independence-removed"));
  }
  const descBefore = s(before.fm.description);
  const descAfter = s(after.fm.description);
  if (mentionsIndependence(descBefore, lang) && !mentionsIndependence(descAfter, lang)) {
    reasons.push(say("hub/description-independence-removed"));
  }
  for (const c of contentAffiliationClaims(after.fm, after.body, lang)) reasons.push(say("affiliation/claim", { claim: c }));

  const urlsBefore = new Set(before.sources.map((x) => x.url));
  const urlsAfter = new Set(after.sources.map((x) => x.url));
  if (after.sources.length < before.sources.length) reasons.push(say("hub/sources-fell", { before: before.sources.length, after: after.sources.length }));
  const removed = [...urlsBefore].filter((u) => !urlsAfter.has(u));
  if (removed.length > opts.maxRemovedSources) reasons.push(say("hub/sources-removed", { count: removed.length, max: opts.maxRemovedSources, urls: removed.slice(0, 5).join(", ") }));

  if (oldText !== newText) {
    const ub = s(before.fm.updatedAt);
    const ua = s(after.fm.updatedAt);
    // A hub already dated today (edited by a person earlier the same day) cannot get a later
    // date: today is a valid refresh date then (live hub refresh, 2026-12-22).
    if (!(ua > ub) && !(opts.today && ua === opts.today && ub === opts.today)) reasons.push(say("hub/updated-at-not-bumped", { before: ub, after: ua || "missing" }));
    else if (opts.today && ua !== opts.today) reasons.push(say("hub/updated-at-not-today", { today: opts.today, got: ua }));
    const stale = after.sources.filter((x) => x.retrievedAt !== ua).map((x) => x.url);
    if (stale.length > 0) reasons.push(say("hub/retrieved-at-stale", { count: stale.length, updatedAt: ua, urls: stale.slice(0, 3).join(", ") }));
  }
  return reasons.length ? { ok: false, reasons: [...new Set(reasons)] } : { ok: true };
}
