import { describe, expect, it } from "vitest";
import { dayStartMs, emitDateTime, emitRfc822, isFutureDay, siteToday } from "../site-dates";

// Fixed clocks on both sides of midnight UTC. Istanbul is UTC+3, so between 21:00Z
// and 24:00Z it is already the next calendar day there.
const BEFORE_IST_MIDNIGHT = Date.parse("2026-12-22T20:30:00Z"); // 23:30 on the 22nd in Istanbul
const AFTER_IST_MIDNIGHT = Date.parse("2026-12-22T21:30:00Z"); // 00:30 on the 23rd in Istanbul, still the 22nd in UTC
const AFTER_UTC_MIDNIGHT = Date.parse("2026-12-23T00:30:00Z"); // 03:30 on the 23rd in Istanbul

describe("site dates: content dates are calendar dates in Europe/Istanbul", () => {
  it("today is the Istanbul day, not the UTC day", () => {
    expect(siteToday(BEFORE_IST_MIDNIGHT)).toBe("2026-12-22");
    expect(siteToday(AFTER_IST_MIDNIGHT)).toBe("2026-12-23");
    expect(siteToday(AFTER_UTC_MIDNIGHT)).toBe("2026-12-23");
  });

  it("a day starts at 00:00 Istanbul time (21:00Z the day before)", () => {
    expect(new Date(dayStartMs("2026-12-23")).toISOString()).toBe("2026-12-22T21:00:00.000Z");
  });

  it("future = after today in Istanbul", () => {
    expect(isFutureDay("2026-12-23", BEFORE_IST_MIDNIGHT)).toBe(true);
    expect(isFutureDay("2026-12-23", AFTER_IST_MIDNIGHT)).toBe(false);
    expect(isFutureDay("2026-12-23", AFTER_UTC_MIDNIGHT)).toBe(false);
    expect(isFutureDay("2026-12-24", AFTER_UTC_MIDNIGHT)).toBe(true);
    expect(isFutureDay("2026-12-22", BEFORE_IST_MIDNIGHT)).toBe(false);
  });

  it("emitted date-times carry the Istanbul offset and are never after the build instant", () => {
    // Today in Istanbul while UTC is still on the previous day: the start of the day is in the past.
    expect(emitDateTime("2026-12-23", AFTER_IST_MIDNIGHT)).toBe("2026-12-23T00:00:00+03:00");
    expect(Date.parse(emitDateTime("2026-12-23", AFTER_IST_MIDNIGHT))).toBeLessThanOrEqual(AFTER_IST_MIDNIGHT);
    expect(emitDateTime("2026-12-23", AFTER_UTC_MIDNIGHT)).toBe("2026-12-23T00:00:00+03:00");
    // A date after today (only if the gate was bypassed) is clamped to the build instant.
    expect(emitDateTime("2026-12-23", BEFORE_IST_MIDNIGHT)).toBe("2026-12-22T23:30:00+03:00");
    expect(Date.parse(emitDateTime("2026-12-23", BEFORE_IST_MIDNIGHT))).toBe(BEFORE_IST_MIDNIGHT);
    // Full date-times pass through unless they are in the future.
    expect(emitDateTime("2026-12-01T10:00:00Z", AFTER_UTC_MIDNIGHT)).toBe("2026-12-01T10:00:00Z");
  });

  it("RSS dates are the Istanbul day start in GMT, clamped to the build instant", () => {
    expect(emitRfc822("2026-12-23", AFTER_IST_MIDNIGHT)).toBe("Tue, 22 Dec 2026 21:00:00 GMT");
    expect(emitRfc822("2026-12-23", AFTER_UTC_MIDNIGHT)).toBe("Tue, 22 Dec 2026 21:00:00 GMT");
    expect(emitRfc822("2026-12-23", BEFORE_IST_MIDNIGHT)).toBe("Tue, 22 Dec 2026 20:30:00 GMT");
  });

  it("rejects malformed dates", () => {
    expect(() => dayStartMs("2026-12-3")).toThrow();
    expect(() => emitDateTime("not a date", AFTER_UTC_MIDNIGHT)).toThrow();
  });
});
