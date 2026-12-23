import { buildRssFeed } from "@/lib/seo/feed";
import { indexablePosts, listSitePages } from "@/lib/site-pages";

export const dynamic = "force-static";

export function GET() {
  return new Response(buildRssFeed("en", indexablePosts("en", listSitePages())), {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
