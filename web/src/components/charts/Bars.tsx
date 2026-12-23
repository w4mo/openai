import { Fragment } from "react";
import { AXIS, CONTEXT, GRID, INK, SOFT } from "./palette";
import { linearScale, niceTicks, pc, reserveClass, textWidth } from "./geometry";

/**
 * Horizontal bars, one row per category: the name is HTML (wraps, never clips, sits above the bar
 * on narrow screens), the bars are a small SVG per row with percentage widths, the value sits at
 * the bar's tip in space reserved on the right (sized to the widest value label). One or two
 * measures per row (grouped bars), an optional reference line, and an emphasis mode (one row in
 * ink, the rest in the context grey).
 */

export interface BarRow {
  key: string;
  label: string;
  values: number[];
  /** Emphasis mode: this row is the subject. */
  emphasis?: boolean;
}

export interface BarsProps {
  rows: BarRow[];
  /** One colour per value of a row (series order). */
  colors: string[];
  format: (v: number) => string;
  formatTick?: (v: number) => string;
  /** Shared domain maximum (small multiples); defaults to this chart's largest value. */
  max?: number;
  /** "all": value at every bar tip; "none": an axis instead (dense small multiples). */
  values?: "all" | "none";
  reference?: { value: number; label: string };
  /** Bars are drawn in ink for the emphasised row and in the context grey for the rest. */
  emphasis?: boolean;
  /** Narrower label column (small multiples). */
  compact?: boolean;
}

const BAR = 10;
const GAP = 2;
const VALUE_SIZE = 12;
const COMPACT_PITCH = 22;
const COMPACT_LABEL_SIZE = 13;
/** Width of the compact label column (9.5rem) minus a margin. */
const COMPACT_LABEL_PX = 146;

export function Bars({ rows, colors, format, formatTick, max, values = "all", reference, emphasis, compact }: BarsProps) {
  const dataMax = Math.max(...rows.flatMap((r) => r.values), reference?.value ?? 0);
  const ticks = niceTicks(0, max ?? dataMax, compact ? 2 : 4);
  const top = values === "none" ? ticks.at(-1)! : (max ?? dataMax);
  const x = linearScale(0, top || 1);
  const series = Math.max(...rows.map((r) => r.values.length));
  const h = series * BAR + (series - 1) * GAP;
  const grid = values === "none" ? ticks : [];
  const widest = values === "all" ? Math.max(...rows.flatMap((r) => r.values.map((v) => textWidth(format(v), VALUE_SIZE)))) : 0;
  const track = `chart-track ${values === "all" ? reserveClass("r", widest + 8) : "chart-r-1"}`;
  const cls = `chart-bars${compact ? " chart-bars--compact" : ""}${values === "none" ? " chart-bars--axis" : ""}`;
  // Dense small multiples: when every name fits the fixed label column on one line, draw the panel
  // as two SVGs (names, bars) instead of one row per bar: half the markup, same picture.
  if (compact && values === "none" && series === 1 && !reference && rows.every((r) => textWidth(r.label, COMPACT_LABEL_SIZE) <= COMPACT_LABEL_PX)) {
    const H = rows.length * COMPACT_PITCH;
    return (
      <div className="chart-dense">
        <svg className="chart-svg" height={H + 18} fontSize={COMPACT_LABEL_SIZE} fill={INK} textAnchor="end">
          {rows.map((r, i) => (
            <text key={r.key} x="100%" y={i * COMPACT_PITCH + COMPACT_PITCH / 2} dy="0.35em">
              {r.label}
            </text>
          ))}
        </svg>
        <div className="chart-track chart-r-1">
          <svg className="chart-svg" height={H + 18} fill={INK}>
            {grid.map((t) => (
              <line key={t} x1={pc(x(t))} x2={pc(x(t))} y1="0" y2={H} stroke={t === 0 ? AXIS : GRID} />
            ))}
            {rows.map((r, i) =>
              r.values[0]! > 0 ? <rect key={r.key} y={i * COMPACT_PITCH + (COMPACT_PITCH - BAR) / 2} width={pc(Math.max(x(r.values[0]!), 0.6))} height={BAR} rx="2" /> : null,
            )}
            <g fontSize="11" fill={SOFT}>
              {ticks.map((t, i) => (
                <text key={t} x={pc(x(t))} y={H + 14} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
                  {(formatTick ?? format)(t)}
                </text>
              ))}
            </g>
          </svg>
        </div>
      </div>
    );
  }
  return (
    <div className={cls}>
      {grid.length > 0 || reference ? (
        <GridOverlay
          track={track}
          lines={[...grid.map((t) => ({ x: x(t), color: t === 0 ? AXIS : GRID })), ...(reference ? [{ x: x(reference.value), color: SOFT }] : [])]}
        />
      ) : null}
      {reference ? (
        <div className="chart-row chart-row--note">
          <span />
          <div className={track}>
            <svg className="chart-svg" height="14">
              <text x={pc(x(reference.value))} y="10" fontSize="12" fill={SOFT} textAnchor={x(reference.value) > 70 ? "end" : "start"} dx={x(reference.value) > 70 ? -4 : 4}>
                {reference.label}
              </text>
            </svg>
          </div>
        </div>
      ) : null}
      {rows.map((r) => (
        <div key={r.key} className={`chart-row${r.emphasis ? " chart-row--em" : ""}`}>
          <span className="chart-label">{r.label}</span>
          <div className={track}>
            <svg className="chart-svg" height={h} fontSize={values === "all" ? VALUE_SIZE : undefined} fill={INK} fontWeight={r.emphasis ? 600 : undefined}>
              {r.values.map((v, i) => {
                const y = i * (BAR + GAP);
                const w = x(v);
                const fill = emphasis ? (r.emphasis ? INK : CONTEXT) : (colors[i] ?? INK);
                return (
                  <Fragment key={i}>
                    {v > 0 ? <rect y={y || undefined} width={pc(Math.max(w, 0.6))} height={BAR} rx="2" fill={fill === INK ? undefined : fill} /> : null}
                    {values === "all" ? (
                      <text x={pc(w)} dx="6" y={y + BAR / 2} dy="0.35em">
                        {format(v)}
                      </text>
                    ) : null}
                  </Fragment>
                );
              })}
            </svg>
          </div>
        </div>
      ))}
      {values === "none" ? (
        <div className="chart-row chart-row--axis">
          <span />
          <div className={track}>
            <svg className="chart-svg" height="16" fontSize="11" fill={SOFT}>
              {ticks.map((t, i) => (
                <text key={t} x={pc(x(t))} y="12" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
                  {(formatTick ?? format)(t)}
                </text>
              ))}
            </svg>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Vertical rules (gridlines, a reference or "today" line) drawn once behind all rows of a row-based
 * chart, in a layer with the same columns and reserved space as the rows, so they line up at any width.
 */
export function GridOverlay({ track, lines }: { track: string; lines: { x: number; color: string }[] }) {
  return (
    <div className="chart-row chart-grid">
      <span />
      <div className={track}>
        <svg className="chart-svg" height="100%">
          {lines.map((l) => (
            <line key={`${l.x}${l.color}`} x1={pc(l.x)} x2={pc(l.x)} y1="0" y2="100%" stroke={l.color} />
          ))}
        </svg>
      </div>
    </div>
  );
}
