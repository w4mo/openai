/**
 * Money in charts reads as in the tables and prose next to them: "$1.20" in English, "1,20 $" in
 * Turkish (the site's house style; the sign after the number, kept on the same line). Value labels,
 * axis ticks, author-table units and the price summaries in legends all go through the one formatter
 * in lib/i18n/format.ts.
 */
import { describe, expect, it } from "vitest";
import { formatUsd, formatUsdPerMTok } from "@/lib/i18n";
import { unitFormat, unitTick, usd, usdTick } from "../format";

const NBSP = "\u00a0";

describe("chart money formatters (EN, TR)", () => {
  it("value labels", () => {
    expect(usd("en")(1.2)).toBe("$1.20");
    expect(usd("tr")(1.2)).toBe(`1,20${NBSP}$`);
    expect(usd("tr")(0.075)).toBe(`0,075${NBSP}$`);
  });

  it("axis ticks", () => {
    expect(usdTick("en")(0.5)).toBe("$0.50");
    expect(usdTick("en")(10)).toBe("$10");
    expect(usdTick("tr")(0.5)).toBe(`0,50${NBSP}$`);
    expect(usdTick("tr")(10)).toBe(`10${NBSP}$`);
    expect(usdTick("tr")(1000)).toBe(`1.000${NBSP}$`);
  });

  it("author-table units and their ticks", () => {
    for (const unit of ["usd", "usd-per-mtok"] as const) {
      expect(unitFormat("en", unit)(8.06)).toBe("$8.06");
      expect(unitFormat("tr", unit)(8.06)).toBe(`8,06${NBSP}$`);
      expect(unitTick("en", unit)(2)).toBe("$2");
      expect(unitTick("tr", unit)(2)).toBe(`2${NBSP}$`);
    }
  });

  it("the site's tables use the same formatter", () => {
    expect(formatUsdPerMTok("tr", 1.2)).toBe(usd("tr")(1.2));
    expect(formatUsd("tr", 1.2, { minimumFractionDigits: 2, maximumFractionDigits: 2 })).toBe(`1,20${NBSP}$`);
    expect(formatUsd("en", 1.2, { minimumFractionDigits: 2, maximumFractionDigits: 2 })).toBe("$1.20");
  });
});
