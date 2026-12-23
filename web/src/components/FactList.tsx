import type { ReactNode } from "react";

export type Fact = { label: string; value: ReactNode };

/**
 * Label/value pairs as a `<dl>` (company facts, model specs, pricing).
 * Callers pass only facts that exist; an empty list renders nothing.
 */
export function FactList({ items, className = "" }: { items: Fact[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <dl
      className={`grid grid-cols-[minmax(7rem,max-content)_1fr] gap-x-8 border-t border-line font-sans text-base ${className}`}
    >
      {items.map((f) => (
        <div key={f.label} className="col-span-2 grid grid-cols-subgrid border-b border-line py-3">
          <dt className="text-soft">{f.label}</dt>
          <dd className="min-w-0 wrap-anywhere">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
