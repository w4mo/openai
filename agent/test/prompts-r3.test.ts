/**
 * Prompt rules added after the review of the last live drafts (writer.md and verifier.md, version 4):
 * the gate rules they mirror are in web/src/lib/content/quality (links/misleading-anchor,
 * language/untranslated-quotation, style/*), so the texts must keep stating them.
 */
import { describe, expect, it } from "vitest";
import { roleText, roleTextVersion } from "../src/roles/role-text.js";

describe("writer and verifier prompts, version 4", () => {
  it("are versioned 5 (v5 added the figure components; the v4 rules below still hold)", () => {
    expect(roleTextVersion("writer")).toBe("5");
    expect(roleTextVersion("verifier")).toBe("5");
  });

  it("the writer is told the Turkish rendering, link wording, date, multiplication, column and length rules, each with an example", () => {
    const w = roleText("writer");
    expect(w).toMatch(/followed in the same paragraph by its Turkish rendering/);
    expect(w).toContain("(site çevirisi: arka uç modeli ve araç kullanımı ayrıca faturalandırılır)");
    expect(w).toMatch(/Link text must never present a page of this site as a company's own page/);
    expect(w).toContain("[our pricing table](/pricing/)");
    expect(w).toMatch(/one date format in the whole text/);
    expect(w).toContain('"×", not the letter x');
    expect(w).toMatch(/move the value into the sentence above the table/i);
    expect(w).toMatch(/aim for 70 or fewer/);
    expect(w).toContain("sesli ses modeli");
    // No instruction left that contradicts the new rules.
    expect(w).not.toMatch(/dates as "22\.12\.2026"/);
    expect(w).not.toMatch(/\d x \$?\d/);
  });

  it("the verifier checks the Turkish renderings and the link wording", () => {
    const v = roleText("verifier");
    expect(v).toMatch(/Every English quotation in the Turkish version must be followed/);
    expect(v).toMatch(/link text never presents a page of this site as a company's own page/);
  });
});
