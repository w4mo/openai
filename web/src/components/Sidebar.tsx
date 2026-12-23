import type { ReactNode } from "react";
import Link from "next/link";

export function SidebarSection({
  title,
  children,
  className = "",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export type RankedPost = { href: string; title: string; label?: string };

export function RankedPostList({ items }: { items: RankedPost[] }) {
  return (
    <ol className="mt-5 space-y-5">
      {items.map((p) => (
        <li key={p.href + p.title}>
          {p.label ? <p className="text-xs text-soft">{p.label}</p> : null}
          <Link prefetch={false} href={p.href} className="font-bold leading-snug hover:underline">
            {p.title}
          </Link>
        </li>
      ))}
    </ol>
  );
}

export type Tag = { label: string; href: string };

export function TagChips({ items }: { items: Tag[] }) {
  return (
    <ul className="mt-4 flex flex-wrap gap-2 text-sm">
      {items.map((t) => (
        <li key={t.href + t.label}>
          <Link prefetch={false}
            href={t.href}
            className="inline-flex min-h-11 items-center rounded-full bg-chip px-4 hover:bg-neutral-200 lg:min-h-9"
          >
            {t.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export type Change = {
  label: string;
  href?: string;
  value: string;
  /** Use tabular numerals for numeric values like "-40%". */
  numeric?: boolean;
};

export function ChangeList({ items }: { items: Change[] }) {
  return (
    <ul className="mt-4 space-y-3 text-sm">
      {items.map((c) => (
        <li key={c.label} className="flex justify-between gap-4">
          {c.href ? (
            <Link prefetch={false} href={c.href} className="hover:underline">
              {c.label}
            </Link>
          ) : (
            <span>{c.label}</span>
          )}
          <span className={"text-soft" + (c.numeric ? " tabular-nums" : "")}>
            {c.value}
          </span>
        </li>
      ))}
    </ul>
  );
}
