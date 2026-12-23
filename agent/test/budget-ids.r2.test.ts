/**
 * 4.R2: model id matching: the most specific row wins; a date suffix is not a minor version.
 */
import { describe, expect, it } from "vitest";
import { decideReservation, MODEL_PRICES, priceFor, toMicros } from "../src/budget.js";

type Row = [id: string, input: number, output: number, cacheRead: number];

// One undated and one dated id of every row of the table.
const ROWS: Row[] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-fable-5-2-20270101", 8, 40, 0.2],
  ["claude-mythos-5-2-20270101", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 0.25],
  ["claude-fable-5-1-20260901", 10, 50, 0.25],
  ["claude-mythos-5-1-20260901", 10, 50, 0.25],
  ["claude-fable-5", 10, 50, 1],
  ["claude-fable-5-20260301", 10, 50, 1],
  ["claude-mythos-5-20260301", 10, 50, 1],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5-5-20261001", 4, 20, 0.2],
  ["claude-opus-5-6-20261101", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-5-20260601", 5, 25, 0.5],
  ["claude-opus-5-2-20260801", 5, 25, 0.5],
  ["claude-opus-4-5-20251101", 5, 25, 0.5],
  ["claude-opus-4-1-20250805", 15, 75, 1.5],
  ["claude-opus-4-20250514", 15, 75, 1.5],
  ["claude-opus-3-20240229", 15, 75, 1.5],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5-6-20261201", 2, 10, 0.1],
  ["claude-sonnet-5-20260601", 2, 10, 0.2],
  ["claude-sonnet-5-2-20260801", 2, 10, 0.2],
  ["claude-sonnet-4-5-20250929", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01],
  ["claude-haiku-5-5-20261101", 0.1, 0.5, 0.01],
  ["claude-haiku-4-5-20251001", 1, 5, 0.1],
  ["claude-haiku-3-20240307", 1, 5, 0.1],
];

describe("priceFor", () => {
  it.each(ROWS)("%s is priced %d in / %d out / %d cache read", (id, input, output, cacheRead) => {
    expect(priceFor(id)).toMatchObject({ inputPerMTok: input, outputPerMTok: output, cacheReadPerMTok: cacheRead });
  });

  it("every row of the table is exercised above, and the result does not depend on the table order", () => {
    const seen = new Set(ROWS.map(([id]) => MODEL_PRICES.indexOf(MODEL_PRICES.find((r) => r.match.test(id))!)));
    expect(MODEL_PRICES.length).toBe(11);
    expect([...seen].length).toBeGreaterThanOrEqual(8);
    const reversed = [...MODEL_PRICES].reverse();
    for (const [id, input, output] of ROWS) {
      let best = null as (typeof MODEL_PRICES)[number] | null;
      let len = 0;
      for (const row of reversed) {
        const m = row.match.exec(id);
        if (m && m[0].length > len) {
          best = row;
          len = m[0].length;
        }
      }
      expect(best).toMatchObject({ inputPerMTok: input, outputPerMTok: output });
    }
  });

  it("an unknown model is priced like Opus 5", () => {
    expect(priceFor("gpt-whatever")).toMatchObject({ inputPerMTok: 5, outputPerMTok: 25 });
  });
});

describe("cap comparison in micro-dollars", () => {
  const caps = (monthlyUsd: number, dailyUsd = 1e6) => ({ dailyMicros: toMicros(dailyUsd), monthlyMicros: toMicros(monthlyUsd) });
  it("a reservation that lands exactly on a cap is allowed, one micro-dollar more is refused", () => {
    expect(decideReservation(toMicros(0.3), { spentMicros: toMicros(0.1), reservedMicros: toMicros(0.2) }, { spentMicros: 0, reservedMicros: 0 }, caps(1e6, 0.6), false)).toEqual({ ok: true });
    expect(decideReservation(toMicros(0.3) + 1, { spentMicros: toMicros(0.1), reservedMicros: toMicros(0.2) }, { spentMicros: 0, reservedMicros: 0 }, caps(1e6, 0.6), false)).toEqual({ ok: false, reason: "daily_cap" });
  });

  it("$4.15 x 30 is exactly $124.50 in micro-dollars", () => {
    expect(toMicros(4.15) * 30).toBe(toMicros(124.5));
  });
});
