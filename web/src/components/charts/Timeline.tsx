import { AXIS, INK, SOFT, SURFACE } from "./palette";
import { ms, round, spreadLabels, textWidth, timeTicks, type TimeTick } from "./geometry";

/**
 * Dated events on a vertical time axis (oldest at the top). Vertical, because the reader's width
 * is unknown at build time but the label column is always at least ~240px wide from 360px up:
 * every label gets a full line and never collides. Positions are proportional to time; labels
 * that would overlap are spread apart (`spreadLabels`) and joined to their dot by a leader.
 * Events on the same day share one dot and, when it fits, one label.
 */

export interface TimelineEvent {
  key: string;
  date: string;
  label: string;
  /** Short date ("Jul 9") shown after the label in the soft colour, dropped when the line would be too long; the axis gives the year. */
  dateLabel: string;
  /** Date with its year, used when the axis shows no tick to read the year from. */
  dateLabelLong?: string;
  color: string;
}

export interface TimelineLayout {
  height: number;
  ticks: { tick: TimeTick; y: number }[];
  dots: { key: string; y: number; color: string }[];
  labels: { key: string; y: number; dotY: number; text: string; date: string | null }[];
}

const TOP = 12;
const GAP = 19;
const AXIS_X = 64;
const LABEL_X = 90;
const LEADER = "#a3a3a3";
/** Label budget at a 360px screen: 312px content - 90px - margin. */
export const TIMELINE_LABEL_PX = 216;
const NAME_SIZE = 13;
const DATE_SIZE = 12;

export function layoutTimeline(events: TimelineEvent[], labelPx = TIMELINE_LABEL_PX): TimelineLayout {
  // Group same-day events of the same colour into one label when it fits.
  type Group = { date: string; items: TimelineEvent[] };
  const groups: Group[] = [];
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    const g = groups.at(-1);
    if (g && g.date === e.date) g.items.push(e);
    else groups.push({ date: e.date, items: [e] });
  }
  type Line = { key: string; date: string; text: string; dateLabel: string; dateLabelLong?: string; color: string };
  const lines: Line[] = [];
  for (const g of groups) {
    const byColor = new Map<string, TimelineEvent[]>();
    for (const e of g.items) byColor.set(e.color, [...(byColor.get(e.color) ?? []), e]);
    for (const items of byColor.values()) {
      const joined = items.map((e) => e.label).join(", ");
      if (items.length > 1 && textWidth(joined, NAME_SIZE) <= labelPx) {
        lines.push({ key: items.map((e) => e.key).join("+"), date: g.date, text: joined, dateLabel: items[0]!.dateLabel, dateLabelLong: items[0]!.dateLabelLong, color: items[0]!.color });
      } else {
        for (const e of items) lines.push({ key: e.key, date: e.date, text: e.label, dateLabel: e.dateLabel, dateLabelLong: e.dateLabelLong, color: e.color });
      }
    }
  }
  const t0 = ms(lines[0]!.date);
  const t1 = ms(lines.at(-1)!.date);
  const yearCount = new Date(t1).getUTCFullYear() - new Date(t0).getUTCFullYear() + 1;
  // Enough height that labels need little spreading, and a year is never squeezed below 36px.
  const span = Math.max(40, lines.length * GAP * 1.35, yearCount * 36);
  const ty = (t: number) => round(TOP + ((t - t0) / (t1 - t0 || 1)) * span, 1);
  const ideals = lines.map((l) => ty(ms(l.date)));
  const placed = spreadLabels(ideals, GAP, TOP, TOP + Math.max(span, (lines.length - 1) * GAP));
  const height = Math.ceil(Math.max(...placed, TOP + span) + 14);
  const ticks = timeTicks(lines[0]!.date, lines.at(-1)!.date, 12).map((tick) => ({ tick, y: ty(ms(tick.iso)) }));
  const dots = new Map<string, { key: string; y: number; color: string }>();
  for (const l of lines) {
    const k = `${l.date}|${l.color}`;
    if (!dots.has(k)) dots.set(k, { key: k, y: ty(ms(l.date)), color: l.color });
  }
  const labels = lines.map((l, i) => {
    const date = ticks.length === 0 && l.dateLabelLong ? l.dateLabelLong : l.dateLabel;
    const full = textWidth(l.text, NAME_SIZE) + 8 + textWidth(date, DATE_SIZE);
    return { key: l.key, y: placed[i]!, dotY: ty(ms(l.date)), text: l.text, date: full <= labelPx ? date : null };
  });
  return { height, ticks, dots: [...dots.values()], labels };
}

export function Timeline({ events, formatTick }: { events: TimelineEvent[]; formatTick: (t: TimeTick) => string }) {
  const L = layoutTimeline(events);
  return (
    <svg className="chart-svg chart-timeline" height={L.height}>
      <line x1={AXIS_X} x2={AXIS_X} y1={TOP - 6} y2={L.height - 8} stroke={AXIS} />
      {L.ticks.map((t) => (
        <g key={t.tick.iso}>
          <line x1={AXIS_X - 5} x2={AXIS_X} y1={t.y} y2={t.y} stroke={AXIS} />
          <text x="0" y={t.y} dy="0.35em" fontSize="12" fill={SOFT}>
            {formatTick(t.tick)}
          </text>
        </g>
      ))}
      {L.labels.map((l) =>
        <line key={`k${l.key}`} x1={AXIS_X + 6} y1={l.dotY} x2={LABEL_X - 6} y2={l.y} stroke={LEADER} />
      )}
      {L.dots.map((d) => (
        <circle key={d.key} cx={AXIS_X} cy={d.y} r="4" fill={d.color} stroke={SURFACE} strokeWidth="1.5" />
      ))}
      {L.labels.map((l) => (
        <text key={l.key} x={LABEL_X} y={l.y} dy="0.35em" fontSize={NAME_SIZE} fill={INK}>
          {l.text}
          {l.date ? (
            <tspan dx="8" fontSize={DATE_SIZE} fill={SOFT}>
              {l.date}
            </tspan>
          ) : null}
        </text>
      ))}
    </svg>
  );
}
