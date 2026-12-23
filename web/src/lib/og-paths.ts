/**
 * Where the social share image of a page lives. Pure (no Node imports), so the
 * helper `ogImageFor` (src/lib/og.ts), the generator (scripts/generate-og.ts)
 * and the tests agree on one naming scheme.
 *
 * Files are written under `out/og/` by the `postbuild` step and named after
 * the page, so unchanged pages keep their file name and bytes:
 *
 *   /og/{lang}/blog/{slug}.png        article
 *   /og/{lang}/company/{slug}.png     company page
 *   /og/{lang}/model/{slug}.png       model page
 *   /og/{lang}/compare/{slug}.png     comparison page
 *   /og/{lang}/models.png  pricing.png  compare.png  blog.png   section pages
 *   /og/{lang}/default.png            everything else (home, topics, static pages, 404)
 *
 * Continuation pages of a paginated list (`.../page/{n}/`) reuse the image of
 * the list's first page: the path ignores `pageNumber`.
 */
import type { Lang } from "@/lib/content/langs";
import type { PageRef } from "@/lib/routes";

export const OG_WIDTH = 1200 as const;
export const OG_HEIGHT = 630 as const;
/** Byte budget per image (enforced by scripts/check-html.mjs). */
export const OG_MAX_BYTES = 300 * 1024;

export const ogDefaultPath = (lang: Lang) => `/og/${lang}/default.png`;

/**
 * Root-relative path of the dedicated image of `ref` in `lang`, or null when
 * the page has none and uses the language default.
 */
export function ogDedicatedPath(lang: Lang, ref: PageRef): string | null {
  switch (ref.type) {
    case "post": {
      const version = [ref.post, ref.translation].find((p) => p?.lang === lang);
      return version ? `/og/${lang}/blog/${version.slug}.png` : null;
    }
    case "company":
      return `/og/${lang}/company/${ref.slug}.png`;
    case "model":
      return `/og/${lang}/model/${ref.slug}.png`;
    case "compare":
      return `/og/${lang}/compare/${ref.slug}.png`;
    case "models":
      return `/og/${lang}/models.png`;
    case "pricing":
      return `/og/${lang}/pricing.png`;
    case "compareIndex":
      return `/og/${lang}/compare.png`;
    case "blog":
      return `/og/${lang}/blog.png`;
    case "home":
    case "topic":
    case "static":
    case "notFound":
      return null;
  }
}

/** Path of the image `ogImageFor` will point at: the dedicated one, else the language default. */
export const ogPathFor = (lang: Lang, ref: PageRef): string => ogDedicatedPath(lang, ref) ?? ogDefaultPath(lang);
