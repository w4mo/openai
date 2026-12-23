/**
 * RSS 2.0, RSS 1.0 (RDF) and Atom parsing without dependencies. Entries are identified by
 * GUID/id, falling back to the link; links lose tracking parameters. A body that is not a
 * feed (an HTML error or challenge page served with 200) is a parse error, never "no entries".
 */
import { decodeEntities, stripTracking } from "./extract.js";
import type { FeedEntry } from "./types.js";

export class FeedParseError extends Error {}

const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;

function text(raw: string | undefined): string {
  if (raw === undefined) return "";
  const unwrapped = raw.replace(CDATA, (_m, c: string) => c);
  const hadCdata = unwrapped !== raw;
  // Escaped markup (entity-encoded or CDATA-wrapped HTML) is stripped after decoding.
  const decoded = hadCdata ? unwrapped : decodeEntities(unwrapped);
  return decodeEntities(decoded.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function tag(block: string, name: string): string | undefined {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}\\s*>`, "i").exec(block);
  return m?.[1];
}

function atomLink(block: string): string {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1] ?? "");
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  const href = pick ? /href=["']([^"']+)["']/i.exec(pick)?.[1] : undefined;
  return href ? decodeEntities(href) : "";
}

function parseDate(raw: string): Date | null {
  if (!raw) return null;
  const d = new Date(raw.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The identity of a link for "have we seen this item": tracking parameters and fragment
 * dropped, host lower-cased (and default port removed by the URL parser), repeated and
 * trailing slashes removed, query parameters sorted. Not a URL to fetch.
 */
export function normalizeLink(raw: string): string {
  try {
    const u = new URL(stripTracking(raw));
    u.hash = "";
    u.searchParams.sort();
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "") || "/";
    return u.toString();
  } catch {
    return raw.trim();
  }
}

/** Identity of a feed entry: its GUID/id first; without one, the normalised link. */
export function entryIdentity(e: Pick<FeedEntry, "id" | "link">): string {
  return e.id && e.id !== e.link ? `guid:${e.id}` : `link:${normalizeLink(e.link || e.id)}`;
}

export function parseFeed(xml: string, maxSummary = 600): FeedEntry[] {
  const head = xml.slice(0, 2000).toLowerCase();
  const isAtom = /<feed\b/.test(head) || /<feed\b/.test(xml.slice(0, 20000).toLowerCase());
  const isRss = /<rss\b|<rdf:rdf\b|<channel\b/.test(head);
  if (!isAtom && !isRss) throw new FeedParseError("not an RSS/Atom document");
  const re = isAtom && !/<rss\b/.test(head) ? /<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/gi : /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi;
  const out: FeedEntry[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(re)) {
    const block = m[1] ?? "";
    const rawLink = isAtom && !/<rss\b/.test(head) ? atomLink(block) : text(tag(block, "link")) || atomLink(block);
    const link = rawLink ? stripTracking(rawLink) : "";
    const guid = text(tag(block, "guid") ?? tag(block, "id"));
    const id = guid || link;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = text(tag(block, "title"));
    const when = text(tag(block, "pubDate") ?? tag(block, "published") ?? tag(block, "updated") ?? tag(block, "dc:date"));
    const summary = text(tag(block, "description") ?? tag(block, "summary") ?? tag(block, "content:encoded") ?? tag(block, "content")).slice(0, maxSummary);
    out.push({ id, link, title, publishedAt: parseDate(when), summary });
  }
  return out;
}
