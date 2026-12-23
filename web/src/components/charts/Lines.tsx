import { AXIS, GRID, INK, SOFT, SURFACE } from "./palette";
import { lineSegments, linearScale, niceTicks, pc, reserveClass, round, textWidth, timeScale, timeTicks, type TimeTick } from "./geometry";

/**
 * Values over time: a step line (a price holds until it changes) or a straight line, one or two
 * series on one y-axis. The y-axis is its own narrow SVG (fixed px), the plot an SVG whose x
 * positions are percentages of its width, the time axis a row of year (or month) ticks chosen to
 * fit a 200px plot. Markers sit on every recorded change; the last value is labelled at the end
 * when the series' end labels do not collide (else the legend and the data table carry them).
 */

export interface TimeSeries {
  key: string;
  color: string;
  points: { date: string; value: number | null }[];
  /** Where the last value ends (defaults to the last point). */
  end?: string;
}

export interface LinesProps {
  series: TimeSeries[];
  step: boolean;
  format: (v: number) => string;
  formatTick: (v: number) => string;
  formatDate: (tick: TimeTick) => string;
  /** Shared domains (small multiples); defaults to this chart's data. */
  xDomain?: [string, string];
  yMax?: number;
  height?: number;
  /** Labels at the line ends (default on). */
  endLabels?: boolean;
}

export function Lines({ series, step, format, formatTick, formatDate, xDomain, yMax, height = 180, endLabels = true }: LinesProps) {
  const dates = series.flatMap((s) => [...s.points.map((p) => p.date), ...(s.end ? [s.end] : [])]).sort();
  const [d0, d1] = xDomain ?? [dates[0]!, dates.at(-1)!];
  const values = series.flatMap((s) => s.points.flatMap((p) => (p.value === null ? [] : [p.value])));
  const ticks = niceTicks(0, yMax ?? Math.max(...values), height < 140 ? 2 : 4);
  const top = ticks.at(-1)!;
  const PAD_T = 8;
  const PAD_B = 6;
  const plotH = height - PAD_T - PAD_B;
  const yPct = linearScale(0, top);
  const y = (v: number) => round(PAD_T + plotH - (yPct(v) / 100) * plotH, 1);
  const x = timeScale(d0, d1);
  const xt = timeTicks(d0, d1, 5);

  const lastOf = (s: TimeSeries) => [...s.points].reverse().find((p) => p.value !== null);
  const ends = series.map((s) => ({ s, last: lastOf(s) }));
  const endYs = ends.map((e) => (e.last ? y(e.last.value!) : 0));
  const showEnds = endLabels && endYs.every((a, i) => endYs.every((b, j) => i === j || Math.abs(a - b) >= 14));
  const endW = showEnds ? Math.max(...ends.map((e) => (e.last ? textWidth(format(e.last.value!), 12) : 0))) + 12 : 8;
  const track = `chart-track ${reserveClass("r", endW)}`;

  return (
    <div className="chart-lines">
      <div className="chart-plot">
        <svg className="chart-svg chart-yaxis" height={height} fontSize="11" fill={SOFT} textAnchor="end">
          {ticks.map((t) => (
            <text key={t} x="100%" dx="-8" y={y(t)} dy="0.35em">
              {formatTick(t)}
            </text>
          ))}
        </svg>
        <div className={track}>
          <svg className="chart-svg" height={height} fontSize="12" fill={INK}>
            {ticks.map((t) => (
              <line key={t} x1="0" x2="100%" y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} />
            ))}
            {series.map((s) => {
              const pts = s.points.map((p) => ({ x: x(p.date), y: p.value === null ? null : y(p.value) }));
              const segs = lineSegments(pts, { step, endX: s.end ? x(s.end) : undefined });
              return (
                <g key={s.key} stroke={s.color} strokeWidth="2" strokeLinecap="round">
                  {segs.map((g, i) => (
                    <line key={i} x1={pc(g.x1)} y1={g.y1} x2={pc(g.x2)} y2={g.y2} />
                  ))}
                </g>
              );
            })}
            {series.map((s) => (
              <g key={`m${s.key}`} fill={s.color} stroke={SURFACE} strokeWidth="1.5">
                {s.points.map((p, i) => (p.value === null ? null : <circle key={i} cx={pc(x(p.date))} cy={y(p.value)} r="3.5" />))}
              </g>
            ))}
            {showEnds
              ? ends.map(({ s, last }) =>
                  last ? (
                    <text key={s.key} x={pc(x(s.end ?? last.date))} dx="8" y={y(last.value!)} dy="0.35em">
                      {format(last.value!)}
                    </text>
                  ) : null,
                )
              : null}
          </svg>
        </div>
      </div>
      <div className="chart-plot chart-plot--axis">
        <span />
        <div className={track}>
          <svg className="chart-svg" height="16" fontSize="11" fill={SOFT}>
            {xt.map((t) => {
              const p = x(t.iso);
              return (
                <g key={t.iso}>
                  <text x={pc(p)} y="12" textAnchor={p < 8 ? "start" : p > 92 ? "end" : "middle"}>
                    {formatDate(t)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
