import Link from "next/link";

/** `type` marks a file resource (e.g. the RSS feed, `application/rss+xml`). */
export type FooterLink = { label: string; href: string; type?: string };

/**
 * Pages go through next/link; file resources (feed.xml) are plain anchors, so
 * the router never tries to prefetch or client-navigate to a non-page.
 */
function FooterAnchor({ link, className }: { link: FooterLink; className: string }) {
  if (link.type) {
    return (
      <a href={link.href} type={link.type} className={className}>
        {link.label}
      </a>
    );
  }
  return (
    <Link prefetch={false} href={link.href} className={className}>
      {link.label}
    </Link>
  );
}

export type SiteFooterProps = {
  /** AI-authorship notice. */
  notice: string;
  /** "Independent publication, not affiliated with OpenAI". */
  disclaimer: string;
  links: FooterLink[];
  /** "sidebar" renders a quiet paragraph; "page" a full-width block with a labelled links nav. Both are `<footer>` elements; render only one at a time per breakpoint. */
  variant?: "sidebar" | "page";
  /** Required for the page variant (aria-label of the links nav). */
  navLabel?: string;
  className?: string;
};

function Links({ links }: { links: FooterLink[] }) {
  return (
    <>
      {links.map((l, i) => (
        <span key={l.href + l.label}>
          {i > 0 ? <span aria-hidden="true"> · </span> : null}
          <FooterAnchor link={l} className="underline underline-offset-4 hover:text-ink" />
        </span>
      ))}
    </>
  );
}

export function SiteFooter({
  notice,
  disclaimer,
  links,
  variant = "page",
  navLabel,
  className = "",
}: SiteFooterProps) {
  if (variant === "sidebar") {
    return (
      <footer className={`text-xs leading-relaxed text-soft ${className}`}>
        <p>
          {notice} <Links links={links} />
        </p>
        <p className="mt-2">{disclaimer}</p>
      </footer>
    );
  }
  return (
    <footer className={`mt-20 border-t border-line ${className}`}>
      <div className="mx-auto max-w-6xl px-6 py-10 text-sm leading-relaxed text-soft">
        <p className="max-w-2xl">{notice}</p>
        <p className="mt-2 max-w-2xl">{disclaimer}</p>
        <nav aria-label={navLabel} className="mt-4">
          <ul className="flex flex-wrap gap-x-6">
            {links.map((l) => (
              <li key={l.href + l.label}>
                <FooterAnchor
                  link={l}
                  className="inline-flex min-h-11 min-w-11 items-center underline underline-offset-4 hover:text-ink"
                />
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
