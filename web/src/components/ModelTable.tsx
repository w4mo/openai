import { useId } from "react";
import Link from "next/link";

/**
 * A table of models in the `DataTable` pattern (scrolls inside its own region
 * on small screens, numeric columns right-aligned with tabular numerals), with
 * a real `<caption>` and row headers. All values arrive pre-formatted, so it
 * works for any page and language (company, model index, model, pricing).
 * A `null` value renders an em dash with `missingLabel` for screen readers;
 * a missing price is never shown as 0.
 */
export type ModelTableColumn = "company" | "status" | "contextWindow" | "input" | "output" | "asOf";

export type ModelTableRow = {
  id: string;
  name: string;
  href: string;
  company?: { label: string; href: string };
  status?: string;
  /** e.g. "1,050,000". */
  contextWindow?: string | null;
  /** e.g. "$2.50". */
  input?: string | null;
  output?: string | null;
  asOf?: { iso: string; label: string } | null;
};

export type ModelTableProps = {
  caption: string;
  /** Columns after the model name, in display order. */
  columns: ModelTableColumn[];
  labels: { model: string } & Record<ModelTableColumn, string>;
  rows: ModelTableRow[];
  /** Screen-reader text for an em-dash cell, e.g. "Not recorded". */
  missingLabel: string;
};

const NUMERIC: ReadonlySet<ModelTableColumn> = new Set(["contextWindow", "input", "output"]);

function Missing({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </>
  );
}

function cell(row: ModelTableRow, col: ModelTableColumn, missing: string) {
  switch (col) {
    case "company":
      return row.company ? (
        <Link prefetch={false} href={row.company.href} className="underline underline-offset-4">
          {row.company.label}
        </Link>
      ) : (
        <Missing label={missing} />
      );
    case "status":
      return row.status ?? <Missing label={missing} />;
    case "asOf":
      return row.asOf ? <time dateTime={row.asOf.iso}>{row.asOf.label}</time> : <Missing label={missing} />;
    default: {
      const v = row[col];
      return v ? v : <Missing label={missing} />;
    }
  }
}

export function ModelTable({ caption, columns, labels, rows, missingLabel }: ModelTableProps) {
  const id = useId();
  const align = (col: ModelTableColumn) => (NUMERIC.has(col) ? "text-right tabular-nums" : "text-left");
  return (
    <div role="region" aria-labelledby={id} tabIndex={0} className="not-prose relative max-w-full overflow-x-auto font-sans">
      <table className="w-full min-w-[560px] caption-bottom text-left text-base">
        <caption id={id} className="mt-3 text-left text-sm text-soft">
          {caption}
        </caption>
        <thead className="text-sm text-soft">
          <tr className="border-b border-neutral-300">
            <th scope="col" className="py-3 pr-4 text-left font-medium">
              {labels.model}
            </th>
            {columns.map((col, i) => (
              <th
                key={col}
                scope="col"
                className={`py-3 font-medium ${align(col)}${i < columns.length - 1 ? " pr-4" : ""}`}
              >
                {labels[col]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="py-3 pr-4 text-left font-semibold">
                <Link prefetch={false} href={row.href} className="underline underline-offset-4">
                  {row.name}
                </Link>
              </th>
              {columns.map((col, i) => (
                <td key={col} className={`py-3 ${align(col)}${i < columns.length - 1 ? " pr-4" : ""}`}>
                  {cell(row, col, missingLabel)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
