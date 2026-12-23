import Link from "next/link";

export type RelatedPost = { href: string; title: string; label?: string };

export function RelatedPosts({
  title,
  items,
}: {
  title: string;
  items: RelatedPost[];
}) {
  return (
    <section className="mt-14 border-t border-line pt-8">
      <h2 className="font-semibold">{title}</h2>
      <ul className="mt-5 space-y-5">
        {items.map((p) => (
          <li key={p.href + p.title}>
            {p.label ? <p className="text-xs text-soft">{p.label}</p> : null}
            <Link prefetch={false} href={p.href} className="text-lg font-bold leading-snug hover:underline">
              {p.title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
