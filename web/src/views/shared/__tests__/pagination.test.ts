import { describe, expect, it } from "vitest";
import { fitSentences } from "@/components/model-list";
import { getDictionary } from "@/lib/i18n";
import { buildMetadata } from "../metadata";
import { continuationParams, listDescription } from "../pagination";
import { PLACEHOLDER_PARAM } from "../params";

describe("continuationParams", () => {
  it("pages 2..N of each list, or one placeholder when no list has a second page", () => {
    expect(continuationParams([{ base: { company: "a" }, total: 45, size: 20 }, { base: { company: "b" }, total: 3, size: 20 }], { company: PLACEHOLDER_PARAM })).toEqual([
      { company: "a", n: "2" },
      { company: "a", n: "3" },
    ]);
    expect(continuationParams([{ base: {}, total: 20, size: 20 }], {})).toEqual([{ n: PLACEHOLDER_PARAM }]);
  });
});

describe("paged meta descriptions stay within 120-160 characters after the page prefix", () => {
  const subjects = [null, "OpenAI", "Anthropic", "Moonshot AI", "API pricing", "Model guides", "Yapay zekâ API fiyatları"];
  for (const lang of ["en", "tr"] as const) {
    for (const subject of subjects) {
      for (const [n, total] of [
        [2, 45],
        [9, 180],
        [50, 1000],
      ]) {
        it(`[${lang}] ${subject ?? "(feed)"} page ${n} of ${total} posts`, () => {
          const description = listDescription(lang, n, () => "unused", { subject, total, size: 20 });
          const meta = buildMetadata(lang, { title: "x", description, page: { type: "home", pageNumber: n } });
          const len = String(meta.description).length;
          expect(len, String(meta.description)).toBeGreaterThanOrEqual(120);
          expect(len, String(meta.description)).toBeLessThanOrEqual(160);
        });
      }
    }
  }

  for (const lang of ["en", "tr"] as const) {
    for (const count of [1, 3, 60, 1000]) {
      it(`[${lang}] archive page 1 with ${count} posts`, () => {
        const d = fitSentences(getDictionary(lang).blog.description(count));
        expect(d.length, d).toBeGreaterThanOrEqual(120);
        expect(d.length, d).toBeLessThanOrEqual(160);
      });
    }
  }

  it("paged home titles fit 60 characters with the suffix", () => {
    for (const lang of ["en", "tr"] as const) {
      const meta = buildMetadata(lang, { title: getDictionary(lang).home.pagedTitle, description: "d", page: { type: "home", pageNumber: 50 } });
      expect((meta.title as { absolute: string }).absolute.length).toBeLessThanOrEqual(60);
    }
  });
});
