/**
 * Social share image of a page, for `og:image` / `twitter:image`.
 *
 *   const img = ogImageFor(lang, page);   // { url, width: 1200, height: 630, alt }
 *
 * Always valid: pages without a dedicated image (home, topics, static pages,
 * unknown refs) get the language default. The PNG files are produced by the
 * `postbuild` step (scripts/generate-og.ts) from the same plan this helper
 * reads, so the file is in `out/` for every page the site exports.
 */
import "server-only";
import type { Lang } from "@/lib/content/langs";
import { getContentStore } from "@/lib/content/store";
import { OG_HEIGHT, OG_WIDTH } from "@/lib/og-paths";
import { cardFor, defaultCard } from "@/lib/og/plan";
import { absoluteUrl, type PageRef } from "@/lib/routes";

export type OgImage = { url: string; width: 1200; height: 630; alt: string };

export function ogImageFor(lang: Lang, ref: PageRef): OgImage {
  const card = cardFor(getContentStore(), lang, ref) ?? defaultCard(lang);
  return { url: absoluteUrl(card.path), width: OG_WIDTH, height: OG_HEIGHT, alt: card.alt };
}
