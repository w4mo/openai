export function KeyTakeaways({
  title,
  items,
}: {
  title: string;
  items: string[];
}) {
  return (
    <div className="not-prose border-l-2 border-ink py-1 pl-5 font-sans text-base leading-normal">
      <p className="text-sm font-semibold">{title}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-soft">
        {items.map((it) => (
          <li key={it}>{it}</li>
        ))}
      </ul>
    </div>
  );
}
