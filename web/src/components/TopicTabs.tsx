import Link from "next/link";

export type TopicTab = { label: string; href: string; active?: boolean };

export type TopicTabsProps = { ariaLabel: string; items: TopicTab[] };

export function TopicTabs({ ariaLabel, items }: TopicTabsProps) {
  return (
    <nav
      aria-label={ariaLabel}
      className="border-b border-line text-sm text-soft"
    >
      <ul className="flex flex-wrap gap-x-6 gap-y-0">
        {items.map((t) => (
          <li key={t.href + t.label}>
            <Link prefetch={false}
              href={t.href}
              aria-current={t.active ? "page" : undefined}
              className={
                "inline-flex min-h-11 min-w-11 items-center border-b pb-1 focus-visible:-outline-offset-2 " +
                (t.active
                  ? "border-ink text-ink"
                  : "border-transparent hover:text-ink")
              }
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
