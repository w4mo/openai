/**
 * The deterministic quotation check, on run A's real draft (2026-12-22): the verifier
 * rejected one non-verbatim "quote" of the changelog; this check catches it before the
 * verifier is asked, and accepts the genuine quotes in the same post.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkQuotes, evidenceOnPage, norm, quotationsIn } from "../src/pipeline/quote-check.js";
import { parseWriterReport } from "../src/pipeline/writer-report.js";

const FIX = path.join(import.meta.dirname, "fixtures/run-a");
const POST = fs.readFileSync(path.join(FIX, "post-en.mdx"), "utf8");
const REPORT = parseWriterReport(JSON.parse(fs.readFileSync(path.join(FIX, "writer-report.json"), "utf8")))!;
const P = "content/posts/en/openai-gpt-live-1-2-live-video-turkish-voices.mdx";

describe("quotation check (run A)", () => {
  it("flags exactly the changelog 'quote' the verifier rejected, and nothing else", () => {
    const issues = checkQuotes([{ path: P, before: null, after: POST }], REPORT, []);
    const notInEvidence = issues.filter((i) => i.ruleId === "quotes/not-in-evidence");
    expect(notInEvidence).toHaveLength(1);
    expect(notInEvidence[0]!.message).toContain("at startup to give callers more time to finish");
    expect(notInEvidence[0]!.severity).toBe("error");
  });

  it("the genuine guide quote in the same post passes (code spans and end punctuation ignored)", () => {
    expect(quotationsIn(POST).some((q) => q.includes("control how readily GPT-Live starts a reply"))).toBe(true);
    const fixed = POST.replace(/The changelog frames the setting the same way: "[^"]+"/, "The changelog describes the same startup setting");
    expect(checkQuotes([{ path: P, before: null, after: fixed }], REPORT, [])).toEqual([]);
  });

  it("only quotations the run added are checked (an update does not fail on old text)", () => {
    expect(checkQuotes([{ path: P, before: POST, after: `${POST}\nOne new plain line.\n` }], REPORT, [])).toEqual([]);
  });

  it("a quote must be backed by evidence for a source the file cites", () => {
    const report = { ...REPORT, claims: REPORT.claims.map((c) => ({ ...c, sourceUrl: "https://example.com/not-cited" })) };
    const issues = checkQuotes([{ path: P, before: null, after: POST }], report, []);
    expect(issues.filter((i) => i.ruleId === "quotes/not-in-evidence").length).toBeGreaterThan(1);
  });

  it("recorded evidence must be on the page as fetched, when the runtime captured it", () => {
    const changelog = "https://developers.openai.com/api/docs/changelog";
    const snippets = REPORT.claims.filter((c) => c.sourceUrl === changelog).map((c) => c.evidence);
    expect(snippets.length).toBeGreaterThan(0);
    // Captured page text that contains the snippets (as Markdown, in another order): fine.
    const page = `Intro.\n\n${snippets.map((e) => e.split(/\s*\.\.\.\s*/).join("\n\nOther text.\n\n")).reverse().join("\n\n")}\n\nMore.`;
    const ok = checkQuotes([], REPORT, [{ url: `${changelog}#2026-12-18`, text: page }]);
    expect(ok.filter((i) => i.ruleId === "quotes/evidence-not-on-page" && i.message.includes(changelog))).toEqual([]);
    // Captured text without it: the snippet was not copied from the page.
    const bad = checkQuotes([], REPORT, [{ url: changelog, text: "December 18, 2026 · GPT-Live-1.2 now accepts live video input." }]);
    expect(bad.some((i) => i.ruleId === "quotes/evidence-not-on-page" && i.message.includes(changelog))).toBe(true);
    // A URL that was not fetched (or not captured) is left to the verifier.
    expect(checkQuotes([], REPORT, []).filter((i) => i.ruleId === "quotes/evidence-not-on-page")).toEqual([]);
  });

  it("integration run (2026-12-22): correct but reformatted table evidence is a warning, a figure not on the page an error", () => {
    // WebFetch's rendering of the live pricing and model pages (re-fetched the same day).
    const pricing = [
      "| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (short context) | $40.00 | $200.00 | $2.00 | $50.00 | $100.00 |",
      "| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (long context) | $80.00 | $300.00 | $4.00 | $100.00 | $200.00 |",
    ].join("\n");
    const model = '**Context window** "1,050,000 context window"\n"Maximum input tokens: 922,000"\n"128,000 max output tokens"\n| Responses | `v1/responses` | Supported |\n- "structured_outputs"\n- "prompt_caching"';
    // The writer's evidence, as recorded in that run (rejected then as not verbatim).
    expect(evidenceOnPage("gpt-6.2-cyber | short context | $40.00 | $200.00 | $2.00 | $50.00 | $100.00 / gpt-6.2-cyber | long context | $80.00 | $300.00", [pricing])).toBe("reformatted");
    expect(evidenceOnPage("1,050,000 context window ... 128,000 max output tokens ... Maximum input tokens: 922,000", [model])).toBe("verbatim");
    expect(evidenceOnPage('Responses | `v1/responses` | "Supported"', [model])).not.toEqual(expect.objectContaining({ missing: expect.anything() }));
    // A price the page does not state, or words that are not there, are errors.
    expect(evidenceOnPage("gpt-6.2-cyber | short context | $45.00 | $200.00", [pricing])).toEqual({ missing: ["$45.00"] });
    expect(evidenceOnPage("Available to every API customer without approval", [model])).toMatchObject({ missing: expect.arrayContaining(['"available"']) });
    // Through checkQuotes: the reformatted evidence is a warning only.
    const report = { ...REPORT, claims: [{ claim: "price", files: [P], sourceUrl: "https://developers.openai.com/api/docs/pricing", evidence: "gpt-6.2-cyber | short context | $40.00 | $200.00" }] };
    const issues = checkQuotes([], report, [{ url: "https://developers.openai.com/api/docs/pricing", text: pricing }]);
    expect(issues.map((i) => [i.ruleId, i.severity])).toEqual([["quotes/evidence-reformatted", "warning"]]);
  });

  it("typography does not count as a difference; words do", () => {
    expect(norm("“Set `x` at startup” — it’s **bold**")).toBe(norm('"Set x at startup" - it\'s bold'));
    const after = '---\nsources:\n  - url: "https://a.example/p"\n---\nThe page says “Prices are listed per million tokens for every model.”\n';
    const report = { ...REPORT, claims: [{ claim: "x", files: [], sourceUrl: "https://a.example/p", evidence: "Prices are listed per million tokens for every model in the API." }] };
    expect(checkQuotes([{ path: "content/posts/en/x.mdx", before: null, after }], report, [])).toEqual([]);
    const changed = after.replace("for every model", "for all models");
    expect(checkQuotes([{ path: "content/posts/en/x.mdx", before: null, after: changed }], report, [])).toHaveLength(1);
  });

  it("short quoted terms and Turkish typographic quotes", () => {
    expect(quotationsIn('the "Long" rates and "Flagship models"')).toEqual([]);
    expect(quotationsIn("Sayfa „bu model en yeni sürüm olarak listeleniyor“ diyor.")).toEqual(["bu model en yeni sürüm olarak listeleniyor"]);
  });
  it("the Turkish rendering of a quotation is the site's own text, not a second quotation (task 4.R3)", () => {
    const en = "Backend model and tool usage is billed separately.";
    // Gloss without quotation marks: only the original is a quote.
    expect(quotationsIn(`Sayfa şunu ekliyor: "${en}" (site çevirisi: arka uç modeli ve araç kullanımı ayrıca faturalandırılır).`)).toEqual([en]);
    // Gloss put in quotation marks too, after a bracket or a dash and a short lead-in.
    expect(quotationsIn(`Sayfa şunu ekliyor: "${en}" (site çevirisi: "arka uç modeli ve araç kullanımı ayrıca faturalandırılır").`)).toEqual([en]);
    expect(quotationsIn(`Sayfa şunu ekliyor: "${en}" — "arka uç modeli ve araç kullanımı ayrıca faturalandırılır"`)).toEqual([en]);
    expect(quotationsIn(`Sayfa şunu ekliyor: \u201c${en}\u201d [Türkçesi: \u201carka uç modeli ve araç kullanımı ayrıca faturalandırılır\u201d]`)).toEqual([en]);
    // Two English quotations next to each other are both checked, and so is an English one in brackets.
    expect(quotationsIn(`"${en}" - "Pricing is listed per million tokens."`)).toEqual([en, "Pricing is listed per million tokens."]);
    expect(quotationsIn(`"${en}" ("Pricing is listed per million tokens.")`)).toEqual([en, "Pricing is listed per million tokens."]);
    // A Turkish sentence after a plain full stop is not a gloss lead-in.
    expect(quotationsIn(`"${en}" Sonra şunu yazıyor: "arka uç modeli ve araç kullanımı ayrıca faturalandırılır"`)).toEqual([en, "arka uç modeli ve araç kullanımı ayrıca faturalandırılır"]);
  });
});

describe("evidence figures with a scale word (an investment is not a per-token price)", () => {
  const page = "Microsoft has invested $13 billion in OpenAI.\nGPT-6 costs $13 per million output tokens.";
  it("reads $13 billion, $13B and $13bn as the same figure, and none of them as $13", () => {
    expect(evidenceOnPage("Microsoft invested $13 billion", [page])).toBe("reformatted");
    expect(evidenceOnPage("Microsoft has invested $13B in OpenAI", ["Microsoft has invested $13bn in OpenAI."])).toBe("reformatted");
    expect(evidenceOnPage("GPT-6 costs $13 billion per million output tokens", [page])).toEqual(expect.objectContaining({ missing: expect.arrayContaining(["$13 billion"]) }));
    expect(evidenceOnPage("Microsoft has invested $13 in OpenAI", [page])).toEqual(expect.objectContaining({ missing: expect.arrayContaining(["$13"]) }));
  });
});
