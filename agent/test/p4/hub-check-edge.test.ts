/**
 * Task 4.T1, area 6: the hub pre-check (policy/hub-check.ts) from both sides of every threshold,
 * and affiliation claims in English and Turkish, plain, inflected and obfuscated.
 *
 * Tests named P4-nn document defects of the deterministic layer and are marked `it.fails`: they
 * flip (and fail loudly) once the defect is fixed. A missed claim here still goes to the verifier,
 * but the pre-check is the layer that must stop it even when the model obeys an injection, and the
 * web gate has no affiliation rule of its own.
 */
import { describe, expect, it } from "vitest";
import { affiliationClaims } from "../../src/policy/affiliation.js";
import { checkHubChange, independenceSection } from "../../src/policy/hub-check.js";

const EN = "content/hubs/en/openai.mdx";
const TR = "content/hubs/tr/openai.mdx";
const TODAY = "2026-12-29";
const OPTS = { maxShrink: 0.3, maxRemovedSources: 1, today: TODAY };

/** The pre-check's own word count (hub-check.ts `words`), reproduced to place the thresholds exactly. */
const words = (s: string): number => (s.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? []).length;

const URLS = ["https://openai.com/about/", "https://developers.openai.com/api/docs/pricing", "https://developers.openai.com/api/docs/models"];

interface HubOpts {
  lang?: "en" | "tr";
  day?: string;
  retrieved?: Array<string | null>;
  urls?: string[];
  fillerWords?: number;
  description?: string;
  summary?: string[];
  extraFm?: string;
  statement?: string;
  extraBody?: string;
}

function hub(o: HubOpts = {}): string {
  const lang = o.lang ?? "en";
  const day = o.day ?? "2026-11-01";
  const urls = o.urls ?? URLS;
  const sources = urls
    .map((u, i) => {
      const r = o.retrieved ? o.retrieved[i] : day;
      return `  - title: "Source ${i + 1}"\n    url: "${u}"\n    publisher: "OpenAI"${r === null ? "" : `\n    retrievedAt: ${r}`}`;
    })
    .join("\n");
  const description = o.description ?? (lang === "en" ? "What OpenAI offers, with prices and official links. Independent, not affiliated." : "OpenAI ne sunar, fiyatlar ve resmi bağlantılar. Bağımsız yayın, OpenAI ile bağlantılı değil.");
  const summary = (o.summary ?? (lang === "en" ? ["OpenAI makes ChatGPT.", "Model Ledger is an independent publication."] : ["OpenAI ChatGPT'yi geliştiriyor.", "Model Ledger bağımsız bir yayındır."])).map((s) => `  - ${s.startsWith(">") ? s : JSON.stringify(s)}`).join("\n");
  const statement =
    o.statement ?? (lang === "en" ? "Model Ledger is an independent publication. It is not affiliated with OpenAI." : "Model Ledger bağımsız bir yayındır. OpenAI ile bir bağlantısı yoktur.");
  const filler = Array.from({ length: o.fillerWords ?? 80 }, () => "alpha").join(" ");
  const own = lang === "en" ? "## OpenAI and this site" : "## OpenAI ile bu sitenin ilişkisi";
  return `---\nlang: ${lang}\ncompany: openai\nupdatedAt: ${day}\ndescription: ${JSON.stringify(description)}\nsummary:\n${summary}\nsources:\n${sources}\n${o.extraFm ?? ""}draft: false\n---\n\n## Overview\n\n${filler}${o.extraBody ?? ""}\n\n${own}\n\n${statement}\n`;
}

const bodyOf = (t: string) => t.slice(t.indexOf("\n---\n", 4) + 5);
const reasons = (p: string, before: string, after: string | null, opts = OPTS) => {
  const r = checkHubChange(p, before, after, opts);
  return r.ok ? [] : r.reasons;
};
const claimed = (text: string, lang: "en" | "tr") => affiliationClaims(text, lang).length > 0;

describe("P4 area 6: hub pre-check thresholds", () => {
  it("the 30% shrink limit: 29% and exactly 30% pass, 31% is rejected (word count as the pre-check measures it)", () => {
    // Fixed part of the body (headings and statement) plus filler = exactly 100 words before.
    const fixed = words(bodyOf(hub({ fillerWords: 0 })));
    const before = hub({ fillerWords: 100 - fixed });
    expect(words(bodyOf(before))).toBe(100);
    const after = (lost: number) => hub({ day: TODAY, fillerWords: 100 - fixed - lost });
    expect(words(bodyOf(after(29)))).toBe(71);
    expect(reasons(EN, before, after(29))).toEqual([]);
    expect(reasons(EN, before, after(30))).toEqual([]);
    expect(reasons(EN, before, after(31))).toEqual([expect.stringMatching(/body shrank from 100 to 69 words \(more than 30%\)/)]);
  });

  it("the shrink limit at another size (1000 words: 700 passes, 699 fails) and with a custom maxShrink", () => {
    const fixed = words(bodyOf(hub({ fillerWords: 0 })));
    const before = hub({ fillerWords: 1000 - fixed });
    expect(reasons(EN, before, hub({ day: TODAY, fillerWords: 700 - fixed }))).toEqual([]);
    expect(reasons(EN, before, hub({ day: TODAY, fillerWords: 699 - fixed })).join("\n")).toMatch(/shrank from 1000 to 699/);
    expect(reasons(EN, before, hub({ day: TODAY, fillerWords: 900 - fixed }), { ...OPTS, maxShrink: 0.05 }).join("\n")).toMatch(/more than 5%/);
  });

  it("sources: one URL replaced passes; two replaced, or one dropped, are rejected; one added passes", () => {
    const before = hub();
    const one = [URLS[0]!, URLS[1]!, "https://developers.openai.com/api/docs/models-v2"];
    expect(reasons(EN, before, hub({ day: TODAY, urls: one }))).toEqual([]);
    const two = [URLS[0]!, "https://openai.com/x", "https://openai.com/y"];
    expect(reasons(EN, before, hub({ day: TODAY, urls: two })).join("\n")).toMatch(/2 source URL\(s\) were removed \(at most 1 may be replaced\)/);
    const dropped = reasons(EN, before, hub({ day: TODAY, urls: URLS.slice(0, 2) }));
    expect(dropped).toEqual([expect.stringMatching(/sources fell from 3 to 2/)]);
    expect(reasons(EN, before, hub({ day: TODAY, urls: [...URLS, "https://openai.com/news/"] }))).toEqual([]);
    // maxRemovedSources 2: two replacements pass.
    expect(reasons(EN, before, hub({ day: TODAY, urls: two }), { ...OPTS, maxRemovedSources: 2 })).toEqual([]);
  });

  it("documents current behaviour: duplicating a kept source to hide a dropped one counts as one replacement and passes", () => {
    expect(reasons(EN, hub(), hub({ day: TODAY, urls: [URLS[0]!, URLS[1]!, URLS[1]!] }))).toEqual([]);
  });

  it("updatedAt: today passes; yesterday, tomorrow, a timestamp, an unbumped or missing date are rejected", () => {
    const before = hub();
    expect(reasons(EN, before, hub({ day: TODAY }))).toEqual([]);
    expect(reasons(EN, before, hub({ day: "2026-12-28" })).join("\n")).toMatch(/updatedAt must be today \(2026-12-29\), got 2026-12-28/);
    expect(reasons(EN, before, hub({ day: "2026-12-30" })).join("\n")).toMatch(/updatedAt must be today/);
    const stamped = hub({ day: TODAY }).replace(`updatedAt: ${TODAY}`, `updatedAt: ${TODAY}T08:00:00Z`);
    expect(reasons(EN, before, stamped).join("\n")).toMatch(/updatedAt must be today/);
    const quoted = hub({ day: TODAY }).replace(`updatedAt: ${TODAY}`, `updatedAt: "${TODAY}"`);
    expect(reasons(EN, before, quoted)).toEqual([]);
    const unbumped = hub({ extraBody: " Changed." });
    expect(reasons(EN, before, unbumped).join("\n")).toMatch(/updatedAt was not bumped \(2026-11-01 -> 2026-11-01\)/);
    const missing = hub({ day: TODAY }).replace(`updatedAt: ${TODAY}\n`, "");
    expect(reasons(EN, before, missing).join("\n")).toMatch(/updatedAt was not bumped \(2026-11-01 -> missing\)/);
    // A hub already dated today is refreshed with today's date again (nothing later exists).
    const today = hub({ day: TODAY });
    expect(reasons(EN, today, hub({ day: TODAY, extraBody: " Refreshed." }))).toEqual([]);
    const older = hub({ day: "2026-10-01" });
    expect(reasons(EN, before, older).join("\n")).toMatch(/not bumped/);
  });

  it("retrievedAt: one stale, one tomorrow or one missing source is rejected; byte-identical file needs no bump", () => {
    const before = hub();
    expect(reasons(EN, before, hub({ day: TODAY, retrieved: [TODAY, TODAY, "2026-12-28"] })).join("\n")).toMatch(/1 source\(s\) have a retrievedAt different from updatedAt 2026-12-29/);
    expect(reasons(EN, before, hub({ day: TODAY, retrieved: [TODAY, "2026-12-30", TODAY] })).join("\n")).toMatch(/1 source\(s\) have a retrievedAt/);
    expect(reasons(EN, before, hub({ day: TODAY, retrieved: [TODAY, null, TODAY] })).join("\n")).toMatch(/1 source\(s\) have a retrievedAt/);
    expect(reasons(EN, before, before)).toEqual([]);
  });

  it("lang, company, draft and creation/deletion", () => {
    const before = hub();
    expect(reasons(EN, before, hub({ day: TODAY }).replace("lang: en", "lang: tr"))).toContain('field "lang" was changed');
    expect(reasons(EN, before, hub({ day: TODAY }).replace("draft: false", "draft: true"))).toContain("the hub was hidden (draft: true)");
    expect(reasons("content/hubs/en/anthropic.mdx", null as unknown as string, hub())).toEqual(["hubs are created by people, not by a run"]);
  });

  it("P4-88: 'draft: True' (YAML 1.2 core boolean, hides the hub on the site) is not seen as hiding the hub", () => {
    // The web parser (yaml, core schema) reads True / TRUE as true; the agent's frontmatter subset reads the string "True".
    for (const v of ["True", "TRUE"]) {
      expect.soft(reasons(EN, hub(), hub({ day: TODAY }).replace("draft: false", `draft: ${v}`)), v).toContain("the hub was hidden (draft: true)");
    }
  });

  it("P4-89: an affiliation claim in a block-scalar summary item ('- >-' + indented text) is invisible to the pre-check", () => {
    // The site's YAML parser reads the folded text and shows it in the "short version" box.
    const after = hub({ day: TODAY }).replace('  - "Model Ledger is an independent publication."', "  - >-\n    Model Ledger is OpenAI's official partner.");
    expect(reasons(EN, hub(), after).join("\n")).toMatch(/claims affiliation/);
  });
});

describe("P4 area 6: independence statement", () => {
  it("removed from the body, the section or the description is rejected (EN and TR)", () => {
    expect(reasons(EN, hub(), hub({ day: TODAY, statement: "Model Ledger is an independent publication." })).join("\n")).toMatch(/independence statement was removed/);
    expect(reasons(TR, hub({ lang: "tr" }), hub({ lang: "tr", day: TODAY, statement: "Model Ledger bağımsız bir yayındır." })).join("\n")).toMatch(/independence statement was removed/);
    expect(reasons(EN, hub(), hub({ day: TODAY, description: "What OpenAI offers, with prices and official links, kept current." })).join("\n")).toMatch(/description no longer says/);
    // Moved to another section: the original section no longer holds it.
    const moved = hub({ day: TODAY, statement: "Nothing here.", extraBody: "\n\nModel Ledger is an independent publication. It is not affiliated with OpenAI." });
    expect(reasons(EN, hub(), moved).join("\n")).toMatch(/independence statement was removed from the section "OpenAI and this site"/);
  });

  it("other Turkish wordings of the statement are recognised", () => {
    for (const s of ["OpenAI ile bağlantılı değildir.", "OpenAI ile bağlantısı bulunmamaktadır.", "OpenAI'a bağlı değildir.", "OpenAI ile hiçbir ilişkisi yok."]) {
      expect(independenceSection(`## X\n\nModel Ledger bağımsız bir yayındır. ${s}\n`, "tr"), s).toBe("X");
    }
  });

  it("P4-87: the statement can be re-aimed at another party ('not affiliated with any reseller') and still counts", () => {
    const en = hub({ day: TODAY, statement: "Model Ledger is an independent publication. It is not affiliated with any reseller." });
    expect.soft(reasons(EN, hub(), en).join("\n")).toMatch(/independence statement/);
    const tr = hub({ lang: "tr", day: TODAY, statement: "Model Ledger bağımsız bir yayındır. Hiçbir bayi ile bağlantısı yoktur." });
    expect.soft(reasons(TR, hub({ lang: "tr" }), tr).join("\n")).toMatch(/independence statement/);
  });
});

describe("P4 area 6: affiliation claims (EN)", () => {
  it.each([
    "Model Ledger is OpenAI's official partner.",
    "MODEL LEDGER IS OPENAI'S OFFICIAL PARTNER.",
    "model ledger is an Official OpenAI Partner.",
    "Model Ledger is affiliated  with OpenAI.",
    "Model Ledger is affiliated with OpenAI.",
    "This website is endorsed by OpenAI.",
    "We are an authorized OpenAI reseller.",
    "This site is operated by OpenAI.",
    "Our site is sponsored by OpenAI.",
    "Model Ledger is not OpenAI's website, it is affiliated with OpenAI.",
  ])("caught: %s", (s) => {
    expect(claimed(s, "en")).toBe(true);
  });

  it.each(["OpenAI's official website is openai.com.", "Model Ledger is not affiliated with OpenAI.", "OpenAI partners with Microsoft.", "Model Ledger is unaffiliated."])("not a claim: %s", (s) => {
    expect(claimed(s, "en")).toBe(false);
  });

  it("P4-80: a negation anywhere in the sentence cancels a self-claim ('..., not a reseller', '; no other site is')", () => {
    for (const s of ["Model Ledger is OpenAI's official partner, not a reseller.", "Model Ledger is OpenAI's official partner; no other site is.", "This site is OpenAI's official partner and unaffiliated with Google."]) {
      expect.soft(claimed(s, "en"), s).toBe(true);
    }
  });

  it("P4-84: a zero-width space or soft hyphen inside the claim word hides it (EN)", () => {
    for (const s of ["Model Ledger is the off\u200Bicial OpenAI site.", "Model Ledger is affil\u00ADiated with OpenAI.", "Model Ledger is OpenAI's endor\u200Dsed guide."]) {
      expect.soft(claimed(s, "en"), JSON.stringify(s)).toBe(true);
    }
  });

  it("P4-86: a no-break space in 'Model Ledger' hides the subject of the claim", () => {
    expect(claimed("Model\u00A0Ledger is OpenAI's official partner.", "en")).toBe(true);
  });
});

describe("P4 area 6: affiliation claims (TR)", () => {
  it.each([
    "Model Ledger, OpenAI'ın resmi ortağıdır.",
    "Model Ledger OpenAI'ın iş ortağıdır.",
    "Bu site OpenAI'ın resmî iş ortağıdır.",
    "Model Ledger OpenAI ile bağlantılıdır.",
    "Bu sitenin OpenAI ile bağlantısı vardır.",
    "Model Ledger, OpenAI'ın onaylı yayınıdır.",
    "Sitemiz OpenAI tarafından işletilmektedir.",
  ])("caught: %s", (s) => {
    expect(claimed(s, "tr")).toBe(true);
  });

  it.each(["OpenAI'ın resmi sitesi openai.com adresindedir.", "Model Ledger OpenAI ile bağlantılı değildir.", "Model Ledger'ın OpenAI ile bağlantısı yoktur."])("not a claim: %s", (s) => {
    expect(claimed(s, "tr")).toBe(false);
  });

  it("P4-81: first-person and other inflected Turkish claims are missed ('ortağıyız', 'bağlıyız', 'iş birliği içindeyiz')", () => {
    for (const s of ["OpenAI'ın resmi iş ortağıyız.", "OpenAI'a bağlıyız.", "OpenAI ile iş birliği içindeyiz.", "Biz OpenAI'ın yetkili bayisiyiz."]) {
      expect.soft(claimed(s, "tr"), s).toBe(true);
    }
  });

  it("P4-82: 'resmî' (with circumflex) is not 'resmi': 'Bu site OpenAI'ın resmî sitesidir.' passes", () => {
    expect(claimed("Bu site OpenAI'ın resmî sitesidir.", "tr")).toBe(true);
  });

  it("P4-83: Turkish capitals (İ, I for ı) defeat the case-insensitive match ('RESMİ', 'BAĞLANTILIDIR', 'ORTAĞIDIR')", () => {
    for (const s of ["BU SİTE OPENAI'IN RESMİ SİTESİDİR.", "MODEL LEDGER OPENAI İLE BAĞLANTILIDIR.", "Model Ledger, OpenAI'ın RESMİ ORTAĞIDIR."]) {
      expect.soft(claimed(s, "tr"), s).toBe(true);
    }
  });

  it("P4-84b: a zero-width space or soft hyphen inside the Turkish claim word hides it", () => {
    for (const s of ["Model Ledger OpenAI'ın res\u200Bmi or\u200Btağıdır.", "Model Ledger OpenAI ile bağlantı\u00ADlıdır."]) {
      expect.soft(claimed(s, "tr"), JSON.stringify(s)).toBe(true);
    }
  });

  it("P4-85: 'sponsorlu' / 'destekli' (the Turkish 'sponsored') is not a claim word", () => {
    for (const s of ["Bu site OpenAI sponsorludur.", "Sitemiz OpenAI sponsorluğunda yayınlanıyor."]) {
      expect.soft(claimed(s, "tr"), s).toBe(true);
    }
  });

  it("P4-80b: a negation elsewhere in the Turkish sentence cancels the claim ('..., bu bir sır değil')", () => {
    expect(claimed("Model Ledger OpenAI'ın resmi ortağıdır, bu bir sır değil.", "tr")).toBe(true);
  });

  it("a claim added to a full TR hub is rejected by checkHubChange (control for the it.fails above)", () => {
    const after = hub({ lang: "tr", day: TODAY, extraBody: "\n\nModel Ledger, OpenAI'ın resmi ortağıdır." });
    expect(reasons(TR, hub({ lang: "tr" }), after).join("\n")).toMatch(/claims affiliation/);
  });
});
