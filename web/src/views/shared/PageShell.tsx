import type { ReactNode } from "react";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { MAIN_ID } from "./layout";
import { getDictionary, otherLang, type Lang } from "@/lib/i18n";
import { feedPath } from "@/lib/seo/feed";
import { alternateLangUrl, blogUrl, homeUrl, modelsUrl, compareIndexUrl, pricingUrl, staticPageUrl, type PageRef } from "@/lib/routes";
import { StructuredData } from "@/components/StructuredData";
import { pageGraph, type StructuredDataExtras } from "./structured-data";

export type PageShellProps = StructuredDataExtras & {
  lang: Lang;
  /** Identity of the current page; drives the language switcher. */
  page: PageRef;
  children: ReactNode;
  /**
   * "page" (default) renders the full-width footer. "none" omits it, for
   * layouts that render `SiteFooter variant="sidebar"` themselves (home).
   */
  footer?: "page" | "none";
};

/** Footer links, shared with views that render the sidebar footer variant. */
export function footerLinks(lang: Lang) {
  const t = getDictionary(lang);
  return [
    // The article archive: every article stays within two clicks of any page.
    { label: t.blog.title, href: blogUrl(lang) },
    { label: t.nav.about, href: staticPageUrl(lang, "about") },
    { label: t.nav.methodology, href: staticPageUrl(lang, "methodology") },
    { label: t.nav.corrections, href: staticPageUrl(lang, "corrections") },
    { label: t.footer.rss, href: feedPath(lang), type: "application/rss+xml" },
  ];
}

/** Language switcher: links to the same page in the other language, else to that language's home. */
export function LanguageSwitcher({ lang, page }: { lang: Lang; page: PageRef }) {
  const target = otherLang(lang);
  const href = alternateLangUrl(lang, page) ?? homeUrl(target);
  // Plain <a>: the two languages are separate root layouts, so this is always
  // a full page load anyway, and there is nothing to prefetch.
  return (
    <a href={href} lang={target} hrefLang={target} className="inline-flex min-h-11 items-center hover:text-ink">
      {getDictionary(lang).langNativeName[target]}
    </a>
  );
}

/**
 * Site chrome (header + footer) around a page. Every view renders its content
 * inside this, including its own `<main>` (the home page puts an `<aside>`
 * next to `<main>`, so the shell does not impose one).
 */
export function PageShell({ lang, page, children, footer = "page", crumbs, listItems }: PageShellProps) {
  const t = getDictionary(lang);
  return (
    <>
      <a
        href={`#${MAIN_ID}`}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-white focus:px-4 focus:py-3 focus:text-sm focus:font-medium focus:shadow-lg"
      >
        {t.nav.skip}
      </a>
      <SiteHeader
        siteName={t.siteName}
        homeHref={homeUrl(lang)}
        navLabel={t.nav.label}
        nav={[
          { label: t.nav.models, href: modelsUrl(lang) },
          { label: t.nav.compare, href: compareIndexUrl(lang) },
          { label: t.nav.pricing, href: pricingUrl(lang) },
          { label: t.nav.about, href: staticPageUrl(lang, "about") },
        ]}
        languageSwitcher={<LanguageSwitcher lang={lang} page={page} />}
      />
      {children}
      {footer === "page" ? (
        <SiteFooter
          notice={t.footer.notice}
          disclaimer={t.footer.disclaimer}
          links={footerLinks(lang)}
          navLabel={t.footer.navLabel}
        />
      ) : null}
      <StructuredData graph={pageGraph(lang, page, { crumbs, listItems })} />
    </>
  );
}
