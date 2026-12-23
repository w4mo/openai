/**
 * Cost booking against the official price table and the runs recorded on 2026-12-22.
 *
 * The old table priced every token of a run (including the small model WebFetch uses) at
 * the role model's rates, with pre-5.5 prices, and replaced any SDK figure below half of
 * that: it booked ~3x (Opus), ~4.4x (Sonnet) and ~8.6x (Haiku) the SDK's figures. The new
 * one prices each model's tokens at its own list price and replaces a reported cost only
 * below a quarter of that estimate (missing, zero, broken figures).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chargeableMicros, estimateCostUsd, IMPLAUSIBLY_LOW_FRACTION, priceFor, toMicros, toUsd } from "../src/budget.js";

interface Recorded {
  name: string;
  model: string;
  sdkCostUsd: number;
  previouslyBookedUsd?: number;
  byModel: Array<{ model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; cacheWrite1hTokens?: number }>;
}
const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/recorded-run-costs.json"), "utf8")) as { recorded: Recorded[]; measured: Recorded[] };

const sum = (r: Recorded) =>
  r.byModel.reduce((a, m) => ({ inputTokens: a.inputTokens + m.inputTokens, outputTokens: a.outputTokens + m.outputTokens, cacheReadTokens: a.cacheReadTokens + m.cacheReadTokens, cacheCreationTokens: a.cacheCreationTokens + m.cacheCreationTokens }), {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  });

/** The arithmetic the old table used: all tokens at the role model's old family price, cache write 1.25x, read 0.1x input. */
function oldEstimate(model: string, u: ReturnType<typeof sum>): number {
  const p = /haiku/.test(model) ? [1, 5] : /sonnet/.test(model) ? [3, 15] : [5, 25];
  return (u.inputTokens * p[0]! + u.cacheCreationTokens * p[0]! * 1.25 + u.cacheReadTokens * p[0]! * 0.1 + u.outputTokens * p[1]!) / 1e6;
}

describe("official price table (platform.claude.com/docs/en/about-claude/pricing, 2026-12-22)", () => {
  it("has the current models' input, cache write (5m, 1h), cache read and output prices", () => {
    expect(priceFor("claude-opus-5-5")).toMatchObject({ inputPerMTok: 4, cacheWrite5mPerMTok: 5, cacheWrite1hPerMTok: 8, cacheReadPerMTok: 0.2, outputPerMTok: 20 });
    expect(priceFor("claude-sonnet-5-5")).toMatchObject({ inputPerMTok: 2, cacheWrite5mPerMTok: 2.5, cacheWrite1hPerMTok: 4, cacheReadPerMTok: 0.1, outputPerMTok: 10 });
    expect(priceFor("claude-haiku-5-5")).toMatchObject({ inputPerMTok: 0.1, cacheWrite5mPerMTok: 0.125, cacheWrite1hPerMTok: 0.2, cacheReadPerMTok: 0.01, outputPerMTok: 0.5 });
    expect(priceFor("claude-opus-5")).toMatchObject({ inputPerMTok: 5, cacheReadPerMTok: 0.5, outputPerMTok: 25 });
    expect(priceFor("claude-sonnet-5")).toMatchObject({ inputPerMTok: 2, cacheReadPerMTok: 0.2 });
    expect(priceFor("claude-haiku-4-5")).toMatchObject({ inputPerMTok: 1, outputPerMTok: 5 });
    expect(priceFor("claude-fable-5-2")).toMatchObject({ inputPerMTok: 8, outputPerMTok: 40 });
    expect(priceFor("some-future-model")).toMatchObject({ inputPerMTok: 5, outputPerMTok: 25 });
  });

  it("prices each model's tokens at its own rates, 1-hour cache writes at the 1-hour rate", () => {
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      byModel: [
        { model: "claude-opus-5-5", inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000, cacheCreationTokens: 200_000, cacheWrite1hTokens: 100_000 },
        { model: "claude-haiku-5-5", inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      ],
    };
    // Opus: 4 + 2 (output) + 0.2 (reads) + 0.5 (5m writes) + 0.8 (1h writes); Haiku: 0.1.
    expect(estimateCostUsd("claude-opus-5-5", usage)).toBeCloseTo(4 + 2 + 0.2 + 0.5 + 0.8 + 0.1, 9);
    // Without a breakdown, everything is priced at the role's model.
    expect(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 })).toBeCloseTo(2, 9);
  });
});

describe("the recorded live runs", () => {
  it.each(fixture.recorded.map((r) => [r.name, r] as const))("%s: the old arithmetic reproduces what was booked; now the SDK figure is booked", (_name, r) => {
    const usage = { ...sum(r), byModel: r.byModel };
    // The reconstruction is faithful: the old arithmetic gives the amount booked on the day (within 1%).
    expect(oldEstimate(r.model, sum(r)) / r.previouslyBookedUsd!).toBeCloseTo(1, 2);
    // The per-model estimate at official prices tracks the SDK figure (Haiku's over-100K tier explains the gap there).
    const est = estimateCostUsd(r.model, usage);
    expect(est / r.sdkCostUsd).toBeGreaterThan(0.75);
    expect(est / r.sdkCostUsd).toBeLessThan(1.25);
    // And the booking is the SDK's own figure, within a micro-dollar.
    const charge = chargeableMicros(r.sdkCostUsd, toMicros(5), r.model, usage);
    expect(charge.basis).toBe("reported");
    expect(Math.abs(toUsd(charge.micros) - r.sdkCostUsd)).toBeLessThan(1e-6);
  });

  it("the production runs together: booked equals the SDK total; the old booking was more than 2.5 times it", () => {
    const prod = fixture.recorded.filter((r) => r.name.startsWith("run-"));
    const sdk = prod.reduce((a, r) => a + r.sdkCostUsd, 0);
    const booked = prod.reduce((a, r) => a + toUsd(chargeableMicros(r.sdkCostUsd, toMicros(5), r.model, { ...sum(r), byModel: r.byModel }).micros), 0);
    const before = prod.reduce((a, r) => a + r.previouslyBookedUsd!, 0);
    expect(booked).toBeCloseTo(sdk, 5);
    expect(before / sdk).toBeGreaterThan(2.5);
  });

  it.each((fixture.measured ?? []).map((r) => [r.name, r] as const))("measured run %s: booked within 2% of the SDK figure", (_name, r) => {
    const usage = { ...sum(r), byModel: r.byModel };
    const charge = chargeableMicros(r.sdkCostUsd, toMicros(5), r.model, usage);
    expect(charge.basis).toBe("reported");
    expect(Math.abs(toUsd(charge.micros) / r.sdkCostUsd - 1)).toBeLessThan(0.02);
    expect(estimateCostUsd(r.model, usage) / r.sdkCostUsd).toBeGreaterThan(0.5);
  });
});

describe("the implausibly-low guard still catches broken figures", () => {
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, byModel: [{ model: "claude-opus-5-5", inputTokens: 200_000, outputTokens: 20_000, cacheReadTokens: 0, cacheCreationTokens: 0 }] };
  const est = estimateCostUsd("claude-opus-5-5", usage); // 0.8 + 0.4 = 1.2

  it("zero or a tiny figure after heavy token use is replaced by the estimate", () => {
    expect(est).toBeCloseTo(1.2, 9);
    expect(chargeableMicros(0, toMicros(5), "claude-opus-5-5", usage)).toMatchObject({ basis: "estimate", micros: toMicros(est) });
    expect(chargeableMicros(0.0001, toMicros(5), "claude-opus-5-5", usage).basis).toBe("estimate");
    expect(chargeableMicros(est * IMPLAUSIBLY_LOW_FRACTION * 0.99, toMicros(5), "claude-opus-5-5", usage).basis).toBe("estimate");
  });

  it("a plausible figure, even well below list price (e.g. a discount), is kept", () => {
    expect(chargeableMicros(est * 0.3, toMicros(5), "claude-opus-5-5", usage)).toMatchObject({ basis: "reported", micros: toMicros(est * 0.3) });
    expect(chargeableMicros(est * 1.5, toMicros(5), "claude-opus-5-5", usage).basis).toBe("reported");
  });

  it("missing, NaN, negative or infinite means the full reservation", () => {
    for (const bad of [null, Number.NaN, -1, Number.POSITIVE_INFINITY]) expect(chargeableMicros(bad as number | null, 4242, "claude-opus-5-5", usage)).toMatchObject({ basis: "reservation", micros: 4242 });
  });
});
