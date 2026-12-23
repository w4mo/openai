import { buildSitemapXml } from "@/lib/seo/sitemap";
import { listSitePages } from "@/lib/site-pages";

// Static export: rendered once at build time into out/sitemap.xml.
export const dynamic = "force-static";

export function GET() {
  return new Response(buildSitemapXml(listSitePages()), {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
}
