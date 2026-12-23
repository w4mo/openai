import { buildLlmsTxt } from "@/lib/seo/llms";
import { listSitePages } from "@/lib/site-pages";

export const dynamic = "force-static";

export function GET() {
  return new Response(buildLlmsTxt("en", listSitePages()), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
