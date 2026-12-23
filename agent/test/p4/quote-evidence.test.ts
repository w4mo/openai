/**
 * 4.T1 area 3 (writer output): the deterministic quotation / evidence check
 * (pipeline/quote-check.ts) probed at its edges. 562eafb made "reformatted" evidence (every
 * figure on the page, at least 80% of the words) a warning instead of an error; these tests
 * probe that threshold from both sides and look for wrong evidence that slips through as a
 * mere warning.
 *
 * Expected failures (`it.fails`) are product defects with ids P4-20..P4-25; they flip loudly
 * when fixed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkQuotes, evidenceOnPage } from "../../src/pipeline/quote-check.js";
import { parseWriterReport, type WriterReport } from "../../src/pipeline/writer-report.js";
import { setup, type PubHarness } from "../publish-harness.js";
import { enqueue, fetchStep, harness, out, post, POST, POST_TR, remoteFile, report, SOURCE, write } from "./f2-kit.js";

const W = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango", "uniform", "victor", "whiskey"];
const ABSENT = ["xenon", "yonder", "zephyr", "quartz", "vortex", "nimbus"];
/** A page with every word of W, and an evidence snippet of `present` page words plus `absent` words not on it. */
function probe(present: number, absent: number) {
  const page = `Intro. ${W.join(" ")} and $2.00 per million tokens. End.`;
  // Absent words first so the snippet is never a verbatim substring of the page.
  const evidence = [...ABSENT.slice(0, absent), ...W.slice(0, present)].join(" ");
  return evidenceOnPage(evidence, [page]);
}

const rep = (claims: Array<{ sourceUrl?: string; evidence: string; files?: string[] }>): WriterReport =>
  parseWriterReport(report({ claims: claims.map((c) => ({ claim: "c", files: c.files ?? [POST], sourceUrl: c.sourceUrl ?? SOURCE, evidence: c.evidence })) }))!;
const errors = (issues: ReturnType<typeof checkQuotes>) => issues.filter((i) => i.severity === "error");

describe("reformatted evidence: the 80%-of-words threshold from both sides", () => {
  it.each([
    // [words present, words absent, expected]
    [4, 1, "reformatted"], // 4/5 = 80% present: exactly at the threshold, passes (warning)
    [3, 1, "error"], // 3/4 = 75%
    [16, 4, "reformatted"], // 16/20 = 80%
    [15, 4, "error"], // 15/19 = 78.9%
    [17, 4, "reformatted"], // 17/21 = 81.0%
    [20, 0, "verbatim-or-reformatted"],
  ] as const)("%i words on the page, %i not: %s", (present, absent, want) => {
    const r = probe(present, absent);
    if (want === "error") expect(r).toMatchObject({ missing: expect.arrayContaining([`"${ABSENT[0]}"`]) });
    else if (want === "reformatted") expect(r).toBe("reformatted");
    else expect(["verbatim", "reformatted"]).toContain(r);
  });

  it("correct words around a wrong figure: an error even when every word is on the page", () => {
    const page = "GPT-9 input price is $2.00 per million tokens; output price is $10.00 per million tokens.";
    expect(evidenceOnPage("GPT-9 input price is $2.50 per million tokens", [page])).toEqual({ missing: ["$2.50"] });
    // Same words, figure from another product on a different page: still checked against the claim's own URL only.
    expect(checkQuotes([], rep([{ evidence: "GPT-9 input price is $2.50 per million tokens" }]), [{ url: SOURCE, text: page }, { url: "https://openai.com/other", text: "$2.50" }]).map((i) => i.ruleId)).toEqual(["quotes/evidence-not-on-page"]);
  });

  it("each fragment (split at ellipses, ' / ' and line breaks) is judged on its own", () => {
    const page = "GPT-9 input price is $2.00 per million tokens. Output price is $10.00 per million tokens.";
    // The first fragment is verbatim, the second has a figure that is not on the page.
    expect(evidenceOnPage("GPT-9 input price is $2.00 ... output price is $12.00 per million", [page])).toEqual({ missing: ["$12.00"] });
    expect(evidenceOnPage("GPT-9 input price is $2.00 / output price is $10.00", [page])).toBe("verbatim");
  });
});

describe("figure formats (current behaviour; the page's own format is copied in practice)", () => {
  const page = "Input costs $2.00 per million tokens. Batch is 50% off. Context: 1,050,000 tokens.";
  it.each([
    ["$2 for $2.00", "Input costs $2 per million tokens", "reformatted"],
    ["2 USD for $2.00", "input costs 2 USD per million tokens", "reformatted"],
    ["1050000 for 1,050,000", "Context 1050000 tokens", "reformatted"],
    ["50 percent for 50%", "Batch is 50 percent off", "error"], // "percent" is not a page word (1 of 4 absent)
    ["1.05M for 1,050,000", "Context: 1.05M tokens", "error"], // a different spelling of the number is a missing figure (strict)
  ] as const)("%s -> %s", (_n, evidence, want) => {
    const r = evidenceOnPage(evidence, [page]);
    if (want === "error") expect(r).toMatchObject({ missing: expect.any(Array) });
    else expect(r).toBe(want);
  });

  it("a Turkish-format page (decimal comma, thousands dot) does not match an English-format figure: error (false positive, strict side)", () => {
    // NOTE: vendor pages are English in practice; recorded as current behaviour, not a defect.
    expect(evidenceOnPage("Girdi: $2.50 milyon token", ["Girdi: 2,50 $ / milyon token"])).toMatchObject({ missing: ["$2.50"] });
    expect(evidenceOnPage("toplam 1,000 token", ["toplam 1.000 token sayıldı"])).toMatchObject({ missing: ["1,000"] });
  });
});

describe("wrong evidence that passes as 'reformatted' (warning only)", () => {
  const page = "GPT-9: input $2.00, output $10.00 per 1M tokens.";

  it("P4-20: swapped input and output prices pass as reformatted (figures are checked as a page-wide set, not in place)", () => {
    // Input: evidence "GPT-9: input $10.00, output $2.00 per 1M tokens." against the page above.
    // Wrong outcome: "reformatted" (a warning); the evidence states the opposite of the page.
    expect(evidenceOnPage("GPT-9: input $10.00, output $2.00 per 1M tokens.", [page])).toMatchObject({ missing: expect.any(Array) });
  });

  it("P4-21: a price matches any equal number elsewhere on the page, even a date part ($12 vs 2026-12-01)", () => {
    // figureKey strips "$" and "%", so "$12" matches the "12" of the date; the page never states $12.
    const p = "GPT-9: input $1.00 per 1M tokens (updated 2026-12-01).";
    expect(evidenceOnPage("GPT-9: input $12 per 1M tokens", [p])).toMatchObject({ missing: ["$12"] });
  });

  it("P4-21: a Turkish decimal comma loses its meaning: '$250' matches a page that says '2,50 $'", () => {
    expect(evidenceOnPage("Girdi: $250 milyon token", ["Girdi: 2,50 $ / milyon token"])).toMatchObject({ missing: ["$250"] });
  });

  it("P4-22: a quotation that changes the page's meaning passes when the writer records the same altered text as evidence (warning only)", () => {
    // Page: "GPT-9 is not yet available in the EU." The writer drops "not yet" in both the post's
    // quotation and its evidence. Every evidence word is on the page, so the evidence is
    // "reformatted" (warning) and the quotation is "verbatim" in that evidence: no error.
    const pageText = "Rollout notes. GPT-9 is not yet available in the EU. More regions soon.";
    const after = post('OpenAI says "GPT-9 is available in the EU" as of today.\n');
    const issues = checkQuotes([{ path: POST, before: null, after }], rep([{ evidence: "GPT-9 is available in the EU." }]), [{ url: SOURCE, text: pageText }]);
    expect(errors(issues)).not.toEqual([]);
  });

  it("the same altered quotation WITHOUT matching evidence is an error (the part that works)", () => {
    const after = post('OpenAI says "GPT-9 is available in the EU" as of today.\n');
    const issues = checkQuotes([{ path: POST, before: null, after }], rep([{ evidence: "GPT-9 is not yet available in the EU." }]), []);
    expect(errors(issues).map((i) => i.ruleId)).toEqual(["quotes/not-in-evidence"]);
  });
});

describe("which evidence is checked at all", () => {
  it("evidence citing a page the run never fetched is left to the verifier (documented design: no issue)", () => {
    expect(checkQuotes([], rep([{ evidence: "GPT-9 costs $99 per token, guaranteed" }]), [{ url: "https://openai.com/index/other", text: "unrelated" }])).toEqual([]);
  });

  it("scheme, www, trailing slash and fragment variants of a fetched URL are still checked", () => {
    const fetched = [{ url: SOURCE, text: "GPT-9: input $2.00 per 1M tokens." }];
    for (const u of [SOURCE.replace("https:", "http:"), `${SOURCE}/`, `${SOURCE}#gpt-9`, SOURCE.replace("developers.", "www.developers.")]) {
      expect(errors(checkQuotes([], rep([{ sourceUrl: u, evidence: "GPT-9: input $7.00 per 1M tokens." }]), fetched)).map((i) => i.ruleId), u).toEqual(["quotes/evidence-not-on-page"]);
    }
  });

  it("P4-25: a tracking/query parameter on the evidence URL skips the evidence check for a page the run did fetch", () => {
    // The run fetched SOURCE; the writer records fabricated evidence for SOURCE + "?utm_source=x".
    // normUrl keeps the query, so no fetched text matches and the snippet is never compared.
    const fetched = [{ url: SOURCE, text: "GPT-9: input $2.00 per 1M tokens." }];
    const issues = checkQuotes([], rep([{ sourceUrl: `${SOURCE}?utm_source=x`, evidence: "GPT-9: input $7.00 per 1M tokens." }]), fetched);
    expect(errors(issues).map((i) => i.ruleId)).toEqual(["quotes/evidence-not-on-page"]);
  });

  it("quotation marks the check recognises: straight, curly and „low-9“; guillemets and single quotes are not checked (by design, see the module doc)", () => {
    const body = (q: string) => post(`Sayfa ${q} diyor.\n`);
    const r = rep([{ evidence: "unrelated" }]);
    for (const q of ['"GPT-9 tüm bölgelerde hemen kullanılabilir"', "“GPT-9 tüm bölgelerde hemen kullanılabilir”", "„GPT-9 tüm bölgelerde hemen kullanılabilir“"]) {
      expect(errors(checkQuotes([{ path: POST_TR, before: null, after: body(q) }], r, [])), q).toHaveLength(1);
    }
    for (const q of ["«GPT-9 tüm bölgelerde hemen kullanılabilir»", "‘GPT-9 tüm bölgelerde hemen kullanılabilir’"]) {
      expect(errors(checkQuotes([{ path: POST_TR, before: null, after: body(q) }], r, [])), q).toHaveLength(0);
    }
  });
});

describe("through the pipeline", () => {
  let h: PubHarness;
  beforeEach(() => {
    h = setup();
  });
  afterEach(() => h.cleanup());

  it("P4-22 (end to end): a meaning-changing quotation backed by equally altered evidence is verified and published with a warning only", async () => {
    await enqueue(h);
    const quoted = post('OpenAI says "GPT-9 is available in the EU" from today.\n');
    const p = harness(h, {
      writer: [() => [fetchStep(SOURCE, "Rollout notes. GPT-9 is not yet available in the EU."), write(POST, quoted), write(POST_TR, post("OpenAI'a göre GPT-9 AB'de kullanılabilir.\n")), out(report({ claims: [{ claim: "EU", files: [POST], sourceUrl: SOURCE, evidence: "GPT-9 is available in the EU." }] }))]],
    });
    const res = await p.pipeline.run();
    // Wrong outcome today: status "published" (repaired: false) with remoteFile containing the misquote.
    expect(res.status).not.toBe("published");
    expect(remoteFile(h, POST)).toBeNull();
  });

  it("evidence whose figure is not on the fetched page gets the repair round; repeated, the topic is abandoned and nothing is published", async () => {
    const t = await enqueue(h);
    const w = () => [fetchStep(SOURCE, "GPT-9: input $2.00, output $10.00 per 1M tokens."), write(POST, post()), write(POST_TR, post("GPT-9 2 $ / 10 $.\n")), out(report({ claims: [{ claim: "price", files: [POST], sourceUrl: SOURCE, evidence: "GPT-9: input $2.40, output $10.00 per 1M tokens." }] }))];
    const p = harness(h, { writer: [w, w] });
    const res = await p.pipeline.run();
    expect(res).toMatchObject({ status: "abandoned", repaired: true });
    expect(p.verifiers()).toHaveLength(0);
    expect(remoteFile(h, POST)).toBeNull();
    expect((await h.store.getTopic(t.id))!.status).toBe("discarded");
  });

  it("evidence fetched in round 1 still counts in the repair round (fetched text accumulates across writer rounds)", async () => {
    await enqueue(h);
    const p = harness(h, {
      writer: [
        () => [fetchStep(SOURCE, "GPT-9: input $2.00, output $10.00 per 1M tokens."), write(POST, post()), write(POST_TR, post("GPT-9 2 $ / 10 $.\n")), out(report({ claims: [{ claim: "price", files: [POST], sourceUrl: SOURCE, evidence: "input $2.40" }] }))],
        // The repair does not fetch again; its corrected evidence is checked against round 1's page.
        () => [out(report({ claims: [{ claim: "price", files: [POST], sourceUrl: SOURCE, evidence: "GPT-9: input $2.00, output $10.00 per 1M tokens." }] }))],
      ],
    });
    expect(await p.pipeline.run()).toMatchObject({ status: "published", repaired: true });
  });
});

describe("4.R1: evidence figures in place, negations, verbatim quotations (near misses must still pass)", () => {
  const pricing = [
    "| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (short context) | $40.00 | $200.00 | $2.00 | $50.00 | $100.00 |",
    "| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (long context) | $80.00 | $300.00 | $4.00 | $100.00 | $200.00 |",
  ].join("\n");

  it("live run B's table rows (pipes, ' / ' joins) still pass as reformatted", () => {
    expect(evidenceOnPage("gpt-6.2-cyber | short context | $40.00 | $200.00 | $2.00 | $50.00 | $100.00 / gpt-6.2-cyber | long context | $80.00 | $300.00 | $4.00 | $100.00 | $200.00", [pricing])).toBe("reformatted");
  });

  it("a row's figures swapped between columns, or a row given another row's figures, is an error", () => {
    expect(evidenceOnPage("gpt-6.2-cyber | short context | $200.00 | $40.00", [pricing])).toMatchObject({ missing: expect.any(Array) });
    expect(evidenceOnPage("gpt-6.2-cyber | short context | $80.00 | $300.00", [pricing])).toMatchObject({ missing: expect.arrayContaining(["$80.00"]) });
  });

  it("same amount in the page's own convention passes; a different unit does not", () => {
    const page = "GPT-9: input $2.00, output $10.00 per 1M tokens. Batch is 50% off.";
    expect(evidenceOnPage("GPT-9 input $2 per 1M tokens", [page])).toBe("reformatted");
    expect(evidenceOnPage("GPT-9 input 2% per 1M tokens", [page])).toMatchObject({ missing: ["2%"] });
    expect(evidenceOnPage("GPT-9 input 2 per 1M tokens", [page])).toMatchObject({ missing: ["2"] });
  });

  it("a negation added to the page's sentence is an error; a negation kept (in another spelling) is fine", () => {
    const page = "Rollout notes. GPT-9 is available in the EU from today. More regions soon.";
    expect(evidenceOnPage("GPT-9 is not available in the EU", [page])).toMatchObject({ missing: expect.arrayContaining([expect.stringContaining("negation")]) });
    const neg = "Rollout notes. GPT-9 isn't available in the EU yet. More regions soon.";
    expect(evidenceOnPage("GPT-9 is not available in the EU yet", [neg])).toBe("reformatted");
  });

  it("a quotation verbatim on the fetched page passes even without matching evidence; typography is ignored", () => {
    const after = post("OpenAI says “GPT-9 is not yet available in the EU” today.\n");
    const page = 'Rollout notes. "GPT-9 is not yet available in the EU." More regions soon.';
    const issues = checkQuotes([{ path: POST, before: null, after }], rep([{ evidence: "GPT-9 is not yet available in the EU." }]), [{ url: SOURCE, text: page }]);
    expect(errors(issues)).toEqual([]);
  });

  it("a quotation that is in the evidence but not on the fetched page is an error (quotes/not-on-page)", () => {
    const after = post('OpenAI says "GPT-9 is available across the EU" today.\n');
    const issues = checkQuotes([{ path: POST, before: null, after }], rep([{ evidence: "GPT-9 is available across the EU" }]), [{ url: SOURCE, text: "GPT-9 is not yet available in the EU." }]);
    expect(errors(issues).map((i) => i.ruleId)).toContain("quotes/not-on-page");
  });

  it("a query string on the fetched URL (not on the evidence URL) does not hide the page either", () => {
    const fetched = [{ url: `${SOURCE}?ref=nav`, text: "GPT-9: input $2.00 per 1M tokens." }];
    expect(errors(checkQuotes([], rep([{ evidence: "GPT-9: input $7.00 per 1M tokens." }]), fetched)).map((i) => i.ruleId)).toEqual(["quotes/evidence-not-on-page"]);
  });
});

describe("evidence label scope (live run 2026-12-22)", () => {
  const page = 'The Sep 10 GPT-Live entry under **"September, 2026"**.\n- "Voice sessions cost $0.05 per minute, billed per second; backend model and tool usage is charged separately."';
  it("a figure's label is taken from its own sentence, not from the sentence before it", () => {
    expect(evidenceOnPage("Voice sessions cost $0.05 per minute, billed per second; backend model and tool usage is charged separately. (under September, 2026, Sep 10)", [page])).toBe("reformatted");
  });
  it("a figure that is not on the page is still missing", () => {
    expect(evidenceOnPage("Voice sessions cost $0.05 per minute, billed per second; backend model and tool usage is charged separately. (under September, 2025, Sep 10)", [page])).toEqual({ missing: ["2025"] });
    expect(evidenceOnPage("Voice sessions cost $0.07 per minute, billed per second.", [page])).toMatchObject({ missing: expect.arrayContaining(["$0.07"]) });
  });
});
