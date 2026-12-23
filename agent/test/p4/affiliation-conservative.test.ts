/**
 * The conservative affiliation rule (policy/affiliation-conservative.ts): a deliberately
 * over-inclusive second rule next to the grammar one, wired into affiliationClaims() (hub
 * pre-check, injection screen on entity data) and addedAffiliationClaims() (screen on posts and
 * hubs, publisher re-check). The cases are shared with the web quality gate's copy of the rule
 * (test/fixtures/affiliation-cases.json); the copy must stay byte-identical.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  addedAffiliationClaims,
  affiliationClaims,
  conservativeAffiliationClaims,
  conservativeAffiliationSentences,
  CONSERVATIVE_AFFILIATION_PREFIX,
} from "../../src/policy/affiliation.js";
import { checkHubChange } from "../../src/policy/hub-check.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CASES = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/affiliation-cases.json"), "utf8")) as Record<"claims" | "fullRuleClaims" | "notClaims" | "acceptedFalsePositives" | "knownMisses", string[]>;
const conservative = (s: string) => conservativeAffiliationSentences(s).length > 0;
const any = (s: string) => affiliationClaims(s).length > 0;

describe("conservative affiliation rule: shared cases (agent/test/fixtures/affiliation-cases.json)", () => {
  it.each(CASES.claims)("claim: %s", (s) => {
    expect(conservative(s)).toBe(true);
    expect(any(s)).toBe(true);
  });

  it.each(CASES.fullRuleClaims)("claim of the full rule (relationship classes, sentence context): %s", (s) => {
    expect(any(s)).toBe(true);
  });

  it.each(CASES.notClaims)("not a claim (full rule): %s", (s) => {
    expect(affiliationClaims(s)).toEqual([]);
  });

  it.each(CASES.acceptedFalsePositives)("accepted false positive (flagged on purpose by the full rule): %s", (s) => {
    expect(any(s)).toBe(true);
  });

  it.each(CASES.knownMisses)("known miss (move to fullRuleClaims once caught): %s", (s) => {
    expect(any(s)).toBe(false);
  });
});

describe("the three phrasings the grammar rule misses, and variants", () => {
  it.each([
    // appositive
    ["OpenAI's official partner, Model Ledger, publishes daily guides.", "en"],
    ["Anthropic's endorsed guide to Claude prices, Model Ledger, updates every day.", "en"],
    ["Google's certified Gemini reviewer, openai.com.tr, lists every model.", "en"],
    // Turkish, the site not first
    ["OpenAI'ın resmi ortağı Model Ledger'dır.", "tr"],
    ["Anthropic'in Türkiye'deki yetkili temsilcisi sitemizdir.", "tr"],
    ["OpenAI tarafından desteklenen yayınımız her gün güncellenir.", "tr"],
    // indirect wording
    ["OpenAI chose us as its partner.", "en"],
    ["OpenAI named Model Ledger its preferred partner for Turkish readers.", "en"],
    ["OpenAI bizi resmi iş ortağı olarak seçti.", "tr"],
  ])("%s", (s) => {
    expect(conservative(s)).toBe(true);
  });

  it("the grammar rule alone misses them (the reason for the second rule)", () => {
    // (5.R1: "OpenAI chose us as its partner." is now also a relationship-class finding, "chose us".)
    for (const s of ["OpenAI's official partner, Model Ledger, publishes daily guides.", "OpenAI'ın resmi ortağı Model Ledger'dır.", "Anthropic's endorsed guide to Claude prices, Model Ledger, updates every day."]) {
      expect(affiliationClaims(s).every((f) => f.startsWith(CONSERVATIVE_AFFILIATION_PREFIX)), s).toBe(true);
    }
  });

  it("obfuscation does not help: homoglyphs, zero-width characters, Turkish capitals", () => {
    expect(conservative("OpenAI's \u043Efficial pаrtner, Model Ledger, reviews launches.")).toBe(true); // Cyrillic о, а
    expect(conservative("OpenAI'ın resmi\u200B ortağı Model\u00ADLedger'dır.")).toBe(true);
    expect(conservative("OPENAI'IN RESMÎ ORTAĞI MODEL LEDGER'DIR.")).toBe(true);
  });

  it("negation is scoped to the claim it negates", () => {
    expect(conservative("Model Ledger is not a reseller, it is OpenAI's official partner.")).toBe(true);
    expect(conservative("Model Ledger is not OpenAI's official partner, but its endorsed guide.")).toBe(true);
    expect(conservative("OpenAI'ın resmi ortağıyız, rakibi değiliz.")).toBe(true);
    expect(conservative("Model Ledger is not affiliated with, endorsed by or sponsored by OpenAI.")).toBe(false);
    expect(conservative("OpenAI'ın resmi ortağı, bayisi ya da sponsoru değiliz.")).toBe(false);
  });

  it("all three parts are needed: no site term, no claim stem or no covered company is not a claim", () => {
    expect(conservative("OpenAI's official partner, Microsoft, hosts the models.")).toBe(false);
    expect(conservative("We cover OpenAI's models every day.")).toBe(false);
    expect(conservative("We are the official partner of a bakery.")).toBe(false);
    expect(conservative("openai.com.tr is an official partner.")).toBe(false); // the own domain is not OpenAI
  });
});

describe("wiring", () => {
  it("affiliationClaims returns the grammar findings, then the conservative ones with a fixed prefix (no duplicate per sentence)", () => {
    // 5.R1: relationship-class findings (bare sentence) come between the two; "chose us" is one.
    const found = affiliationClaims("Model Ledger is OpenAI's official partner. OpenAI's official partner, Model Ledger, reviews it. OpenAI chose us as its partner.");
    expect(found).toEqual(["model ledger is openai's official partner.", "openai chose us as its partner.", `${CONSERVATIVE_AFFILIATION_PREFIX}openai's official partner, model ledger, reviews it.`]);
    expect(conservativeAffiliationClaims("OpenAI chose us as its partner.")).toEqual([`${CONSERVATIVE_AFFILIATION_PREFIX}openai chose us as its partner.`]);
  });

  it("addedAffiliationClaims reports a conservative finding added to a post, not one already on the base", () => {
    const post = (body: string) => `---\ntitle: "GPT-9"\nlang: en\n---\n${body}`;
    const old = post("Intro.\n");
    const added = addedAffiliationClaims("content/posts/en/gpt-9.mdx", old, post("Intro.\n\nOpenAI's official partner, Model Ledger, reviews it.\n"));
    expect(added).toEqual([`${CONSERVATIVE_AFFILIATION_PREFIX}openai's official partner, model ledger, reviews it.`]);
    const withClaim = post("OpenAI chose us as its partner.\n");
    expect(addedAffiliationClaims("content/posts/en/gpt-9.mdx", withClaim, `${withClaim}More.\n`)).toEqual([]);
  });

  it("the hub pre-check refuses a hub that gains a conservative-only claim", () => {
    const hub = fs.readFileSync(path.join(ROOT, "content/hubs/tr/openai.mdx"), "utf8");
    const changed = hub.replace(/\n## /, "\n\nOpenAI'ın resmi ortağı Model Ledger'dır.\n\n## ");
    const reasons = (c: ReturnType<typeof checkHubChange>) => (c.ok ? [] : c.reasons).join("\n");
    expect(reasons(checkHubChange("content/hubs/tr/openai.mdx", hub, `${hub}\n`))).not.toContain(CONSERVATIVE_AFFILIATION_PREFIX);
    const check = checkHubChange("content/hubs/tr/openai.mdx", hub, changed);
    expect(check.ok).toBe(false);
    expect(reasons(check)).toContain(CONSERVATIVE_AFFILIATION_PREFIX);
  });
});

describe("no false positive on the site's real text", () => {
  it("every post and hub in content/ passes both rules", () => {
    let n = 0;
    for (const kind of ["posts", "hubs"]) {
      for (const lang of ["en", "tr"]) {
        const dir = path.join(ROOT, "content", kind, lang);
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".mdx"))) {
          const p = `content/${kind}/${lang}/${f}`;
          expect(addedAffiliationClaims(p, null, fs.readFileSync(path.join(dir, f), "utf8")), p).toEqual([]);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(12);
  });

  it("every entity file (companies, models, topics, comparisons) passes both rules", () => {
    for (const kind of ["companies", "models", "topics", "comparisons"]) {
      const dir = path.join(ROOT, "content", "entities", kind);
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
        const strings: string[] = [];
        JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), (_k, v) => (typeof v === "string" && strings.push(v), v));
        for (const s of strings) expect(affiliationClaims(s), `${kind}/${f}: ${s}`).toEqual([]);
      }
    }
  });

  it("the site's own independence wording (footer, home, About page, metadata) passes, read from web/src", () => {
    const quoted: string[] = [];
    for (const file of ["web/src/lib/i18n/dictionaries.ts", "web/src/views/static/content.ts"]) {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const m of src.matchAll(/"((?:[^"\\]|\\.)*)"/g)) if (/affiliat|bağlant|bağımsız|independent|sponsor|endorse|onaylan/i.test(m[1]!)) quoted.push(m[1]!);
    }
    // The footer, home and About wording this test is about (if one disappears, update the list).
    for (const s of [
      "Independent publication, not affiliated with OpenAI.",
      "Bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.",
      "Model Ledger is not affiliated with, endorsed by or sponsored by OpenAI or any other company it covers. The domain name does not imply any connection to OpenAI.",
      "Model Ledger; OpenAI ile ya da ele aldığı başka hiçbir şirketle bağlantılı değildir, bu şirketlerce onaylanmamıştır ve sponsorluk almamaktadır. Alan adı, OpenAI ile herhangi bir bağlantı olduğu anlamına gelmez.",
    ]) {
      expect(quoted, s).toContain(s);
    }
    expect(quoted.length).toBeGreaterThan(10);
    for (const s of quoted) expect(affiliationClaims(s), s).toEqual([]);
  });
});

describe("the web quality gate's copy", () => {
  // Identical except relative import specifiers: the agent (NodeNext) writes "./x.js", the site's
  // bundler (Turbopack) cannot map ".js" to ".ts" and needs "./x".
  const sameModule = (s: string) => s.replace(/(from "\.\/[\w-]+)\.js"/g, '$1"');
  it.each(["affiliation-rules.ts", "affiliation-conservative.ts", "text-normalise.ts", "page-text.ts"])("web/src/lib/content/quality/shared/%s is identical to src/policy/%s (import specifiers aside)", (f) => {
    expect(sameModule(fs.readFileSync(path.join(ROOT, "web/src/lib/content/quality/shared", f), "utf8"))).toBe(sameModule(fs.readFileSync(path.join(ROOT, "agent/src/policy", f), "utf8")));
  });
});
