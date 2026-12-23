import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import type { Lang } from "@/lib/i18n";
import { getDictionary } from "@/lib/i18n";
import { absoluteUrl, siteUrl } from "@/lib/routes";
import { feedPath } from "@/lib/seo/feed";
import "../globals.css";

/*
 * Shared `<html>`/`<body>` for every root layout. The site has several root
 * layouts (one per language tree) because `<html lang>`
 * must be right in the static HTML and there is no server to rewrite `/` to a
 * `[lang]` segment. Fonts and global CSS live here so every tree gets them.
 */

/*
 * Fonts are self-hosted and declared once in _shared/fonts.ts (next/font/local,
 * no network at build time); each root layout passes their classes in as
 * `fontClassName`.
 */

export const rootViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

/** Defaults for a language tree; pages override title/description via `buildMetadata`. */
export function rootMetadata(lang: Lang): Metadata {
  const t = getDictionary(lang);
  return {
    metadataBase: new URL(`${siteUrl()}/`),
    title: { default: t.siteName, template: `%s | ${t.siteName}` },
    description: t.siteDescription,
    applicationName: t.siteName,
  };
}

export function RootDocument({ lang, fontClassName, children }: { lang: Lang; fontClassName: string; children: ReactNode }) {
  return (
    <html lang={lang} className={fontClassName}>
      <head>
        {/* Feed discovery. In the document, not in `metadata.alternates`, which pages override for canonical/hreflang. */}
        <link rel="alternate" type="application/rss+xml" title={getDictionary(lang).siteName} href={absoluteUrl(feedPath(lang))} />
      </head>
      <body>{children}</body>
    </html>
  );
}
