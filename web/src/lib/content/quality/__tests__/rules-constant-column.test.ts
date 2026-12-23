/**
 * originality/constant-column: a table column whose cells are all identical adds nothing
 * (seen in a live agent run: an "Input" column reading "text" in every row). A warning, so
 * the writer's repair round gets it as a hint; it never fails a post on its own.
 */
import { describe, expect, it } from "vitest";
import { makePost, run } from "./helpers";

const issues = (body: string) => run([makePost({ body })]).filter((i) => i.ruleId === "originality/constant-column");

const TABLE = (rows: string[]) => `| Model | Input | Price per 1M tokens |
| --- | --- | ---: |
${rows.join("\n")}`;

describe("originality/constant-column", () => {
  it("warns about a column with one value in every row (3+ rows), naming the column", () => {
    const found = issues(TABLE(["| A | text | $1 |", "| B | text | $2 |", "| C | Text | $3 |"]));
    expect(found).toHaveLength(1);
    expect(found[0]!.severity).toBe("warning");
    expect(found[0]!.message).toContain('"Input"');
  });

  it("is silent when values differ, the table is short, or a cell is empty; the label column is ignored", () => {
    expect(issues(TABLE(["| A | text | $1 |", "| B | text, image | $2 |", "| C | text | $3 |"]))).toEqual([]);
    expect(issues(TABLE(["| A | text | $1 |", "| B | text | $2 |"]))).toEqual([]);
    expect(issues(TABLE(["| A | text | $1 |", "| B | | $2 |", "| C | text | $3 |"]))).toEqual([]);
    expect(issues(TABLE(["| Same | x | $1 |", "| Same | y | $2 |", "| Same | z | $3 |"]))).toEqual([]);
  });
});
