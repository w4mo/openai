/**
 * entities/pricing-as-of-future uses the site's one date rule (lib/site-dates.ts): content dates are
 * Europe/Istanbul days, and a date after today there is in the future. Fixed clocks on both sides of
 * midnight UTC.
 */
import { describe, expect, it } from "vitest";
import { acmeOne, betaMini, makePost, run } from "./helpers";

const withAsOf = (asOf: string) => ({ models: [acmeOne, { ...betaMini, pricing: { ...betaMini.pricing!, asOf } }] });
const flagged = (asOf: string, iso: string) =>
  run([makePost()], { now: () => Date.parse(iso) }, withAsOf(asOf)).some((i) => i.ruleId === "entities/pricing-as-of-future");

describe("entities/pricing-as-of-future", () => {
  it("is judged by the Istanbul day", () => {
    // 23:30 on the 22nd in Istanbul: the 23rd is tomorrow.
    expect(flagged("2026-12-23", "2026-12-22T20:30:00Z")).toBe(true);
    // 00:30 on the 23rd in Istanbul (21:30Z on the 22nd): today.
    expect(flagged("2026-12-23", "2026-12-22T21:30:00Z")).toBe(false);
    // After midnight UTC: the 23rd is today, the 24th is not.
    expect(flagged("2026-12-23", "2026-12-23T00:30:00Z")).toBe(false);
    expect(flagged("2026-12-24", "2026-12-23T00:30:00Z")).toBe(true);
  });
});
