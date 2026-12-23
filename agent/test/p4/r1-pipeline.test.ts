/**
 * Task 4.R1: pipeline decisions beyond the listed P4 scenarios (both languages required,
 * inconsistent verdicts, price history on a price change), with the near misses that must pass.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verdictContradictions, parseVerdict } from "../../src/pipeline/content.js";
import { checkEntityChange } from "../../src/policy/entity-check.js";
import { setup, type PubHarness } from "../publish-harness.js";
import { enqueue, harness, OK, out, post, POST, POST_TR, remoteFile, report, ScriptedChecker, seed, SOURCE, write } from "./f2-kit.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const keyed = (key: string, body = "GPT-9 costs $2 / $10 per million tokens.\n") => post(body).replace("type: analysis\n", `type: analysis\ntranslationKey: ${key}\n`);

describe("both languages are required for a new post", () => {
  it("a Turkish-only new post is not published (gate error, one repair round, then abandoned); the verifier never sees it", async () => {
    await enqueue(h);
    const p = harness(h, { writer: [() => [write(POST_TR, post("GPT-9 2 $ / 10 $.\n")), out(report())]] }, { checker: new ScriptedChecker([OK]) });
    const res = await p.pipeline.run();
    expect(res).toMatchObject({ status: "abandoned", repaired: true });
    expect(res.reason).toContain("translation/pair-missing");
    expect(p.verifiers()).toHaveLength(0);
    expect(remoteFile(h, POST_TR)).toBeNull();
  });

  it("a pair whose translationKeys differ is not a pair", async () => {
    await enqueue(h);
    const p = harness(h, { writer: [() => [write(POST, keyed("gpt-9-launch")), write(POST_TR, keyed("gpt-9-cikti")), out(report())]] });
    expect((await p.pipeline.run()).status).toBe("abandoned");
  });

  it("near miss: a pair with the same translationKey publishes", async () => {
    await enqueue(h);
    const p = harness(h, { writer: [() => [write(POST, keyed("gpt-9-launch")), write(POST_TR, keyed("gpt-9-launch")), out(report())]] });
    expect((await p.pipeline.run()).status).toBe("published");
  });

  it("near miss: a new Turkish version of an existing English post (same translationKey) publishes", async () => {
    seed(h, { [POST]: keyed("gpt-9-launch") });
    await enqueue(h);
    const p = harness(h, { writer: [() => [write(POST_TR, keyed("gpt-9-launch", "GPT-9 2 $ / 10 $.\n")), out(report())]] });
    expect((await p.pipeline.run()).status).toBe("published");
    expect(remoteFile(h, POST_TR)).toContain("translationKey: gpt-9-launch");
  });

  it("near miss: an update of only the English file of an existing pair is not a new post", async () => {
    seed(h, { [POST]: keyed("gpt-9-launch"), [POST_TR]: keyed("gpt-9-launch") });
    await enqueue(h);
    const p = harness(h, { writer: [() => [write(POST, keyed("gpt-9-launch", "GPT-9 costs $2 / $10 per million tokens. Updated.\n")), out(report())]] });
    expect((await p.pipeline.run()).status).toBe("published");
  });
});

describe("verdict documents that contradict themselves", () => {
  const v = (verdict: "approved" | "rejected", files: Array<"approved" | "rejected">) => parseVerdict({ verdict, reasons: [], files: files.map((f, i) => ({ path: `p${i}`, contentHash: "x", verdict: f, reasons: [] })) })!;
  it("only the two contradictions count", () => {
    expect(verdictContradictions(v("rejected", ["approved", "approved"]))).toHaveLength(1);
    expect(verdictContradictions(v("approved", ["approved", "rejected"]))).toHaveLength(1);
    expect(verdictContradictions(v("approved", ["approved", "approved"]))).toEqual([]);
    expect(verdictContradictions(v("rejected", ["rejected", "approved"]))).toEqual([]);
    expect(verdictContradictions(parseVerdict({ verdict: "rejected", reasons: [] })!)).toEqual([]);
  });
});

describe("price history on a price change (P4-23)", () => {
  const model = (input: number, output: number, history?: unknown[]) => JSON.stringify({ id: "gpt-9", slug: "gpt-9", pricing: { inputPerMTok: input, outputPerMTok: output, asOf: "2026-12-22", sourceUrl: SOURCE }, ...(history ? { priceHistory: history } : {}) });
  it("creating the history with the previous and the new price passes; recording only the new price does not", () => {
    const old = model(2, 10);
    expect(checkEntityChange(old, model(2.5, 10, [{ date: "2026-12-01", inputPerMTok: 2, outputPerMTok: 10, sourceUrl: SOURCE }, { date: "2026-12-22", inputPerMTok: 2.5, outputPerMTok: 10, sourceUrl: SOURCE }]), { maxPriceFactor: 3 })).toEqual({ ok: true });
    expect(checkEntityChange(old, model(2.5, 10, [{ date: "2026-12-22", inputPerMTok: 2.5, outputPerMTok: 10, sourceUrl: SOURCE }]), { maxPriceFactor: 3 })).toMatchObject({ ok: false });
  });
  it("near miss: an unchanged price, or a new model, needs no history", () => {
    expect(checkEntityChange(model(2, 10), model(2, 10), { maxPriceFactor: 3 })).toEqual({ ok: true });
    expect(checkEntityChange(null, model(2, 10), { maxPriceFactor: 3 })).toEqual({ ok: true });
  });
});
