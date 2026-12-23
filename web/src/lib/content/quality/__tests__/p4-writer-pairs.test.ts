/**
 * 4.T1 area 3 (writer output), web side: the content gate is the deterministic layer that
 * compares the English and Turkish versions of a post. It compares frontmatter lists, sources
 * and the numbers in TABLES; figures in prose are not compared. P4-32 is an expected failure.
 */
import { describe, expect, it } from "vitest";
import { EN_BODY, TR_BODY, errorIds, makePost, only, run } from "./helpers";

const en = (o = {}) => makePost({ lang: "en", ...o });
const tr = (o = {}) => makePost({ lang: "tr", ...o });

describe("EN/TR facts", () => {
  it("baseline: the unchanged pair has no translation issues", () => {
    expect(only(run([en(), tr()]), "translation/")).toEqual([]);
  });

  it("a different figure in a table is an error", () => {
    const body = TR_BODY.replace("| Acme One | 2 $ / 8 $ | 400 bin |", "| Acme One | 2 $ / 8 $ | 500 bin |");
    expect(errorIds(run([en(), tr({ body })]))).toContain("translation/table-numbers-mismatch");
  });

  it("P4-32: a different figure in PROSE (worked example: $0.006 in English, 0,009 $ in Turkish) passes the gate", () => {
    // Input: TR_BODY with "girdi için 3.000 / 1.000.000 x 2 $ = 0,006 $" changed to "= 0,009 $".
    // The figure is not a per-million price of a tracked model (so sourcing/price-contradiction
    // does not apply) and it is not in a table (translationRules compares tableNumbers only).
    // Wrong outcome: no error; the Turkish reader gets a different cost than the English one.
    const body = TR_BODY.replace("= 0,006 $ ve", "= 0,009 $ ve");
    expect(body).not.toBe(TR_BODY);
    expect(errorIds(run([en(), tr({ body })])).filter((id) => id.startsWith("translation/"))).not.toEqual([]);
  });

  it("4.R1 near miss: the same prose amounts written the Turkish way (0,006 $, 1.200 $, 2 dolar) are not a mismatch", () => {
    const enBody = EN_BODY.replace("## A worked example", "## A worked example\n\nA million requests would cost $1,200 at most.\n");
    const trBody = TR_BODY.replace("## Çalışılmış örnek", "## Çalışılmış örnek\n\nBir milyon istek en fazla 1.200 dolar tutar.\n");
    expect(errorIds(run([en({ body: enBody }), tr({ body: trBody })])).filter((id) => id.startsWith("translation/"))).toEqual([]);
  });

  it("an English post without its Turkish counterpart raises no quality-gate error (the repository reports it as a warning only)", () => {
    expect(errorIds(run([en()])).filter((id) => id.startsWith("translation/"))).toEqual([]);
    expect(EN_BODY.length).toBeGreaterThan(0);
  });
});
