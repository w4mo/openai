import type { BodyAnalysis, TableInfo } from "../analyze";
import { findMentions, mentionKey } from "../entity-index";
import { DATA } from "../text";
import type { PostCtx } from "../types";

/** A table that qualifies as an original contribution: enough data rows and columns. */
export function qualifyingTables(a: BodyAnalysis, minRows: number, minCols: number): TableInfo[] {
  return a.tables.filter((t) => t.dataRows >= minRows && t.columns >= minCols);
}

const OP = "(?:[x×*/÷+\\-−]|times|çarpı)";
const NUM = "\\$?\\d[\\d.,]*(?:\\s?\\$)?";
/** `3,000 / 1,000,000 x $2 = $0.006`: at least one operator between numbers and an `=` with a numeric result. */
const CALC_EQUALS = new RegExp(`${NUM}\\s*${OP}\\s*${NUM}(?:\\s*${OP}\\s*${NUM})*\\s*=\\s*[~≈]?\\$?\\d`, "u");
/** `1,000 x $2 + 2,000 x $0.10`: two products added together (a worked cost sum without an `=`). */
const CALC_SUM = new RegExp(`${NUM}\\s*[x×*]\\s*${NUM}\\s*\\+\\s*${NUM}\\s*[x×*]\\s*${NUM}`, "u");

export function hasWorkedCalculation(a: BodyAnalysis): boolean {
  const texts = [...a.blocks.filter((b) => b.kind !== "tableRow").map((b) => b.text), ...a.codeBlocks.map((c) => c.value)];
  return texts.some((t) => CALC_EQUALS.test(t) || CALC_SUM.test(t));
}

function dateStart(lang: "en" | "tr"): RegExp {
  const months = DATA[lang].months.join("|");
  return new RegExp(
    "^[\\s*_`]*(?:" +
      "\\d{4}-\\d{2}(?:-\\d{2})?" +
      "|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}" +
      `|(?:${months})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}` +
      `|\\d{1,2}\\s+(?:${months})\\.?\\s+\\d{4}` +
      `|(?:${months})\\.?\\s+\\d{4}` +
      "|Q[1-4]\\s+\\d{4}|\\d{4}\\s+Q[1-4]" +
      "|(?:19|20)\\d{2}(?![\\d.,]))",
    "iu",
  );
}

/** A list where at least `minItems` items start with a date. */
export function hasDatedTimeline(a: BodyAnalysis, lang: "en" | "tr", minItems: number): boolean {
  const re = dateStart(lang);
  return a.lists.some((l) => l.items.filter((i) => re.test(i.text)).length >= minItems);
}

/**
 * Rule family 2: original contribution (a table, a worked calculation, a dated timeline, or a
 * figure). A figure counts because it can only render from checked data: entity figures from the
 * entity files, data figures from a table the content check parsed and tied to a listed source
 * (an invalid figure fails the content check before the gate runs).
 */
export function originalityRules(ctx: PostCtx): void {
  const { post, a, cfg, report, world } = ctx;
  const o = cfg.originality;
  const tables = qualifyingTables(a, o.tableMinDataRows, o.tableMinColumns);
  const calc = hasWorkedCalculation(a);
  const timeline = hasDatedTimeline(a, post.lang, o.timelineMinItems);
  const figure = a.figures.length > 0;
  if (tables.length === 0 && !calc && !timeline && !figure) {
    report({
      ruleId: "originality/missing",
      severity: "error",
      field: "body",
      message:
        `no original contribution found: no table with >= ${o.tableMinDataRows} data rows and >= ${o.tableMinColumns} columns, ` +
        `no worked calculation (numbers combined with an operator and "= result"), no dated list of >= ${o.timelineMinItems} items, and no figure`,
      hint:
        "Add something a reader cannot get from one source page: a comparison table pulling figures from several sources, " +
        "a worked cost example written out step by step (3,000 / 1,000,000 × $2 = $0.006), a dated timeline list (`- 11 December 2026: ...`), " +
        'or a figure (docs/figures.md), e.g. <PriceBars models="a,b,c" />.',
    });
  }

  // A column whose cells are all the same carries no information: state the value once in a
  // sentence instead (seen in a live run: a "Input" column reading "text" in every row).
  for (const t of a.tables) {
    if (t.dataRows < 3) continue;
    for (let c = 1; c < t.columns; c++) {
      // Cells are compared with their link targets: the same link text pointing at different pages is not one value.
      const cells = (t.cellKeys ?? t.rows).map((r) => (r[c] ?? "").replace(/\s+/g, " ").trim().toLowerCase());
      if (cells.some((x) => x === "") || new Set(cells).size !== 1) continue;
      report({
        ruleId: "originality/constant-column",
        severity: "warning",
        field: "body",
        line: t.line,
        message: `table column "${(t.header[c] ?? `#${c + 1}`).slice(0, 60)}" has the same value ("${t.rows[0]![c]!.slice(0, 40)}") in all ${t.dataRows} rows`,
        hint: "Drop the column and state the shared value once in a sentence next to the table.",
      });
    }
  }

  if (post.type === "comparison") {
    const covering = a.tables.filter((t) => {
      const named = new Set(findMentions(world, t.text, { context: post }).map(mentionKey));
      return named.size >= 2 && t.dataRows >= 2;
    });
    if (covering.length === 0) {
      report({
        ruleId: "originality/comparison-table",
        severity: "error",
        field: "body",
        message: "a comparison post needs a table that covers at least 2 tracked entities (companies or models) side by side",
        hint: "Add a table with one row (or column) per entity and the same attributes for each (price, context window, release date), naming the entities exactly as in their entity files.",
      });
    }
  }
}
