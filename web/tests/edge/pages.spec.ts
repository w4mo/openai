/**
 * Suite B, the suite-A page checks (load, structure, forbidden strings, overflow
 * at 375/768/1024/1440, axe, links) and the 404 checks on every fixture build.
 * The volume fixture's 120 generated posts share one template, so only list
 * pages and three posts per language are checked there (all pages for the others).
 */
import { getDictionary } from "@/lib/i18n";
import { defineNotFoundChecks, definePageChecks, type SitePage } from "../support/site";
import { fixture, SUCCESS_FIXTURES } from "./site";

function sample(pages: SitePage[]): SitePage[] {
  const nonPosts = pages.filter((p) => p.type !== "post");
  const posts = (["en", "tr"] as const).flatMap((l) => pages.filter((p) => p.type === "post" && p.lang === l).slice(0, 3));
  return [...nonPosts, ...posts];
}

for (const fx of SUCCESS_FIXTURES) {
  const { build, origin, pages } = fixture(fx.name);
  definePageChecks({
    label: `fixture ${fx.name}`,
    origin,
    pages: fx.name === "volume" ? sample(pages) : pages,
    extraForbidden: ["null"],
  });
  defineNotFoundChecks({
    label: `fixture ${fx.name}`,
    origin,
    outDir: build.outDir,
    texts: { en: getDictionary("en").pages.notFound, tr: getDictionary("tr").pages.notFound },
  });
}
