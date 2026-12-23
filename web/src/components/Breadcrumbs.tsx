import Link from "next/link";

export type Crumb = { label: string; href?: string };

export function Breadcrumbs({
  ariaLabel,
  items,
}: {
  ariaLabel: string;
  items: Crumb[];
}) {
  return (
    <nav aria-label={ariaLabel} className="text-sm text-soft">
      <ol className="flex flex-wrap items-center gap-x-2">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          // Only an item without a link stands for the page being viewed.
          return (
            <li key={c.label + i} className="flex items-center gap-x-2">
              {c.href ? (
                <Link prefetch={false} href={c.href} className="-my-3 py-3 hover:text-ink">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined}>{c.label}</span>
              )}
              {last ? null : <span aria-hidden="true">›</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
