import { AXIS, GRID, INK, MEASURE, SOFT, SURFACE } from "./palette";
import { GridOverlay } from "./Bars";
import { linearScale, logDomain, logScale, logTicksIn, niceTicks, pc, reserveClass, textWidth, wantsLog } from "./geometry";

/**
 * Dot/range plot: one row per category, a dot per value and a band from the lowest to the
 * highest, with the two ends labelled. Linear from zero, or log10 when the values span more than
 * 25x (the caption says so). A row's dots may carry two tones (two measures: low grey, high ink).
 */

export interface RangeRow {
  key: string;
  label: string;
  points: { value: number; tone?: "low" | "high" }[];
}

export interface RangesProps {
  rows: RangeRow[];
  format: (v: number) => string;
  formatTick: (v: number) => string;
  scale?: "linear" | "log" | "auto";
}

export function rangeScaleOf(values: number[], scale: "linear" | "log" | "auto" = "auto"): "linear" | "log" {
  return scale === "auto" ? (wantsLog(values) ? "log" : "linear") : scale;
}

const SIZE = 12;

export function Ranges({ rows, format, formatTick, scale = "auto" }: RangesProps) {
  const values = rows.flatMap((r) => r.points.map((p) => p.value));
  const kind = rangeScaleOf(values, scale);
  let ticks: number[];
  let x: (v: number) => number;
  if (kind === "log") {
    const [d0, d1] = logDomain(Math.min(...values.filter((v) => v > 0)), Math.max(...values));
    const inside = logTicksIn(d0, d1);
    ticks = inside.length >= 2 ? inside : [d0, d1];
    x = logScale(d0, d1);
  } else {
    ticks = niceTicks(0, Math.max(...values), 4);
    x = linearScale(0, ticks.at(-1)!);
  }
  const lows = rows.map((r) => Math.min(...r.points.map((p) => p.value)));
  const highs = rows.map((r) => Math.max(...r.points.map((p) => p.value)));
  const left = Math.max(...lows.map((v) => textWidth(format(v), SIZE))) + 12;
  const right = Math.max(...highs.map((v) => textWidth(format(v), SIZE))) + 12;
  const track = `chart-track ${reserveClass("l", left)} ${reserveClass("r", right)}`;
  const H = 16;
  const cy = H / 2;
  return (
    <div className="chart-bars chart-bars--axis chart-ranges">
      <GridOverlay track={track} lines={ticks.map((t) => ({ x: x(t), color: GRID }))} />
      {rows.map((r, ri) => {
        const lo = lows[ri]!;
        const hi = highs[ri]!;
        const sorted = [...r.points].sort((a, b) => a.value - b.value);
        return (
          <div key={r.key} className="chart-row">
            <span className="chart-label">{r.label}</span>
            <div className={track}>
              <svg className="chart-svg" height={H} fontSize={SIZE} fill={INK}>
                {hi > lo ? <line x1={pc(x(lo))} x2={pc(x(hi))} y1={cy} y2={cy} stroke={AXIS} strokeWidth="4" strokeLinecap="round" /> : null}
                <g stroke={SURFACE} strokeWidth="1.5">
                  {sorted.map((p, i) => (
                    <circle key={i} cx={pc(x(p.value))} cy={cy} r="4.5" fill={p.tone === "low" ? MEASURE.input : undefined} />
                  ))}
                </g>
                <text x={pc(x(lo))} dx="-9" y={cy} dy="0.35em" textAnchor="end">
                  {format(lo)}
                </text>
                {hi > lo ? (
                  <text x={pc(x(hi))} dx="9" y={cy} dy="0.35em">
                    {format(hi)}
                  </text>
                ) : null}
              </svg>
            </div>
          </div>
        );
      })}
      <div className="chart-row chart-row--axis">
        <span />
        <div className={track}>
          <svg className="chart-svg" height="16">
            {ticks.map((t) => (
              <text key={t} x={pc(x(t))} y="12" fontSize="11" fill={SOFT} textAnchor="middle">
                {formatTick(t)}
              </text>
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}
