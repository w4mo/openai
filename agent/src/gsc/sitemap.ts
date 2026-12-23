/**
 * Reads the site's own sitemap to know which URLs to inspect and how big the sitemap is.
 * Only <loc> entries are used (a sitemap index is followed one level). The sitemap is the
 * site's own content, but it is still treated as untrusted: size-capped, https only, and every
 * URL must belong to the Search Console property.
 */
import { sanitizePage } from "./sanitize.js";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_URLS = 10_000;
const MAX_CHILD_SITEMAPS = 10;

export function locsOf(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) out.push(decodeXml(m[1]!));
  return out;
}

const decodeXml = (s: string): string => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** True when the URL is https and under the property (domain property: that domain and subdomains). */
export function inProperty(url: string, property: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && !(property.startsWith("http://") && u.protocol === "http:")) return false;
  if (property.startsWith("sc-domain:")) {
    const d = property.slice("sc-domain:".length);
    return u.hostname === d || u.hostname.endsWith(`.${d}`);
  }
  return url.startsWith(property);
}

async function readText(fetchImpl: typeof fetch, url: string): Promise<string> {
  const res = await fetchImpl(url, { headers: { accept: "application/xml,text/xml" }, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`sitemap HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("sitemap too large");
  return text;
}

/** Distinct, sanitised URLs of the sitemap that are inside the property, in document order. */
export async function fetchSitemapUrls(sitemapUrl: string, property: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const root = await readText(fetchImpl, sitemapUrl);
  let locs: string[];
  if (/<sitemapindex[\s>]/i.test(root)) {
    locs = [];
    for (const child of locsOf(root).filter((u) => inProperty(u, property)).slice(0, MAX_CHILD_SITEMAPS)) locs.push(...locsOf(await readText(fetchImpl, child)));
  } else {
    locs = locsOf(root);
  }
  const seen = new Set<string>();
  for (const raw of locs) {
    const u = sanitizePage(raw);
    // A URL that sanitising had to change (control characters, over-long) is not inspected.
    if (u && u === raw.trim() && inProperty(u, property)) seen.add(u);
    if (seen.size >= MAX_URLS) break;
  }
  return [...seen];
}
