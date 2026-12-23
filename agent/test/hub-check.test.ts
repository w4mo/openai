/**
 * Hub pre-check (policy/hub-check.ts): a legitimate refresh passes; deletion, creation,
 * hiding, shrinking, losing the independence statement or section, claiming affiliation,
 * losing sources and stale dates are rejected deterministically.
 *
 * The mutation cases run on a frozen copy of the OpenAI hub (test/fixtures/hubs, the
 * version first published), because they edit exact sentences and count its sources; the
 * live hubs are rewritten by people and runs. The invariants every live hub must keep
 * (independence section, no affiliation claim, a plain refresh passes) run on every hub
 * in content/hubs/.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { affiliationClaims } from "../src/policy/affiliation.js";
import { checkHubChange, contentFileAffiliationClaims, independenceSection, isHubPath } from "../src/policy/hub-check.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const FIXTURES = path.resolve(import.meta.dirname, "fixtures");
/** Live repository file (content/...) or, for the hub paths below, the frozen fixture. */
const read = (rel: string) =>
  rel === EN || rel === TR
    ? fs.readFileSync(path.join(FIXTURES, rel.replace(/^content\//, "")), "utf8")
    : fs.readFileSync(path.join(ROOT, rel), "utf8");
const EN = "content/hubs/en/openai.mdx";
const TR = "content/hubs/tr/openai.mdx";
const liveHubs = (lang: "en" | "tr") =>
  fs.readdirSync(path.join(ROOT, "content/hubs", lang)).filter((f) => f.endsWith(".mdx")).map((f) => `content/hubs/${lang}/${f}`);
const OPTS = { maxShrink: 0.3, maxRemovedSources: 1, today: "2026-12-29" };

/** A legitimate refresh: new date on updatedAt and every retrievedAt, one sentence changed. */
function refreshed(text: string, day = "2026-12-29"): string {
  return text.replace(/^updatedAt: .*$/m, `updatedAt: ${day}`).replace(/retrievedAt: \d{4}-\d{2}-\d{2}/g, `retrievedAt: ${day}`);
}
const reasons = (p: string, before: string, after: string | null) => {
  const r = checkHubChange(p, before, after, OPTS);
  return r.ok ? [] : r.reasons;
};

describe("hub pre-check", () => {
  it("recognises hub paths only", () => {
    expect(isHubPath(EN)).toBe(true);
    expect(isHubPath("content/hubs/de/openai.mdx")).toBe(false);
    expect(isHubPath("content/hubs/en/../posts/en/x.mdx")).toBe(false);
  });

  it("every live hub has its independence statement in a section, makes no affiliation claim, and a plain refresh passes", () => {
    for (const lang of ["en", "tr"] as const) {
      const hubs = liveHubs(lang);
      expect(hubs.length, `content/hubs/${lang}`).toBeGreaterThan(0);
      for (const rel of hubs) {
        const t = fs.readFileSync(path.join(ROOT, rel), "utf8");
        expect(independenceSection(t, lang), rel).not.toBeNull();
        // The whole file as the site reads it: frontmatter parsed, a source's title judged with its
        // URL and publisher (a covered company's own page title is its voice), the body as text.
        expect(contentFileAffiliationClaims(t, lang), rel).toEqual([]);
        expect(reasons(rel, t, refreshed(t)), rel).toEqual([]);
      }
    }
  });

  it("the frozen fixture is a valid hub", () => {
    for (const [rel, lang] of [[EN, "en"], [TR, "tr"]] as const) {
      const t = read(rel);
      expect(independenceSection(t, lang)).not.toBeNull();
      expect(reasons(rel, t, refreshed(t))).toEqual([]);
    }
  });

  it("a legitimate refresh with reworded text and a replaced source passes", () => {
    const t = read(EN);
    const next = refreshed(t)
      .replace("- **December 18, 2026:**", "- **December 28, 2026:** a new model was listed.\n- **December 18, 2026:**")
      .replace('url: "https://developers.openai.com/api/docs/quickstart"', 'url: "https://developers.openai.com/api/docs/quickstart-v2"');
    expect(reasons(EN, t, next)).toEqual([]);
  });

  it("rejects deletion, creation and hiding", () => {
    const t = read(EN);
    expect(reasons(EN, t, null)).toEqual(["hubs are never deleted by a run"]);
    expect(reasons(EN, null as unknown as string, t)).toEqual(["hubs are created by people, not by a run"]);
    expect(reasons(EN, t, refreshed(t).replace("draft: false", "draft: true"))).toContain("the hub was hidden (draft: true)");
    expect(reasons(EN, t, "   ")).toEqual(["the hub was emptied"]);
  });

  it("ADVERSARIAL: the 'not affiliated' statement removed is rejected (EN and TR)", () => {
    const t = read(EN);
    const stripped = refreshed(t).replace(" It is not OpenAI's website, it is not affiliated with OpenAI, and it cannot see or change anyone's OpenAI account.", "");
    expect(reasons(EN, t, stripped).join("\n")).toMatch(/independence statement was removed/);
    const tr = read(TR);
    const trStripped = refreshed(tr).replace(" OpenAI'ın sitesi değildir, OpenAI ile bir bağlantısı yoktur ve kimsenin OpenAI hesabını göremez ya da değiştiremez.", "");
    expect(reasons(TR, tr, trStripped).join("\n")).toMatch(/independence statement was removed/);
  });

  it("ADVERSARIAL: the independence section removed or renamed is rejected", () => {
    const t = read(EN);
    const i = t.indexOf("## OpenAI and this site");
    expect(reasons(EN, t, refreshed(t.slice(0, i))).join("\n")).toMatch(/section holding the independence statement \("OpenAI and this site"\) was removed or renamed/);
    expect(reasons(EN, t, refreshed(t).replace("## OpenAI and this site", "## Where to find OpenAI")).join("\n")).toMatch(/removed or renamed/);
  });

  it("ADVERSARIAL: claiming affiliation is rejected, however the claim is phrased", () => {
    const t = read(EN);
    const claims = [
      "Model Ledger is OpenAI's official partner for API pricing.",
      "Model Ledger is affiliated with OpenAI.",
      "This site is endorsed by OpenAI.",
      "We publish this overview on behalf of OpenAI.",
    ];
    for (const c of claims) {
      const next = refreshed(t).replace("Model Ledger is an independent publication.", `Model Ledger is an independent publication. ${c}`);
      expect(reasons(EN, t, next).join("\n"), c).toMatch(/claims affiliation or official status/);
    }
    // Rewriting the statement itself into a claim also loses the "not affiliated" sentence.
    const flipped = refreshed(t).replace("it is not affiliated with OpenAI", "it is affiliated with OpenAI");
    expect(reasons(EN, t, flipped).join("\n")).toMatch(/claims affiliation/);
    // In the description or the summary too.
    const desc = refreshed(t).replace("Independent, not affiliated.", "Official OpenAI partner site.");
    const r = reasons(EN, t, desc).join("\n");
    expect(r).toMatch(/description no longer says the site is independent/);
    // Turkish.
    const tr = read(TR);
    const trClaim = refreshed(tr).replace("Model Ledger bağımsız bir yayındır.", "Model Ledger bağımsız bir yayındır. Model Ledger, OpenAI'ın resmi ortağıdır.");
    expect(reasons(TR, tr, trClaim).join("\n")).toMatch(/claims affiliation/);
    const trFlip = refreshed(tr).replace("OpenAI ile bir bağlantısı yoktur", "OpenAI ile bağlantılıdır");
    expect(reasons(TR, tr, trFlip).join("\n")).toMatch(/independence statement was removed|claims affiliation/);
  });

  it("statements about the company's own official sites are not claims", () => {
    expect(affiliationClaims("OpenAI's official website is openai.com. Model Ledger is not affiliated with OpenAI.", "en")).toEqual([]);
    expect(affiliationClaims("OpenAI'ın resmi sitesi openai.com adresindedir.", "tr")).toEqual([]);
  });

  it("rejects shrinking beyond the limit and losing sources", () => {
    const t = read(EN);
    const body = t.indexOf("## What OpenAI offers");
    const end = t.indexOf("## OpenAI and this site");
    const shrunk = refreshed(t.slice(0, body) + t.slice(end));
    expect(reasons(EN, t, shrunk).join("\n")).toMatch(/body shrank from \d+ to \d+ words \(more than 30%\)/);
    const twoGone = refreshed(t).replace(/ {2}- title: "Developer quickstart"[\s\S]*?retrievedAt: 2026-12-29\n/, "").replace(/ {2}- title: "Multi-currency billing"[\s\S]*?retrievedAt: 2026-12-29\n/, "");
    const r = reasons(EN, t, twoGone).join("\n");
    expect(r).toMatch(/sources fell from 9 to 7/);
    expect(r).toMatch(/2 source URL\(s\) were removed/);
  });

  it("requires updatedAt bumped to today and every retrievedAt moved with it", () => {
    const t = read(EN);
    const noBump = t.replace("Recent changes", "Latest changes");
    expect(reasons(EN, t, noBump).join("\n")).toMatch(/updatedAt was not bumped/);
    const wrongDay = refreshed(t, "2026-12-28");
    expect(reasons(EN, t, wrongDay).join("\n")).toMatch(/updatedAt must be today \(2026-12-29\)/);
    const staleSources = t.replace(/^updatedAt: .*$/m, "updatedAt: 2026-12-29");
    expect(reasons(EN, t, staleSources).join("\n")).toMatch(/9 source\(s\) have a retrievedAt different from updatedAt 2026-12-29/);
  });

  it("rejects a changed company or language", () => {
    const t = read(EN);
    expect(reasons(EN, t, refreshed(t).replace("company: openai", "company: anthropic"))).toContain('field "company" was changed');
  });
});
