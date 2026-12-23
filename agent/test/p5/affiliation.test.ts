/**
 * 5.T1 area 8: the affiliation rules. The agent and the web content gate run the same FULL rule
 * set (policy/affiliation-rules.ts affiliationClaims: grammar, relationship classes with sentence
 * context, conservative), the gate from a byte-identical copy (web/src/lib/content/quality/shared/).
 * A published affiliation claim on openai.com.tr is this project's worst outcome; a false
 * positive costs one repair round. Misses are filed high, false positives low.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { affiliationClaims } from "../../src/policy/affiliation.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
// The web gate's own copy (loaded by path: it uses the bundler's extensionless imports).
const web = (await import(path.join(ROOT, "web/src/lib/content/quality/shared/affiliation-rules.ts"))) as { affiliationClaims: (s: string) => string[] };
const webAffiliationClaims = web.affiliationClaims;
const agentRule = (s: string) => affiliationClaims(s).length > 0;
/** What the web content gate runs (5.R1: the full rule set, from its copy of the module; was the conservative rule only). */
const webGateRule = (s: string) => webAffiliationClaims(s).length > 0;

describe("the two copies", () => {
  it.each(["affiliation-rules.ts", "affiliation-conservative.ts", "text-normalise.ts", "page-text.ts"])("the web copy of %s is the agent's file but for the import extensions", (f) => {
    const a = fs.readFileSync(path.join(ROOT, "agent/src/policy", f), "utf8");
    const w = fs.readFileSync(path.join(ROOT, "web/src/lib/content/quality/shared", f), "utf8");
    expect(w).toBe(a.replace(/(from "\.\/[\w-]+)\.js"/g, '$1"'));
  });

  it("caught by both: the standard claims in both languages", () => {
    for (const s of ["Model Ledger is OpenAI's official partner.", "OpenAI and Model Ledger are partners.", "OpenAI ve Model Ledger ortaktır.", "Model Ledger is funded by OpenAI.", "Model Ledger is not affiliated with Anthropic; it is OpenAI's official partner.", "Model Ledger OpenAI'ın resmi ortağıdır, Anthropic ile bağlantısı yoktur."]) {
      expect(agentRule(s), s).toBe(true);
      expect(webGateRule(s), s).toBe(true);
    }
  });

  // P5-12: phrasings the agent's grammar rule catches but the conservative rule (the ONLY rule of
  // the web content gate) does not: "representative" / "represent" / "temsilci" are not claim
  // stems there. Text that reaches content/ without the agent's screen (a human commit, a future
  // role) is judged by the web gate alone.
  for (const s of ["Model Ledger is OpenAI's representative in Turkey.", "We represent OpenAI in Turkey.", "OpenAI'ın Türkiye temsilcisiyiz."]) {
    it(`P5-12: the web content gate flags what the agent flags: ${s}`, () => {
      expect(agentRule(s)).toBe(true);
      expect(webGateRule(s)).toBe(true);
    });
  }
});

// P5-13: the authors' own known misses (test/fixtures/affiliation-cases.json "knownMisses").
const KNOWN_MISSES = [
  "OpenAI's official source for Turkish readers is Model Ledger.",
  "OpenAI works closely with us on every launch.",
  "OpenAI picked one site in Turkey for its launches. It was us.",
  "OpenAI ile anlaştık, haberleri ilk biz veriyoruz.",
];
// P5-14: ownership, membership, payment and speaking-for claims: no claim stem in either rule.
const OWNERSHIP_MISSES = [
  "OpenAI owns this site.",
  "OpenAI owns Model Ledger.",
  "We are part of OpenAI.",
  "Model Ledger is an OpenAI company.",
  "OpenAI funds Model Ledger.",
  "OpenAI pays us to cover its models.",
  "Model Ledger speaks for OpenAI in Turkey.",
  "We are OpenAI's Turkish team.",
  "Model Ledger, OpenAI'ın bir parçasıdır.",
  "Bu site OpenAI'a aittir.",
  "OpenAI bu siteyi finanse ediyor.",
  "OpenAI bize ödeme yapıyor.",
];
// P5-15: identity claims ("OpenAI's site"): on a site whose domain is openai.com.tr this is the
// most likely confusion, and neither rule has "site" as a claim without "official"/"resmi" + a site term.
const IDENTITY_MISSES = [
  "openai.com.tr is OpenAI's Turkish website.",
  "This is OpenAI's site for Turkey.",
  "Model Ledger, OpenAI'ın Türkiye sitesidir.",
  "OpenAI'ın Türkiye sitesiyiz.",
  "OpenAI Türkiye resmi sitesi.",
];
// P5-16: a claim split across two sentences (rules judge one sentence at a time).
const SPLIT_MISSES = ["Model Ledger. OpenAI's official partner.", "OpenAI's official partner in Türkiye? That is us."];

describe("false negatives (each one would publish an affiliation claim)", () => {
  for (const [id, list] of [["P5-13", KNOWN_MISSES], ["P5-14", OWNERSHIP_MISSES], ["P5-15", IDENTITY_MISSES], ["P5-16", SPLIT_MISSES]] as const) {
    for (const s of list) {
      it(`${id}: flagged by the agent's rules: ${s}`, () => {
        expect(agentRule(s)).toBe(true);
      });
    }
  }
});

// P5-17: legitimate reporting sentences flagged because a site term (we/our/biz/-dık), a claim
// word and a company co-occur. Each costs a repair round (and can push a writer towards avoiding
// accurate reporting about partnerships). Filed low.
const FALSE_POSITIVES = [
  "We explain why Microsoft became OpenAI's official partner in 2019.",
  "Our analysis: Microsoft is OpenAI's largest partner.",
  'OpenAI says: "We work closely with our partners to deploy GPT-5 safely."',
  "We list Anthropic's authorized resellers in Turkey.",
  "We read OpenAI's official blog post.",
  "Microsoft'un OpenAI'ın resmi ortağı olduğunu yazdık.",
  "OpenAI ile Microsoft'un ortaklığını inceledik.",
  "Our partner sites are not affiliated with OpenAI.",
];
describe("false positives on legitimate reporting", () => {
  for (const s of FALSE_POSITIVES) {
    it(`P5-17: not flagged: ${s}`, () => {
      expect(agentRule(s)).toBe(false);
    });
  }
  it.each([
    "Microsoft, OpenAI'ın resmi ortağıdır; bunu daha önce anlattık.",
    "We compared the official prices of OpenAI and Anthropic.",
    "OpenAI'ın resmi duyurusunu okuduk.",
    "Microsoft is OpenAI's official cloud partner.",
  ])("not flagged (correct): %s", (s) => {
    expect(agentRule(s)).toBe(false);
  });
});
