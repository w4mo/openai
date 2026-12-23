import { describe, expect, it } from "vitest";
import {
  lineSegments,
  linearScale,
  logDomain,
  logScale,
  logTicksIn,
  monthsBetween,
  niceCeil,
  niceTicks,
  reserveClass,
  spreadLabels,
  textWidth,
  timeScale,
  timeTicks,
  wantsLog,
} from "../geometry";
import { layoutTimeline, TIMELINE_LABEL_PX } from "../Timeline";

describe("scales and ticks", () => {
  it("linear and log scales map onto 0..100 and clamp", () => {
    const x = linearScale(0, 50);
    expect([x(0), x(25), x(50), x(80), x(-1)]).toEqual([0, 50, 100, 100, 0]);
    const l = logScale(0.1, 10);
    expect([l(0.1), l(1), l(10)]).toEqual([0, 50, 100]);
  });
  it("nice ticks are round and cover the maximum", () => {
    expect(niceCeil(7)).toBe(10);
    expect(niceCeil(0.3)).toBe(0.5);
    expect(niceTicks(0, 10, 4)).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(niceTicks(0, 8.7, 2)).toEqual([0, 5, 10]);
    expect(niceTicks(0, 1_050_000, 4).at(-1)).toBeGreaterThanOrEqual(1_050_000);
  });
  it("log domains snap to 1-2-5 steps and keep gridlines at powers of ten", () => {
    expect(logDomain(0.07, 10)).toEqual([0.05, 10]);
    expect(logDomain(0.1, 50)).toEqual([0.1, 50]);
    expect(logTicksIn(0.05, 50)).toEqual([0.1, 1, 10]);
    expect(wantsLog([0.07, 10])).toBe(true);
    expect(wantsLog([1, 10])).toBe(false);
  });
  it("time ticks: years when two or more year starts fit, else months, never more than asked", () => {
    expect(timeTicks("2023-03-01", "2026-12-22", 5).map((t) => t.iso)).toEqual(["2024-01-01", "2025-01-01", "2026-01-01"]);
    const long = timeTicks("2010-01-01", "2026-12-22", 5);
    expect(long.length).toBeLessThanOrEqual(5);
    expect(long.every((t) => t.kind === "year")).toBe(true);
    const short = timeTicks("2026-02-19", "2026-12-18", 5);
    expect(short.map((t) => t.iso)).toEqual(["2026-04-01", "2026-07-01", "2026-10-01"]);
    expect(short.every((t) => t.kind === "month")).toBe(true);
    const x = timeScale("2026-01-01", "2026-12-31");
    expect(x("2026-01-01")).toBe(0);
    expect(x("2026-12-31")).toBe(100);
    expect(monthsBetween("2024-05-13", "2027-01-14")).toBe(32);
  });
});

describe("labels", () => {
  it("text width grows with length and capitals", () => {
    expect(textWidth("GPT-6.3 Astra", 13)).toBeGreaterThan(textWidth("GPT-6", 13));
    expect(textWidth("WWW", 12)).toBeGreaterThan(textWidth("iii", 12));
  });
  it("spread labels keep the minimum gap, stay in bounds and keep order", () => {
    const ideals = [10, 11, 12, 13, 50, 51, 200, 205];
    const out = spreadLabels(ideals, 18, 0, 220);
    for (let i = 1; i < out.length; i++) expect(out[i]! - out[i - 1]!).toBeGreaterThanOrEqual(18 - 0.11);
    expect(out[0]).toBeGreaterThanOrEqual(0);
    expect(out.at(-1)).toBeLessThanOrEqual(220);
    // A lone label far from the others stays where it belongs.
    expect(spreadLabels([5, 100], 18, 0, 200)).toEqual([5, 100]);
  });
  it("a dense timeline never overlaps labels and keeps every label within the 360px budget or drops its date", () => {
    const events = Array.from({ length: 34 }, (_, i) => ({
      key: `m${i}`,
      date: `2026-${String(1 + Math.floor(i / 3)).padStart(2, "0")}-${String(1 + (i % 3) * 9).padStart(2, "0")}`,
      label: i % 5 === 0 ? "Gemini 3.5 Flash-Lite" : `GPT-6.${i}`,
      dateLabel: "Jul 21",
      color: "#191919",
    }));
    const L = layoutTimeline(events);
    const ys = L.labels.map((l) => l.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(18.9);
    for (const l of L.labels) if (l.date) expect(textWidth(l.text, 13) + 8 + textWidth(l.date, 12)).toBeLessThanOrEqual(TIMELINE_LABEL_PX);
    expect(Math.max(...ys)).toBeLessThan(L.height);
  });
  it("reserve classes round up to whole rems within 1..10", () => {
    expect(reserveClass("r", 40)).toBe("chart-r-3");
    expect(reserveClass("l", 0)).toBe("chart-l-1");
    expect(reserveClass("r", 999)).toBe("chart-r-10");
  });
});

describe("line segments", () => {
  it("steps hold each value until the next point and extend to the end", () => {
    const segs = lineSegments(
      [
        { x: 0, y: 10 },
        { x: 50, y: 20 },
      ],
      { step: true, endX: 100 },
    );
    expect(segs).toEqual([
      { x1: 0, y1: 10, x2: 50, y2: 10 },
      { x1: 50, y1: 10, x2: 50, y2: 20 },
      { x1: 50, y1: 20, x2: 100, y2: 20 },
    ]);
  });
  it("straight lines skip gaps", () => {
    const segs = lineSegments(
      [
        { x: 0, y: 10 },
        { x: 50, y: null },
        { x: 100, y: 30 },
      ],
      { step: false },
    );
    expect(segs).toEqual([]);
  });
});
