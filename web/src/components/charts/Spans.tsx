import { AXIS, INK, MEASURE, SOFT } from "./palette";
import { GridOverlay } from "./Bars";
import { pc, reserveClass, textWidth, timeScale, timeTicks, type TimeTick } from "./geometry";

/**
 * Spans on a shared time axis (a Gantt without the project management): one row per item, a bar
 * from start to end, a lighter continuation for a scheduled end that has not happened yet, and a
 * vertical "today" rule. A short note (e.g. "26 mo") follows each bar.
 */

export interface SpanRow {
  key: string;
  label: string;
  start: string;
  end: string;
  /** "scheduled": the part after `today` is drawn lighter. */
  kind: "retired" | "scheduled" | "open";
  note?: string;
}

export interface SpansProps {
  rows: SpanRow[];
  today: string;
  todayLabel: string;
  formatDate: (tick: TimeTick) => string;
}

const BAR = 10;

export function Spans({ rows, today, todayLabel, formatDate }: SpansProps) {
  const d0 = rows.map((r) => r.start).sort()[0]!;
  const d1 = [...rows.map((r) => r.end), today].sort().at(-1)!;
  const x = timeScale(d0, d1);
  const ticks = timeTicks(d0, d1, 5);
  const xToday = x(today);
  const track = `chart-track ${reserveClass("r", Math.max(0, ...rows.map((r) => (r.note ? textWidth(r.note, 12) : 0))) + 10)}`;
  return (
    <div className="chart-bars chart-bars--axis chart-spans">
      <GridOverlay track={track} lines={[{ x: xToday, color: SOFT }]} />
      <div className="chart-row chart-row--note">
        <span />
        <div className={track}>
          <svg className="chart-svg" height="14">
            <text x={pc(xToday)} y="10" fontSize="12" fill={SOFT} textAnchor={xToday > 70 ? "end" : "start"} dx={xToday > 70 ? -4 : 4}>
              {todayLabel}
            </text>
          </svg>
        </div>
      </div>
      {rows.map((r) => {
        const a = x(r.start);
        const b = x(r.end);
        const split = r.kind === "scheduled" ? Math.max(a, xToday) : b;
        return (
          <div key={r.key} className="chart-row">
            <span className="chart-label">{r.label}</span>
            <div className={track}>
              <svg className="chart-svg" height={BAR} fontSize="12" fill={INK}>
                <rect x={pc(a)} width={pc(Math.max(split - a, 0.6))} height={BAR} rx="2" />
                {r.kind === "scheduled" && b > split ? <rect x={pc(split)} width={pc(b - split)} height={BAR} rx="2" fill={MEASURE.input} /> : null}
                {r.note ? (
                  <text x={pc(b)} dx="6" y={BAR / 2} dy="0.35em">
                    {r.note}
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
            <line x1="0" x2="100%" y1="0" y2="0" stroke={AXIS} />
            {ticks.map((t) => {
              const p = x(t.iso);
              return (
                <text key={t.iso} x={pc(p)} y="13" fontSize="11" fill={SOFT} textAnchor={p < 8 ? "start" : p > 92 ? "end" : "middle"}>
                  {formatDate(t)}
                </text>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
