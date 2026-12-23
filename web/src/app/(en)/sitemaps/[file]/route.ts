import { buildSitemapChunkXml, needsSitemapIndex, sitemapChunkFile, sitemapChunks } from "@/lib/seo/sitemap";
import { listSitePages } from "@/lib/site-pages";
import { PLACEHOLDER_PARAM, staticParams } from "@/views/shared/params";

// Static export: sitemap chunks exist only when the site outgrows one sitemap file
// (more than 50,000 indexable URLs); /sitemap.xml is then the index that lists them.
// Until then the only param is the placeholder that `postbuild` prunes (an empty list is an
// error with output: export), so nothing is left under /sitemaps/.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  const pages = listSitePages();
  return staticParams("file", needsSitemapIndex(pages) ? sitemapChunks(pages).map((_, i) => sitemapChunkFile(i + 1)) : []);
}

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (file === PLACEHOLDER_PARAM) return new Response("", { headers: { "Content-Type": "application/xml; charset=utf-8" } });
  const n = Number(/^sitemap-(\d+)\.xml$/.exec(file)?.[1]);
  const xml = Number.isInteger(n) ? buildSitemapChunkXml(listSitePages(), n) : undefined;
  if (xml === undefined) return new Response("Not found", { status: 404 });
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
