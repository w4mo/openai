import "server-only";
import type { Metadata } from "next";
import type { Lang } from "@/lib/i18n";
import { ogImageFor } from "@/lib/og";
import { buildMetadata, type PageMeta } from "./metadata";

/**
 * What every view's `generateMetadata` calls: `buildMetadata` with the page's
 * share image from `ogImageFor(lang, meta.page)`. Both read the same
 * `PageRef`, so every exported page carries `og:image` (with width, height
 * and alt), `twitter:image` and a `summary_large_image` card, pointing at a
 * PNG that `postbuild` writes for exactly that page. `buildMetadata` itself
 * stays pure (no content store) for its unit tests.
 */
export function pageMetadata(lang: Lang, meta: Omit<PageMeta, "image">): Metadata {
  return buildMetadata(lang, { ...meta, image: ogImageFor(lang, meta.page) });
}
