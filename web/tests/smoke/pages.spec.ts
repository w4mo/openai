/**
 * Suite A, per-page checks: every exported page in both languages
 * (load, structure, overflow at 4 widths, axe at 2 widths, internal links).
 */
import { expect, test } from "@playwright/test";
import { definePageChecks } from "../support/site";
import { ORIGIN, PAGES } from "./site";

test("page discovery finds pages in both language trees", () => {
  expect(PAGES.filter((p) => p.lang === "en").length, "English pages in out/").toBeGreaterThan(0);
  expect(PAGES.filter((p) => p.lang === "tr").length, "Turkish pages in out/").toBeGreaterThan(0);
  test.info().annotations.push({ type: "pages", description: String(PAGES.length) });
});

definePageChecks({ label: "site", origin: ORIGIN, pages: PAGES });
