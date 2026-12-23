import { useId, type ReactNode } from "react";

export type DataColumn = {
  key: string;
  label: string;
  /** Right-aligned with tabular numerals. */
  numeric?: boolean;
};

export type DataTableProps = {
  caption: string;
  columns: DataColumn[];
  rows: Record<string, ReactNode>[];
};

export function DataTable({ caption, columns, rows }: DataTableProps) {
  const id = useId();
  return (
    <div
      role="region"
      aria-labelledby={id}
      tabIndex={0}
      className="not-prose relative max-w-full overflow-x-auto font-sans"
    >
      <table className="w-full min-w-[480px] caption-bottom text-left text-base">
        <caption id={id} className="mt-3 text-left text-sm text-soft">
          {caption}
        </caption>
        <thead className="text-sm text-soft">
          <tr className="border-b border-neutral-300">
            {columns.map((c, i) => (
              <th
                key={c.key}
                scope="col"
                className={
                  "py-3 font-medium " +
                  (c.numeric ? "text-right tabular-nums" : "text-left") +
                  (i < columns.length - 1 ? " pr-4" : "")
                }
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row, r) => (
            <tr key={r}>
              {columns.map((c, i) => {
                const cls =
                  "py-3 " +
                  (c.numeric ? "text-right tabular-nums" : "text-left") +
                  (i < columns.length - 1 ? " pr-4" : "");
                return i === 0 ? (
                  <th key={c.key} scope="row" className={cls + " font-normal"}>
                    {row[c.key]}
                  </th>
                ) : (
                  <td key={c.key} className={cls}>
                    {row[c.key]}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
