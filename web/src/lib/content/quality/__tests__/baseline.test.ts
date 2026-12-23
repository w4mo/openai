import { describe, expect, it } from "vitest";
import { ids, makePost, run } from "./helpers";

describe("baseline fixtures", () => {
  it("the sample en and tr posts pass every rule (automatic entity links satisfy links/internal-min)", () => {
    const issues = run([makePost({ lang: "en" }), makePost({ lang: "tr" })]);
    expect(issues.map((i) => `${i.severity} ${i.ruleId} ${i.message}`)).toEqual([]);
    expect(ids(issues)).toEqual([]);
  });
});
