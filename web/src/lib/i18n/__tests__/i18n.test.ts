import { describe, expect, it } from "vitest";
import { MODEL_STATUSES, POST_TYPES } from "../../content/schemas";
import {
  dictionaries,
  formatDateLong,
  formatDateMedium,
  formatDateShort,
  formatNumber,
  formatReadingTime,
  formatSourceCount,
  formatUsdPerMTok,
  otherLang,
} from "..";

/** Recursively collects key paths, so both dictionaries can be compared at runtime too. */
function keys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

describe("dictionaries", () => {
  it("have the same keys in both languages", () => {
    expect(keys(dictionaries.tr).sort()).toEqual(keys(dictionaries.en).sort());
  });

  it("name every post type and model status", () => {
    for (const lang of ["en", "tr"] as const) {
      for (const t of POST_TYPES) expect(dictionaries[lang].postType[t]).toBeTruthy();
      for (const s of MODEL_STATUSES) expect(dictionaries[lang].modelStatus[s]).toBeTruthy();
    }
  });

  it("contain the required footer notice", () => {
    expect(dictionaries.en.footer.notice).toBe(
      "Written by AI, run by a human publisher. Every claim links to its source.",
    );
    expect(dictionaries.en.footer.disclaimer).toBe("Independent publication, not affiliated with OpenAI.");
  });
});

describe("formatters", () => {
  it("format calendar dates in UTC regardless of the machine timezone", () => {
    expect(formatDateLong("en", "2026-12-22")).toBe("December 22, 2026");
    expect(formatDateLong("tr", "2026-12-22")).toBe("22 Aralık 2026");
    expect(formatDateMedium("en", "2026-12-01")).toBe("Dec 1, 2026");
    expect(formatDateMedium("tr", "2026-12-01")).toBe("1 Ara 2026");
    expect(formatDateShort("en", "2026-12-22")).toBe("Dec 22");
    expect(formatDateShort("tr", "2026-12-22")).toBe("22 Ara");
    expect(formatDateLong("en", "2026-12-22T23:30:00Z")).toBe("December 22, 2026");
    expect(() => formatDateLong("en", "nope")).toThrow();
  });

  it("format numbers and prices per locale", () => {
    expect(formatNumber("en", 1048576)).toBe("1,048,576");
    expect(formatNumber("tr", 1048576)).toBe("1.048.576");
    // Token counts keep every digit: a 1,050,000-token window is never shown as "1.1M".
    expect(formatNumber("en", 1050000)).toBe("1,050,000");
    expect(formatNumber("tr", 1050000)).toBe("1.050.000");
    expect(formatUsdPerMTok("en", 2.5)).toBe("$2.50");
    expect(formatUsdPerMTok("en", 0.075)).toBe("$0.075");
    expect(formatUsdPerMTok("tr", 2.5)).toBe("2,50\u00a0$");
  });

  it("format reading time and source counts", () => {
    expect(formatReadingTime("en", 9)).toBe("9 min read");
    expect(formatReadingTime("tr", 9)).toBe("9 dk okuma");
    expect(formatReadingTime("en", 0)).toBe("1 min read");
    expect(formatSourceCount("en", 1)).toBe("1 source");
    expect(formatSourceCount("en", 12)).toBe("12 sources");
    expect(formatSourceCount("tr", 12)).toBe("12 kaynak");
  });

  it("knows the other language", () => {
    expect(otherLang("en")).toBe("tr");
    expect(otherLang("tr")).toBe("en");
  });
});
