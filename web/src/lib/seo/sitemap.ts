import { siteUrl } from "@/lib/routes";
import { emitDateTime } from "@/lib/site-dates";
import { alternatesOf, indexablePages, type SitePage } from "@/lib/site-pages";
import { XML_DECL, xmlEscape } from "./xml";

/** Google's limit per sitemap file (also 50 MB uncompressed): https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap */
export const SITEMAP_MAX_URLS = 50_000;
/** URLs per chunk once the site outgrows one file; well under both limits (each entry carries its hreflang alternates). */
export const SITEMAP_CHUNK_URLS = 25_000;

const NS = "http://www.sitemaps.org/schemas/sitemap/0.9";

/** URL of chunk `n` (1-based), always under the sitemap's own directory so it is a static-export file. */
export const sitemapChunkPath = (n: number): string => `/sitemaps/sitemap-${n}.xml`;
export const sitemapChunkFile = (n: number): string => `sitemap-${n}.xml`;

/** Sitemap options; `now` is the build instant (no `lastmod` is ever after it). */
export interface SitemapOptions {
  now?: number;
}

// `lastmod` is the start of the content date's day in Europe/Istanbul with its offset (lib/site-dates.ts):
// "today" in Istanbul is never a future date to a crawler reading it in UTC.
const lastmodOf = (date: string, now: number) => emitDateTime(date, now);

function urlEntry(page: SitePage, now: number): string {
  const lines = [`    <loc>${xmlEscape(page.url)}</loc>`];
  if (page.lastmod) lines.push(`    <lastmod>${lastmodOf(page.lastmod, now)}</lastmod>`);
  for (const alt of alternatesOf(page)) {
    lines.push(`    <xhtml:link rel="alternate" hreflang="${alt.hreflang}" href="${xmlEscape(alt.url)}" />`);
  }
  return `  <url>\n${lines.join("\n")}\n  </url>`;
}

function urlset(pages: readonly SitePage[], now: number): string {
  return `${XML_DECL}
<urlset xmlns="${NS}" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${pages.map((p) => urlEntry(p, now)).join("\n")}
</urlset>
`;
}

/** Indexable pages split into chunks (a single chunk while they fit one sitemap file). */
export function sitemapChunks(pages: readonly SitePage[]): SitePage[][] {
  const list = indexablePages(pages);
  if (list.length <= SITEMAP_MAX_URLS) return [list];
  const out: SitePage[][] = [];
  for (let i = 0; i < list.length; i += SITEMAP_CHUNK_URLS) out.push(list.slice(i, i + SITEMAP_CHUNK_URLS));
  return out;
}

/** True once the site needs a sitemap index (more than one chunk). */
export const needsSitemapIndex = (pages: readonly SitePage[]): boolean => sitemapChunks(pages).length > 1;

function indexXml(chunks: readonly SitePage[][], origin: string, now: number): string {
  const entries = chunks.map((chunk, i) => {
    const lastmod = chunk.map((p) => p.lastmod).filter((d): d is string => !!d).sort().at(-1);
    return `  <sitemap>\n    <loc>${xmlEscape(origin + sitemapChunkPath(i + 1))}</loc>${lastmod ? `\n    <lastmod>${lastmodOf(lastmod, now)}</lastmod>` : ""}\n  </sitemap>`;
  });
  return `${XML_DECL}
<sitemapindex xmlns="${NS}">
${entries.join("\n")}
</sitemapindex>
`;
}

/**
 * The document served at /sitemap.xml (the one URL robots.txt and Search Console use): a plain `<urlset>`
 * while the indexable pages fit one file (<= 50,000), otherwise a `<sitemapindex>` pointing at
 * `/sitemaps/sitemap-N.xml` (see `buildSitemapChunkXml`). Pure; the enumeration is `listSitePages()`.
 */
export function buildSitemapXml(pages: readonly SitePage[], { now = Date.now() }: SitemapOptions = {}): string {
  const chunks = sitemapChunks(pages);
  if (chunks.length === 1) return urlset(chunks[0]!, now);
  return indexXml(chunks, siteUrl(), now);
}

/** Chunk `n` (1-based) of a site that needs an index; undefined when there is no such chunk. */
export function buildSitemapChunkXml(pages: readonly SitePage[], n: number, { now = Date.now() }: SitemapOptions = {}): string | undefined {
  const chunks = sitemapChunks(pages);
  if (chunks.length < 2) return undefined;
  const chunk = chunks[n - 1];
  return chunk ? urlset(chunk, now) : undefined;
}
