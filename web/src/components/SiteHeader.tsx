import type { ReactNode } from "react";
import Link from "next/link";

export type NavItem = { label: string; href: string };

export type SiteHeaderProps = {
  siteName: string;
  homeHref: string;
  /** Omit both search props to hide the search box (e.g. until search exists). */
  searchLabel?: string;
  searchPlaceholder?: string;
  navLabel: string;
  nav: NavItem[];
  /** Language switcher link(s), rendered at the end of the nav row. */
  languageSwitcher?: ReactNode;
};

export function SiteHeader({
  siteName,
  homeHref,
  searchLabel,
  searchPlaceholder,
  navLabel,
  nav,
  languageSwitcher,
}: SiteHeaderProps) {
  return (
    <header className="border-b border-line">
      {/*
        Prefetch policy: only these header links (home + the four sections,
        the likeliest next clicks) keep Next's default viewport prefetch.
        Every other <Link> on the site has prefetch={false}: each prefetched
        link costs ~3 requests (route tree, page segment, document) after
        load, so a list page like /pricing/ or /blog/ would otherwise pull
        dozens of payloads nobody asked for. Those links still navigate
        client-side; the payload is fetched on click. Guarded by
        src/components/__tests__/prefetch-policy.test.ts.
      */}
      {/*
        Below md the wordmark and language switch share the first row and the
        full nav gets its own row underneath (one `<nav>`, no JS menu). From md
        everything sits on one line.
      */}
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 px-6 md:h-16 md:flex-nowrap">
        <Link
          href={homeHref}
          className="inline-flex min-h-14 items-center font-serif text-2xl font-bold tracking-tight md:min-h-0"
        >
          {siteName}
        </Link>
        {searchLabel ? (
          <label className="hidden sm:block">
            <span className="sr-only">{searchLabel}</span>
            <input
              type="search"
              placeholder={searchPlaceholder}
              className="w-56 rounded-full bg-chip px-4 py-2 text-sm placeholder:text-soft"
            />
          </label>
        ) : null}
        <nav
          aria-label={navLabel}
          className="order-last -mx-2 w-full overflow-x-auto px-2 py-1 text-sm text-soft md:order-none md:mx-0 md:ml-auto md:w-auto md:overflow-visible md:p-0"
        >
          <ul className="flex items-center gap-x-5 whitespace-nowrap md:gap-x-6">
            {nav.map((item) => (
              <li key={item.href + item.label}>
                <Link href={item.href} className="inline-flex min-h-11 min-w-11 items-center hover:text-ink">
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {languageSwitcher ? (
          <div className="ml-auto text-sm text-soft md:ml-0">{languageSwitcher}</div>
        ) : null}
      </div>
    </header>
  );
}
