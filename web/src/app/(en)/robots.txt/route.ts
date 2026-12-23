import { buildRobotsTxt } from "@/lib/seo/robots";
import { siteUrl } from "@/lib/routes";

export const dynamic = "force-static";

export function GET() {
  return new Response(buildRobotsTxt(siteUrl()), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
