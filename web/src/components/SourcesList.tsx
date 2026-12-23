export type Source = {
  title: string;
  href: string;
  /** Date text such as "retrieved Dec 22, 2026". */
  note?: string;
};

export function SourcesList({
  title,
  items,
}: {
  title: string;
  items: Source[];
}) {
  return (
    <section id="sources" className="mt-14 scroll-mt-6 border-t border-line pt-8">
      <h2 className="font-semibold">{title}</h2>
      <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-soft">
        {items.map((s) => (
          <li key={s.href + s.title} className="pl-1">
            <a
              href={s.href}
              rel="noopener"
              className="underline underline-offset-4 hover:text-ink"
            >
              {s.title}
            </a>
            {s.note ? `, ${s.note}` : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
