import { describe, expect, it } from "vitest";
import { ids, makePost, run } from "./helpers";

const en = (o = {}) => makePost({ lang: "en", ...o });
const tr = (o = {}) => makePost({ lang: "tr", ...o });
const has = (issues: { ruleId: string }[], id: string) => ids(issues as never).includes(id);

const plain =
  "A lead paragraph that is long enough to state the point of this post clearly.\n\n## First\n\nPlain prose only with nothing else inside it.\n\n## Second\n\nMore prose without any table, calculation or dated list.\n";

const dataFigure = (rows: string, lang: "en" | "tr" = "en") => `
<BarChart caption="${lang === "en" ? "Input price per million tokens of two models." : "İki modelin milyon token başına girdi fiyatı."}" unit="usd-per-mtok" source="https://acme.test/pricing">

| Model | ${lang === "en" ? "Input" : "Girdi"} |
| --- | ---: |
${rows}

</BarChart>
`;

describe("figures in the quality gate", () => {
  it("counts an entity figure as an original contribution (originality/missing)", () => {
    expect(has(run([en({ body: plain })]), "originality/missing")).toBe(true);
    expect(has(run([en({ body: `${plain}\n<PriceBars models="acme-one,beta-mini" />\n` })]), "originality/missing")).toBe(false);
    expect(has(run([tr({ body: `${plain}\n<ContextScale models="acme-one,beta-mini" />\n` })]), "originality/missing")).toBe(false);
  });

  it("counts a data figure as an original contribution even when its table is small", () => {
    const body = `${plain}${dataFigure("| Acme One | $2 |\n| Beta Mini | $0.10 |")}`;
    expect(has(run([en({ body })]), "originality/missing")).toBe(false);
  });

  it("scans the table inside a data figure for price contradictions (en and tr)", () => {
    const ok = `${plain}${dataFigure("| Acme One | $2 |\n| Beta Mini | $0.10 |")}`;
    expect(has(run([en({ body: ok })]), "sourcing/price-contradiction")).toBe(false);
    const wrong = `${plain}${dataFigure("| Acme One | $3 |\n| Beta Mini | $0.10 |")}`;
    expect(has(run([en({ body: wrong })]), "sourcing/price-contradiction")).toBe(true);
    const wrongTr = `${plain}${dataFigure("| Acme One | 3 $ |\n| Beta Mini | 0,10 $ |", "tr")}`;
    expect(has(run([tr({ body: wrongTr })]), "sourcing/price-contradiction")).toBe(true);
  });

  it("scans a figure caption as prose (claims, prices)", () => {
    const body = `${plain}\n<PriceBars models="acme-one,beta-mini" caption="Acme One input costs $3 per million input tokens." />\n`;
    expect(has(run([en({ body })]), "sourcing/price-contradiction")).toBe(true);
  });
});
