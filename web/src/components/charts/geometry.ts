/**
 * Chart geometry: pure functions, no React. Charts are drawn at build time without knowing the
 * reader's screen width, so horizontal positions are percentages of the plot width (SVG `x="42%"`,
 * resolved by the browser at any width from 360px up) and vertical positions are fixed pixels
 * (reserved height, no layout shift). Text never scales with the chart, so it stays readable.
 */

/** Rounds a coordinate to keep the inline SVG small. */
export const round = (n: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

/** `42.5%` for an SVG attribute. */
export const pc = (n: number): string => `${round(n)}%`;

export type Scale = (v: number) => number;

/** Linear map of `[d0, d1]` onto 0..100 (percent of the plot width), clamped. */
export function linearScale(d0: number, d1: number): Scale {
  const span = d1 - d0 || 1;
  return (v) => round(Math.min(100, Math.max(0, ((v - d0) / span) * 100)));
}

/** Log10 map of `[d0, d1]` (both > 0) onto 0..100, clamped. */
export function logScale(d0: number, d1: number): Scale {
  const l0 = Math.log10(d0);
  const span = Math.log10(d1) - l0 || 1;
  return (v) => round(Math.min(100, Math.max(0, ((Math.log10(Math.max(v, d0)) - l0) / span) * 100)));
}

/** The smallest "nice" number (1, 2, 2.5, 5 x 10^k) at or above `v`. */
export function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  for (const m of [1, 2, 2.5, 5, 10]) if (m * base >= v - 1e-12) return round(m * base, 10);
  return 10 * base;
}

/** Evenly spaced round ticks from 0 (or `min`) through a nice maximum >= `max`; at most `maxCount` + 1 ticks. */
export function niceTicks(min: number, max: number, maxCount = 4): number[] {
  if (max <= min) return [min];
  const rawStep = (max - min) / maxCount;
  const step = niceCeil(rawStep);
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v < max + step - 1e-9; v += step) ticks.push(round(v, 10));
  return ticks;
}

/** Powers of ten covering `[min, max]` (log axes): 0.1, 1, 10 ... */
export function logTicks(min: number, max: number): number[] {
  const lo = Math.floor(Math.log10(min));
  const hi = Math.ceil(Math.log10(max));
  const out: number[] = [];
  for (let e = lo; e <= hi; e++) out.push(round(10 ** e, 10));
  return out;
}

/** Domain of a log axis: the nearest 1-2-5 steps around the data (gridlines stay at powers of ten). */
export function logDomain(min: number, max: number): [number, number] {
  const steps = (e: number) => [1, 2, 5].map((m) => round(m * 10 ** e, 12));
  const lo = Math.floor(Math.log10(min));
  const hi = Math.ceil(Math.log10(max));
  const below = [...steps(lo - 1), ...steps(lo)].filter((v) => v <= min * (1 + 1e-9));
  const above = [...steps(hi - 1), ...steps(hi)].filter((v) => v >= max * (1 - 1e-9));
  return [Math.max(...below), Math.min(...above)];
}

/** Powers of ten inside a log domain (gridlines; each is ten times the one before). */
export function logTicksIn(d0: number, d1: number): number[] {
  return logTicks(d0, d1).filter((t) => t >= d0 * (1 - 1e-9) && t <= d1 * (1 + 1e-9));
}

/**
 * CSS class that reserves `px` beside a plot for labels drawn past its edge ("r": right, "l": left),
 * rounded up to whole rems (1..10); globals.css defines `.chart-r-N` / `.chart-l-N`.
 */
export function reserveClass(side: "r" | "l", px: number): string {
  return `chart-${side}-${Math.min(10, Math.max(1, Math.ceil(px / 16)))}`;
}

/** Use a log scale when the largest value is more than `ratio` times the smallest. */
export const wantsLog = (values: number[], ratio = 25): boolean => {
  const pos = values.filter((v) => v > 0);
  return pos.length > 1 && Math.max(...pos) / Math.min(...pos) > ratio;
};

/* -------------------------------------------------------------------------- */
/* Time                                                                       */
/* -------------------------------------------------------------------------- */

export const ms = (iso: string): number => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

/** Date (YYYY-MM-DD) to percent of `[start, end]`. */
export function timeScale(start: string, end: string): (iso: string) => number {
  const s = linearScale(ms(start), ms(end));
  return (iso) => s(ms(iso));
}

export interface TimeTick {
  iso: string;
  kind: "year" | "month";
}

/**
 * Ticks for a time axis that must stay legible on a 200px-wide plot: years (every 1, 2 or 5)
 * when the span covers two or more year starts, else months (every 1, 3 or 6).
 */
export function timeTicks(start: string, end: string, maxTicks = 5): TimeTick[] {
  const s = ms(start);
  const e = ms(end);
  const y0 = new Date(s).getUTCFullYear();
  const y1 = new Date(e).getUTCFullYear();
  const years: number[] = [];
  for (let y = y0; y <= y1; y++) if (ms(`${y}-01-01`) >= s && ms(`${y}-01-01`) <= e) years.push(y);
  if (years.length >= 2) {
    for (const step of [1, 2, 5, 10]) {
      const picked = years.filter((y) => y % step === 0);
      if (picked.length <= maxTicks && picked.length >= 1) return picked.map((y) => ({ iso: `${y}-01-01`, kind: "year" }));
    }
  }
  const months: string[] = [];
  const d = new Date(Date.UTC(new Date(s).getUTCFullYear(), new Date(s).getUTCMonth(), 1));
  while (d.getTime() <= e) {
    if (d.getTime() >= s) months.push(d.toISOString().slice(0, 10));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  const monthLimit = Math.min(maxTicks, 3);
  for (const step of [1, 3, 6, 12]) {
    const picked = months.filter((iso) => (Number(iso.slice(5, 7)) - 1) % step === 0);
    if (picked.length <= monthLimit) return picked.map((iso) => ({ iso, kind: picked.every((x) => x.endsWith("-01-01")) ? "year" : "month" }));
  }
  return [];
}

/** Whole months between two dates (rounded). */
export const monthsBetween = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / (30.4375 * 24 * 3600 * 1000));

/* -------------------------------------------------------------------------- */
/* Labels                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Width of `text` in Inter at `size` px, estimated from per-class advance widths and rounded up
 * a little (an over-estimate only costs space; an under-estimate would clip).
 */
export function textWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) {
    if (/[iIl1.,:;'|!·]/.test(ch)) em += 0.3;
    else if (ch === " ") em += 0.28;
    else if (/[mwMW@]/.test(ch)) em += 0.9;
    else if (/[A-ZĞÜŞİÖÇ]/.test(ch)) em += 0.7;
    else if (/[0-9$%€]/.test(ch)) em += 0.62;
    else if (/[-–—()/]/.test(ch)) em += 0.42;
    else em += 0.57;
  }
  return Math.ceil(em * size * 1.04);
}

/**
 * De-overlaps 1-D label positions (sorted ascending ideals) so neighbours are at least `gap` apart,
 * inside `[lo, hi]`, moving each label as little as possible: overlapping labels merge into a
 * cluster centred on the mean of their ideals. If the labels cannot fit, they are packed from `lo`.
 */
export function spreadLabels(ideals: number[], gap: number, lo: number, hi: number): number[] {
  type Cluster = { start: number; ideals: number[] };
  const clusters: Cluster[] = [];
  const clampStart = (c: Cluster) => {
    const len = (c.ideals.length - 1) * gap;
    const mean = c.ideals.reduce((a, b) => a + b, 0) / c.ideals.length;
    c.start = Math.max(lo, Math.min(hi - len, mean - len / 2));
  };
  for (const p of ideals) {
    const c: Cluster = { start: p, ideals: [p] };
    clampStart(c);
    clusters.push(c);
    while (clusters.length > 1) {
      const b = clusters[clusters.length - 1]!;
      const a = clusters[clusters.length - 2]!;
      if (a.start + a.ideals.length * gap <= b.start + 1e-9) break;
      clusters.pop();
      a.ideals.push(...b.ideals);
      clampStart(a);
    }
  }
  const out: number[] = [];
  for (const c of clusters) c.ideals.forEach((_, i) => out.push(round(c.start + i * gap, 1)));
  return out;
}

/* -------------------------------------------------------------------------- */
/* Lines                                                                      */
/* -------------------------------------------------------------------------- */

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Line segments through points (x in percent, y in px). `step`: the value holds until the next
 * point (a price stays in force until it changes), drawn as horizontal then vertical runs.
 * `endX` extends the last value to the end of its period. Points with y === null break the line.
 */
export function lineSegments(points: { x: number; y: number | null }[], options: { step: boolean; endX?: number }): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a.y === null || b.y === null) continue;
    if (options.step) {
      if (b.x > a.x) out.push({ x1: a.x, y1: a.y, x2: b.x, y2: a.y });
      if (b.y !== a.y) out.push({ x1: b.x, y1: a.y, x2: b.x, y2: b.y });
    } else {
      out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }
  const last = points.at(-1);
  if (options.endX !== undefined && last && last.y !== null && options.endX > last.x) {
    out.push({ x1: last.x, y1: last.y, x2: options.endX, y2: last.y });
  }
  return out;
}
