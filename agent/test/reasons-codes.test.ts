/**
 * Reason codes (src/reasons/catalog.ts) and their Turkish text (src/reports/reasons.ts).
 * Fails when a code has no Turkish text, when a template does not round-trip, when source code
 * names a code that does not exist, or when a producer writes a reason that is not coded.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { verdictContradictions, verdictProblems, type Verdict } from "../src/pipeline/content.js";
import { checkEntityChange } from "../src/policy/entity-check.js";
import { checkHubChange } from "../src/policy/hub-check.js";
import { decode, placeholders, REASON_EN, say, type ReasonCode, type ReasonParams } from "../src/reasons/catalog.js";
import { codedReason, REASON_TR, reason } from "../src/reports/reasons.js";

const CODES = Object.keys(REASON_EN) as ReasonCode[];
const SAMPLE: Record<string, string | number> = { path: "content/posts/en/a.mdx", count: 3, id: 7, score: 41.5, min: 55, cap: 2, published: 2, key: "gpt-9", kind: "price_change", novelty: 0.2, field: "name", price: "pricing.inputPerMTok", factor: "12.50", limit: 10, input: "2", output: "8", before: 400, after: 120, percent: 40, section: "Independence", company: "OpenAI", claim: "Model Ledger is an official OpenAI partner", max: 1, urls: "https://a.example/x", updatedAt: "2026-12-01", today: "2026-12-22", got: "2026-12-20", other: "Turkish", role: "writer", period: "daily", followers: "verifier", needed: "$4.00", days: 21, contribution: "a worked cost table", got_: "x", want: "abc123", items: "the verifier gave no verdict for content/posts/en/a.mdx" };
const params = (code: ReasonCode): ReasonParams => Object.fromEntries(placeholders(code).map((n) => [n, SAMPLE[n] ?? "x"]));

describe("reason catalog", () => {
  it.each(CODES)("%s has Turkish text that renders without gaps", (code) => {
    expect(typeof REASON_TR[code], `no Turkish text for ${code}`).toBe("function");
    const en = say(code, params(code));
    const tr = codedReason(en);
    expect(tr).not.toBeNull();
    expect(tr).not.toMatch(/undefined|\{[a-z]+\}/);
    expect(tr).not.toBe(en);
  });

  it.each(CODES)("%s round-trips through its template", (code) => {
    const p = params(code);
    const d = decode(say(code, p));
    expect(d?.code === code || (d !== null && REASON_EN[d.code] === REASON_EN[code])).toBe(true);
    expect(d!.params).toEqual(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])));
  });

  it("the Turkish table has no entry for a code that does not exist", () => {
    expect(Object.keys(REASON_TR).sort()).toEqual([...CODES].sort());
  });

  it("every code named in src/ exists in the catalog", () => {
    const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
    const used = new Set<string>();
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.ts$/.test(e.name)) for (const m of fs.readFileSync(p, "utf8").matchAll(/\bsay\(\s*(?:[^,()]*\?\s*)?"([a-z-]+\/[a-z-]+)"(?:\s*:\s*"([a-z-]+\/[a-z-]+)")?/g)) [m[1], m[2]].filter(Boolean).forEach((c) => used.add(c!));
      }
    };
    walk(src);
    expect(used.size).toBeGreaterThan(40);
    expect([...used].filter((c) => !(c in REASON_EN))).toEqual([]);
  });

  it("an unknown text is quoted as an original, never passed off as Turkish", () => {
    expect(reason("something nobody coded")).toBe('(özgün ileti: "something nobody coded")');
  });

  it("nested items of an incomplete verdict are translated one by one", () => {
    const text = say("verdict/incomplete", { items: [say("verdict/missing", { path: "a.mdx" }), say("verdict/duplicate", { count: 2, path: "b.mdx" })].join("; ") });
    expect(reason(text)).toBe("doğrulayıcı yanıtı eksik: doğrulayıcı a.mdx için karar vermedi; doğrulayıcı b.mdx için 2 karar verdi (tek karar beklenir)");
  });
});

/** Every reason a producer returns must be coded (decodable) and have Turkish text. */
function expectCoded(reasons: readonly string[]) {
  expect(reasons.length).toBeGreaterThan(0);
  for (const r of reasons) {
    const d = decode(r);
    expect(d, `not a coded reason: ${r}`).not.toBeNull();
    expect(REASON_TR[d!.code], `no Turkish text for ${d!.code}`).toBeTypeOf("function");
  }
}

describe("producers write coded reasons only", () => {
  const entity = (o: unknown) => JSON.stringify(o, null, 2);
  const base = { id: "gpt-9", name: "GPT-9", pricing: { inputPerMTok: 2, outputPerMTok: 8 }, priceHistory: [{ date: "2026-01-01", inputPerMTok: 2, outputPerMTok: 8 }] };

  it("entity pre-check", () => {
    const all: string[] = [];
    const add = (r: ReturnType<typeof checkEntityChange>) => {
      if (!r.ok) all.push(...r.reasons);
    };
    add(checkEntityChange(entity(base), null, { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), "  ", { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), "{", { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), "[]", { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), "{}", { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), entity({ id: "gpt-10" }), { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), entity({ ...base, pricing: { inputPerMTok: 0, outputPerMTok: 800 }, priceHistory: [] }), { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), entity({ ...base, pricing: { inputPerMTok: -1 } }), { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), entity({ ...base, pricing: { inputPerMTok: 3, outputPerMTok: 9 } }), { maxPriceFactor: 10 }));
    add(checkEntityChange(entity(base), entity({ ...base, priceHistory: [{ date: "2026-01-02", inputPerMTok: 2, outputPerMTok: 8 }] }), { maxPriceFactor: 10 }));
    expectCoded(all);
    expect(new Set(all.map((r) => decode(r)!.code)).size).toBeGreaterThanOrEqual(9);
  });

  it("hub pre-check", () => {
    const hub = (fm: Record<string, unknown>, body: string) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n${body}\n`;
    const independence = "## About this page\n\nModel Ledger is an independent publication and is not affiliated with OpenAI.\n";
    const fm = { title: "OpenAI", lang: "en", company: "openai", description: "An independent overview of OpenAI.", updatedAt: "2026-12-01", sources: [{ url: "https://a.example/1", retrievedAt: "2026-12-01" }, { url: "https://a.example/2", retrievedAt: "2026-12-01" }, { url: "https://a.example/3", retrievedAt: "2026-12-01" }] };
    const old = hub(fm, `${"word ".repeat(400)}\n\n${independence}`);
    const all: string[] = [];
    const add = (r: ReturnType<typeof checkHubChange>) => {
      if (!r.ok) all.push(...r.reasons);
    };
    add(checkHubChange("content/posts/en/x.mdx", old, old));
    add(checkHubChange("content/hubs/en/openai.mdx", old, null));
    add(checkHubChange("content/hubs/en/openai.mdx", null, old));
    add(checkHubChange("content/hubs/en/openai.mdx", old, " "));
    add(checkHubChange("content/hubs/en/openai.mdx", old, "no frontmatter"));
    add(checkHubChange("content/hubs/en/openai.mdx", old, hub({ ...fm, lang: "tr", draft: true, description: "An overview.", sources: [] }, "Model Ledger is an official OpenAI partner. Short.")));
    add(checkHubChange("content/hubs/en/openai.mdx", old, hub({ ...fm, updatedAt: "2026-12-22", sources: fm.sources.map((s) => ({ ...s, retrievedAt: "2026-12-10" })) }, `${"word ".repeat(400)}\n\n## About this page\n\nWe write about OpenAI.\n`), { maxShrink: 0.3, maxRemovedSources: 1, today: "2026-12-23" }));
    add(checkHubChange("content/hubs/en/openai.mdx", old, hub(fm, `${"word ".repeat(400)}\n\nNothing else.\n`)));
    expectCoded(all);
    expect(new Set(all.map((r) => decode(r)!.code)).size).toBeGreaterThanOrEqual(10);
  });

  it("verdict completeness and consistency", () => {
    const presented = [{ path: "content/posts/en/a.mdx", contentHash: "aaaa" }, { path: "content/posts/tr/a.mdx", contentHash: "bbbb" }];
    const all = [
      ...verdictProblems({ verdict: "approved", reasons: [] } as Verdict, presented),
      ...verdictProblems({ verdict: "approved", reasons: [], files: [{ path: "content/posts/en/a.mdx", contentHash: "zzzz", verdict: "approved", reasons: [] }, { path: "content/posts/en/a.mdx", contentHash: "aaaa", verdict: "approved", reasons: [] }, { path: "x.mdx", contentHash: "c", verdict: "approved", reasons: [] }] } as Verdict, presented),
      ...verdictContradictions({ verdict: "rejected", reasons: [], files: [{ path: "a", verdict: "approved", reasons: [] }] } as Verdict),
      ...verdictContradictions({ verdict: "approved", reasons: [], files: [{ path: "a", verdict: "rejected", reasons: [] }] } as Verdict),
    ];
    expectCoded(all);
    expect(new Set(all.map((r) => decode(r)!.code))).toEqual(new Set(["verdict/no-file-verdicts", "verdict/hash-mismatch", "verdict/duplicate", "verdict/unknown-file", "verdict/missing", "verdict/rejected-but-all-approved", "verdict/approved-but-rejected"]));
  });
});

describe("report rows for coded events", () => {
  const at = new Date("2026-12-22T10:00:00Z");
  const ev = (id: number, type: string, message: string, details: unknown) => ({ id, runId: null, type, severity: "warning" as const, message, details, createdAt: at });

  it("an inconsistent verdict, a gate repair with the agent's pair rule and a screen affiliation finding are Turkish", async () => {
    const { pipelineEventRows } = await import("../src/reports/pipeline-events.js");
    const rows = pipelineEventRows(
      [
        ev(1, "verdict_inconsistent", "x", { topicId: 3, problems: [say("verdict/approved-but-rejected", { count: 1 })] }),
        ev(2, "gate_repair_requested", "x", { topicId: 3, errors: [{ ruleId: "translation/pair-missing" }] }),
        ev(3, "injection_screen_failed", "x", { topicId: 3, findings: [{ path: "content/posts/en/a.mdx", rule: "disclaimer", detail: say("affiliation/claim", { claim: "We are OpenAI's official partner" }) }] }),
      ],
      new Date(at.getTime() - 1),
      new Date(at.getTime() + 1),
    );
    expect(rows.map((r) => r.label)).toEqual(["Doğrulayıcı yanıtı tutarsız (red sayıldı)", "İçerik kapısı: düzeltme turu", "Enjeksiyon taraması taslağı reddetti"]);
    expect(rows[0]!.detail).toBe("konu #3: doğrulayıcının genel kararı onay ama 1 dosyayı reddetmiş (tutarsız karar)");
    expect(rows[1]!.detail).toContain("yeni yazının diğer dil sürümü eksik (translation/pair-missing)");
    expect(rows[2]!.detail).toContain("site adına bağlantı, ortaklık ya da resmi statü iddiası");
  });

  it("a finding of the conservative affiliation rule is labelled as such, without the English prefix", async () => {
    const { CONSERVATIVE_AFFILIATION_PREFIX } = await import("../src/policy/affiliation.js");
    const text = say("affiliation/claim", { claim: `${CONSERVATIVE_AFFILIATION_PREFIX}OpenAI chose us as its partner.` });
    expect(codedReason(text)).toBe('site adına bağlantı, ortaklık ya da resmi statü iddiası olabilir (temkinli kural): (özgün ileti: "OpenAI chose us as its partner.")');
  });

  it("the budget look-ahead refusal reads as such, in Turkish", () => {
    const text = say("budget/unit-does-not-fit", { role: "writer", period: "daily", followers: "verifier", needed: "$4.00" });
    expect(codedReason(text)).toBe("yazar başlatılmadı: günlük bütçenin kalanı doğrulayıcı çalıştırmasını da karşılamıyor (birim için gereken 4,00 $)");
  });
});
