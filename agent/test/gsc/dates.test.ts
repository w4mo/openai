import { describe, expect, it } from "vitest";
import { addDays, dayRange, gscDayOf } from "../../src/gsc/dates.js";

describe("Search Console days are Pacific-time days", () => {
  it("winter (PST, UTC-8): the day turns at 08:00 UTC", () => {
    expect(gscDayOf(new Date("2026-12-22T07:59:59Z"))).toBe("2026-12-21");
    expect(gscDayOf(new Date("2026-12-22T08:00:00Z"))).toBe("2026-12-22");
  });

  it("summer (PDT, UTC-7): the day turns at 07:00 UTC", () => {
    expect(gscDayOf(new Date("2026-07-01T06:59:59Z"))).toBe("2026-06-30");
    expect(gscDayOf(new Date("2026-07-01T07:00:00Z"))).toBe("2026-07-01");
  });

  it("follows the daylight saving changes (2026-03-08 and 2026-11-01)", () => {
    expect(gscDayOf(new Date("2026-03-08T07:59:59Z"))).toBe("2026-03-07"); // still PST
    expect(gscDayOf(new Date("2026-03-08T08:00:00Z"))).toBe("2026-03-08");
    expect(gscDayOf(new Date("2026-03-09T06:59:59Z"))).toBe("2026-03-08"); // PDT already: 23:59
    expect(gscDayOf(new Date("2026-11-01T06:59:59Z"))).toBe("2026-10-31"); // PDT
    expect(gscDayOf(new Date("2026-11-02T07:59:59Z"))).toBe("2026-11-01"); // PST: 23:59
  });

  it("a Turkish early morning is still the previous Pacific day", () => {
    // 2026-12-22 06:00 in Istanbul (UTC+3) is 03:00Z = 19:00 on the 21st in Los Angeles
    expect(gscDayOf(new Date("2026-12-22T06:00:00+03:00"))).toBe("2026-12-21");
  });

  it("day arithmetic crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(dayRange("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(dayRange("2026-12-02", "2026-12-01")).toEqual([]);
  });
});
