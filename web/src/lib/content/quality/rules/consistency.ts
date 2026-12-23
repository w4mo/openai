import type { Lang } from "../../langs";
import type { PostCtx } from "../types";

/**
 * Rule family 13: consistency and typography inside one post (warnings: the writer's repair round gets
 * them as hints, they never fail a post on their own).
 *
 *   style/mixed-date-formats   one prose date format per language
 *   style/multiplication-x     the letter "x" between numbers is written "×"
 */

const MONTHS: Record<Lang, string> = {
  en: "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec",
  tr: "Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|Kasım|Aralık|Oca|Şub|Nis|Haz|Tem|Ağu|Eyl|Eki|Kas|Ara",
};

export type DateFormat = "day-month-year" | "month-day-year" | "dotted" | "slashed" | "iso";

const DATE_EXAMPLE: Record<Lang, Record<DateFormat, string>> = {
  en: { "day-month-year": "18 December 2026", "month-day-year": "December 18, 2026", dotted: "18.12.2026", slashed: "18/12/2026", iso: "2026-12-18" },
  tr: { "day-month-year": "18 Aralık 2026", "month-day-year": "Aralık 18, 2026", dotted: "18.12.2026", slashed: "18/12/2026", iso: "2026-12-18" },
};

/** Date formats a text uses, with one example each. A month and year alone ("December 2026") is not a full date. */
export function dateFormatsIn(text: string, lang: Lang): Map<DateFormat, string> {
  const m = MONTHS[lang];
  const res: [DateFormat, RegExp][] = [
    ["iso", /(?<![\d-])\d{4}-\d{2}-\d{2}(?![\d-])/g],
    ["dotted", /(?<![\d.,])\d{1,2}\.\d{1,2}\.\d{4}(?![\d])/g],
    ["slashed", /(?<![\d/])\d{1,2}\/\d{1,2}\/\d{4}(?![\d])/g],
    ["day-month-year", new RegExp(`(?<![\\p{L}\\p{N}])\\d{1,2}\\s+(?:${m})\\.?\\s+\\d{4}(?![\\d])`, "giu")],
    ["month-day-year", new RegExp(`(?<![\\p{L}\\p{N}])(?:${m})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,\\s*\\d{4}(?![\\d])`, "giu")],
  ];
  const out = new Map<DateFormat, string>();
  for (const [name, re] of res) {
    const hit = text.match(re)?.[0];
    if (hit) out.set(name, hit);
  }
  return out;
}

/**
 * `10 x 0,07 $`, `3,000 / 1,000,000 x $2`: a spaced "x" between a figure and a figure or amount. Not matched:
 * "2x", "0.5x" or "1920x1080" (no spaces), version names, and "1920 x 1080" (two plain integers of three or
 * more digits are dimensions, not a product).
 */
const TIMES_X = /(?<![\p{L}\p{N}.,])(\d[\d.,]*)(?:\s?[$€%])?\s+x\s+([$€(]?\s?\d[\d.,]*)(?![\p{L}])/giu;
const isDimension = (left: string, right: string) => /^\d{3,}$/.test(left) && /^\d{3,}$/.test(right);

/** Verbatim quotations in a text ("...", “...”, «...», „...“), replaced by a space: a quoted source keeps its own date style. */
const QUOTATION = /"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|„[^“”\n]*[“”]/gu;
const withoutQuotations = (text: string) => text.replace(QUOTATION, " ");

export function consistencyRules({ post, a, report }: PostCtx): void {
  const lang = post.lang;
  const seen = new Map<DateFormat, { example: string; line: number }>();
  for (const b of a.blocks) {
    // The site's own prose only: not a block quotation, a quoted phrase or an inline code span (`gpt-4o-2024-08-06`).
    if (!b.inQuote) for (const [format, example] of dateFormatsIn(withoutQuotations(b.prose), lang)) if (!seen.has(format)) seen.set(format, { example, line: b.line });
    for (const m of b.text.matchAll(TIMES_X)) {
      if (isDimension(m[1]!, m[2]!)) continue;
      report({
        ruleId: "style/multiplication-x",
        severity: "warning",
        field: "body",
        line: b.line,
        message: `multiplication is written with the letter "x" ("${m[0].trim()}")`,
        hint: `Write the multiplication sign "×" between the numbers ("${m[0].trim().replace(/\s+x\s+/i, " × ")}").`,
      });
      break; // one finding per block is enough for the writer to fix them all
    }
  }
  if (seen.size >= 2) {
    const list = [...seen].map(([f, { example, line }]) => `${f} "${example}" (line ${line})`).join(", ");
    report({
      ruleId: "style/mixed-date-formats",
      severity: "warning",
      field: "body",
      line: Math.min(...[...seen.values()].map((v) => v.line)),
      message: `the text writes dates in ${seen.size} different formats: ${list}`,
      hint: `Use one date format in prose, in lists and in tables: "${DATE_EXAMPLE[lang]["day-month-year"]}". ISO (YYYY-MM-DD) belongs only in frontmatter and code.`,
    });
  }
}
