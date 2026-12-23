import { useId, type ReactNode } from "react";

/**
 * The frame every chart shares: a `<figure>` whose drawing is one `role="img"` element named by a
 * short title and described by a sentence that states what the data shows; a `<figcaption>` with
 * the caption (and source); and the numbers as a real table in a "Data" block under it, so nothing
 * depends on seeing the drawing. Static HTML + inline SVG, no client JavaScript, no inline styles
 * (the CSP forbids them): layout lives in globals.css (`.chart*`).
 */

export interface LegendItem {
  label: string;
  color: string;
  /** Key glyph: a bar swatch, a dot, or a short line. */
  shape?: "bar" | "dot" | "line";
}

export interface DataColumnSpec {
  key: string;
  label: string;
  numeric?: boolean;
}

export interface ChartData {
  columns: DataColumnSpec[];
  rows: Record<string, string>[];
}

export interface ChartFigureProps {
  /** `data-chart` attribute (tests, CSS hooks). */
  kind: string;
  /** Accessible name of the drawing (short). */
  title: string;
  /** What the data shows, in a sentence or two (accessible description). */
  description: string;
  caption: ReactNode;
  legend?: LegendItem[];
  /** The figure's numbers as a table, in a "Data" disclosure under the caption. */
  data?: ChartData;
  /** Label of the data disclosure ("Data" / "Veriler"). */
  dataLabel: string;
  /** Content shown under the caption instead of `data` (the author's own table for data figures). */
  after?: ReactNode;
  children: ReactNode;
}

export function ChartFigure({ kind, title, description, caption, legend, data, dataLabel, after, children }: ChartFigureProps) {
  const id = useId();
  return (
    <figure className="chart not-prose" data-chart={kind}>
      <span id={`${id}t`} hidden>
        {title}
      </span>
      <span id={`${id}d`} hidden>
        {description}
      </span>
      {legend && legend.length > 0 ? <Legend items={legend} /> : null}
      <div role="img" aria-labelledby={`${id}t`} aria-describedby={`${id}d`} className="chart-body">
        {children}
      </div>
      <figcaption>{caption}</figcaption>
      {after}
      {data ? <DataDetails label={dataLabel} data={data} caption={title} /> : null}
    </figure>
  );
}

export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="chart-legend" aria-hidden="true">
      {items.map((it) => (
        <li key={it.label}>
          <svg width="14" height="10">
            {it.shape === "dot" ? (
              <circle cx="7" cy="5" r="4" fill={it.color} />
            ) : it.shape === "line" ? (
              <line x1="1" y1="5" x2="13" y2="5" stroke={it.color} strokeWidth="2" strokeLinecap="round" />
            ) : (
              <rect x="0" y="1" width="14" height="8" rx="1.5" fill={it.color} />
            )}
          </svg>
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export function DataDetails({ label, data, caption }: { label: string; data: ChartData; caption: string }) {
  return (
    <details className="chart-data">
      <summary>{label}</summary>
      <div className="chart-data-scroll" role="region" aria-label={`${label}: ${caption}`} tabIndex={0}>
        <table>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {data.columns.map((c) => (
                <th key={c.key} scope="col" data-align={c.numeric ? "right" : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={i}>
                {data.columns.map((c, j) =>
                  j === 0 ? (
                    <th key={c.key} scope="row">
                      {r[c.key]}
                    </th>
                  ) : (
                    <td key={c.key} data-align={c.numeric ? "right" : undefined}>
                      {r[c.key]}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
