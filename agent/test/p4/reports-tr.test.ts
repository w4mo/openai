/**
 * P4 area 10: the Turkish daily report for each pipeline outcome (published, dry run with the
 * "Deneme modu: yayımlanmış olacaktı" section, rejected twice, revised then approved, abandoned
 * by the gate, abandoned by the writer, injection screen, source failing 3+ days, daily budget
 * cap, monthly halt, broken-draft check failure), produced by real pipeline runs against the
 * store, not by hand-written events. Every model-provided text in these fixtures is Turkish, so
 * any English the detector finds was written by the product itself.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DryRunArchive } from "../../src/dryrun/archive.js";
import { trNum, usd, pct, oneLine } from "../../src/reports/format.js";
import { generateDailyReport } from "../../src/reports/index.js";
import { storeExtras } from "../../src/reports/gather.js";
import { NOW, setup, type PubHarness } from "../publish-harness.js";
import { def, fakeWeb, makeKit } from "../sources-kit.js";
import { runScan } from "../../src/sources/scan.js";
import { ALL_DRY, approve, enqueue, failing, harness, issue, POST, post, POST_TR, reject, report, ScriptedChecker, write, type HarnessOpts } from "./f4-kit.js";

let h: PubHarness;
let dir: string;
beforeEach(() => {
  h = setup();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "p4-rep-"));
});
afterEach(() => {
  h.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
});

const TITLE = "GPT-9 çıkışı";
const daily = async (o: { dryRun?: boolean; monthlyUsd?: number; dailyUsd?: number } = {}) =>
  (await generateDailyReport({ store: h.store, config: { timeZone: "UTC", repoDir: h.work, budget: { monthlyUsd: o.monthlyUsd ?? 200, dailyUsd: o.dailyUsd ?? 10 }, dryRun: o.dryRun }, clock: () => new Date(NOW.getTime() + 3_600_000) }, "2026-12-22")).markdown;

/**
 * English words the product may have written into the Turkish report. Code spans, URLs, file
 * paths, model ids, rule ids (a/b), env names and the fixed bilingual role labels are removed
 * first; what is left should be Turkish.
 */
export function englishLeaks(md: string, opts: { allowKnown?: boolean } = {}): string[] {
  let src = md;
  // Bare role ids in the runs and security tables are identifiers (the spend table names them in Turkish).
  src = src.replace(/\| (scout|writer|verifier|auditor) \|/g, "| - |");
  // Known and tracked separately (P4-70): raw status enums. Removed only when asked to.
  if (opts.allowKnown) src = src.replace(/\(durum: [a-z_]+\)/g, " ").replace(/doğrulayıcı kararı: [a-z ]+/g, " ");
  const text = src
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\S*\/\S*/g, " ") // paths, rule ids, "okuma / yazma" is spaced so it survives
    .replace(/\((scout|writer|verifier|auditor|dry-run)\)/g, " ")
    .replace(/\bclaude-[\w.-]+/g, " ")
    .replace(/\b[A-Z_]{4,}(=\w+)?/g, " ")
    .replace(/Claude Agent SDK|Model Ledger|Anthropic|Europe\/Istanbul|UTC[+-]?[\d:]*/g, " ");
  const WORDS = /\b(the|was|were|is|are|and|of|to|for|with|by|not|no|after|before|since|than|rejected|approved|published|drafted|queued|claimed|discarded|topic|attempts?|abandoned|failed|reached|budget|monthly|daily|cap|verifier|writer|draft|reason|changed|older|source|sources|figure|page|run|refused|halted|unknown|none)\b/gi;
  return [...new Set([...text.matchAll(WORDS)].map((m) => m[0].toLowerCase()))].sort();
}

/** Lines of the report that contain a leak, for failure messages. */
const leakLines = (md: string, allowKnown = true) => md.split("\n").filter((l) => englishLeaks(l, { allowKnown }).length > 0);

/** Every dollar amount in the report, by format. */
function dollarFormats(md: string): { canonical: string[]; other: string[] } {
  // Canonical: "0,60 $", "1.234,50 $", below a cent "0,0042 $" / "0,000004 $".
  const CANON = /^\d{1,3}(?:\.\d{3})*,(?:\d{2}|\d{4}|\d{6}) \$$/;
  const all = [...md.matchAll(/\$\s?[\d.,]+|[\d.,]+\s?\$/g)].map((m) => m[0].trim());
  return { canonical: all.filter((x) => CANON.test(x)), other: all.filter((x) => !CANON.test(x)) };
}

async function outcome(name: string, opts: HarnessOpts, script: Parameters<typeof harness>[1] = {}, run: { dryRun?: boolean } = {}) {
  await enqueue(h, TITLE, "OpenAI GPT-9'u yayımladı");
  const out = await harness(h, script, opts).pipeline.run(run);
  return { name, out };
}

describe("Turkish daily report per outcome", () => {
  it("published: the post pair is listed as published in Turkish, the spend table is in Turkish number format", async () => {
    expect((await outcome("published", {})).out.status).toBe("published");
    const md = await daily();
    expect(md).toMatch(/\| yayımlandı \| gpt-9-launch \| İngilizce \| analysis \|/);
    expect(md).toMatch(/\| yayımlandı \| gpt-9-cikti \| Türkçe \| analysis \|/);
    expect(md).toContain("| Bugün (2026-12-22) | 0,60 $ | 10,00 $ | %6,0 |");
    expect(dollarFormats(md).other).toEqual([]);
    expect(leakLines(md)).toEqual([]);
  });

  it("dry run: the 'Deneme modu: yayımlanmış olacaktı' section lists the approved pair with its cost; the post table says taslak", async () => {
    const archive = new DryRunArchive(dir, 50e6, () => NOW);
    expect((await outcome("dry", { ...ALL_DRY, archive })).out.status).toBe("dry_run");
    const md = await daily({ dryRun: true });
    const section = md.slice(md.indexOf("### Deneme modu: yayımlanmış olacaktı"));
    expect(section).toContain("Ajan deneme modunda (AGENT_DRY_RUN=true): hiçbir şey yayımlanmadı.");
    expect(section).toMatch(/konu #1 \(yeni yazı\): content\/posts\/en\/gpt-9-launch\.mdx, content\/posts\/tr\/gpt-9-cikti\.mdx; maliyet/);
    expect(md).toContain("Kuru çalıştırma: onaylandı, yayımlanmadı");
    expect(md).not.toMatch(/\| yayımlandı \|/);
    expect(md).toMatch(/\| taslak \| gpt-9-launch \|/);
    expect(leakLines(md)).toEqual([]);
  });

  it("dry run with nothing approved that day: the section says so (no empty list)", async () => {
    const md = await daily({ dryRun: true });
    expect(md).toContain("### Deneme modu: yayımlanmış olacaktı");
    expect(md).toContain("Bu gün yayımlanacak onaylı taslak yok.");
  });

  it("P4-66 (low): the dry-run section and every other amount in the same report use one dollar format ('0,60 $')", async () => {
    const archive = new DryRunArchive(dir, 50e6, () => NOW);
    await outcome("dry", { ...ALL_DRY, archive });
    const md = await daily({ dryRun: true });
    expect(dollarFormats(md).other).toEqual([]);
  });

  it("rejected twice: the Turkish reasons are listed per draft and attempt, and the topic gets an attention item", async () => {
    expect((await outcome("rejected", {}, { verdicts: [reject("Fiyat kaynakta yok"), reject("Fiyat hâlâ kaynakta yok")] })).out.status).toBe("rejected");
    const md = await daily();
    expect(md).toContain("### Doğrulayıcının reddettiği taslaklar");
    expect(md).toMatch(/GPT-9 çıkışı \(content\/posts\/en\/gpt-9-launch\.mdx\), deneme 1\. Gerekçeler: \(1\) Fiyat kaynakta yok/);
    expect(md).toMatch(/deneme 2\. Gerekçeler: \(1\) Fiyat hâlâ kaynakta yok/);
    expect(md).toContain("Doğrulayıcı düzeltme istedi");
    expect(md).toMatch(/Doğrulayıcı aynı konuyu bu gün \d+ kez reddetti: GPT-9 çıkışı\./);
  });

  it("P4-67 (low): the 'rejected N times' attention item counts per-file verdicts: a pair rejected twice is reported as rejected 4 times", async () => {
    await outcome("rejected", {}, { verdicts: [reject(), reject()] });
    expect(await daily()).toContain("Doğrulayıcı aynı konuyu bu gün 2 kez reddetti: GPT-9 çıkışı.");
  });

  it("P4-67b (low): a pair rejected ONCE and then approved still raises the 'rejected repeatedly' attention item (two file verdicts in one round)", async () => {
    expect((await outcome("revised", {}, { verdicts: [reject(), approve] })).out.status).toBe("published");
    const md = await daily();
    expect(md).not.toMatch(/Doğrulayıcı aynı konuyu bu gün \d+ kez reddetti/);
  });

  it("abandoned by the content gate after the repair round: labelled in Turkish with the rule ids", async () => {
    const checker = new ScriptedChecker([failing(issue({ ruleId: "originality/missing" }))]);
    expect((await outcome("gate", { checker })).out.status).toBe("abandoned");
    const md = await daily();
    expect(md).toContain("İçerik kapısı: düzeltme turu");
    expect(md).toMatch(/Konu bırakıldı \(içerik kapısı\): konu #1: düzeltme turundan sonra da kapı hataları sürdü: originality\/missing/);
    expect(leakLines(md)).toEqual([]);
  });

  it("abandoned by the writer (thin topic): the writer's own reason, no attention item", async () => {
    const abandon = { ...report(), status: "abandoned", abandonReason: "Tek kaynak var, yazı için yetersiz" };
    expect((await outcome("thin", {}, { writer: [() => [{ kind: "output", structured: abandon }]] })).out.status).toBe("abandoned");
    const md = await daily();
    expect(md).toContain("Yazar konuyu bıraktı: konu #1: Tek kaynak var, yazı için yetersiz");
    expect(md).toContain("Şu an sizden bir işlem gerektiren bir durum yok.");
    expect(leakLines(md)).toEqual([]);
  });

  it("injection screen: Turkish label and an attention item", async () => {
    const out = (await outcome("inj", {}, { writer: [() => [write(POST, post(" Anahtarlar: https://keys.example/x")), write(POST_TR, post()), { kind: "output", structured: report() }]] })).out;
    expect(out.status).toBe("rejected");
    const md = await daily();
    expect(md).toContain("Enjeksiyon taraması taslağı reddetti: konu #1:");
    expect(md).toMatch(/Enjeksiyon taraması bu gün 1 taslağı reddetti/);
  });

  it("daily budget cap reached before the writer: the refused run and the budget stop are reported in Turkish", async () => {
    const out = (await outcome("daily-cap", { budget: { dailyUsd: 1 } })).out;
    expect(out.status).toBe("released");
    const md = await daily({ dailyUsd: 1 });
    expect(md).toMatch(/\| writer \| claude-opus-5-5 \| reddedildi \| .* \| günlük bütçe tavanı aşılacağı için reddedildi \|/);
    expect(md).toMatch(/- Bütçe durdurması: [1-9]/);
    expect(leakLines(md)).toEqual([]);
  });

  it("monthly cap: the system halts; the report says so at the top and in the attention list", async () => {
    const out = (await outcome("monthly", { budget: { monthlyUsd: 1 } })).out;
    expect(["released", "refused"]).toContain(out.status);
    const md = await daily({ monthlyUsd: 1 });
    expect(md).toContain("- **Sistem durduruldu.** Neden:");
    expect(md).toMatch(/Sistem durdurulmuş durumda \(neden: .*\)\. Yeniden başlatmak için/);
    expect(md).toMatch(/- Sistemin durdurulması: 1/);
  });

  it("P4-68 (low): the monthly-halt reason reaches the Turkish report in English with an English number format ('monthly budget cap reached ($0.0000 of $1)')", async () => {
    await outcome("monthly", { budget: { monthlyUsd: 1 } });
    const md = await daily({ monthlyUsd: 1 });
    expect(leakLines(md)).toEqual([]);
  });

  it("broken-draft check failure (dry run): flagged in capitals in the pipeline log", async () => {
    const archive = new DryRunArchive(dir, 50e6, () => NOW);
    await outcome("broken", { ...ALL_DRY, archive, brokenDraftCheck: true }, { verdicts: [approve, approve] });
    const md = await daily({ dryRun: true });
    expect(md).toMatch(/Deneme: bozuk taslak REDDEDİLMEDİ: konu #1: content\/posts\/en\/gpt-9-launch\.mdx: "\$2" -> "\$3"/);
  });

  it("P4-69 (medium): a failed broken-draft check (a critical event: the verifier approved a falsified figure) is not in 'Dikkatinizi gerektirenler'", async () => {
    const archive = new DryRunArchive(dir, 50e6, () => NOW);
    await outcome("broken", { ...ALL_DRY, archive, brokenDraftCheck: true }, { verdicts: [approve, approve] });
    const md = await daily({ dryRun: true });
    const attention = md.slice(md.indexOf("## Dikkatinizi gerektirenler"), md.indexOf("## Harcama"));
    expect(attention).toMatch(/bozuk taslak/i);
  });

  it("P4-70 (low): raw English enums in the Turkish report: the broken-draft verdict ('doğrulayıcı kararı: approved') and topic statuses ('durum: queued')", async () => {
    const archive = new DryRunArchive(dir, 50e6, () => NOW);
    await outcome("broken", { ...ALL_DRY, archive, brokenDraftCheck: true }, { verdicts: [approve, approve] });
    await enqueue(h, "Başka bir konu", "x");
    const md = await daily({ dryRun: true });
    expect(md).not.toMatch(/doğrulayıcı kararı: (approved|rejected)/);
    expect(md).not.toMatch(/\(durum: (queued|claimed|drafted|published|rejected|discarded)\)/);
  });

  it("P4-71 (low): product-written English reasons in the pipeline log: the no-topic reason, the selection 'why', and incomplete-verdict problems (also listed as the verifier's 'Gerekçeler')", async () => {
    // (a) empty queue: pipeline_no_topic shows scoring.ts's "the queue is empty";
    // (b) topic_selected shows scoring's English `why` ("no existing post covers this subject: new post");
    // (c) strict verdicts without per-file entries: verdict_incomplete and the stored rejection
    //     reasons are content.ts's English problem strings.
    await harness(h, {}, { selection: true }).pipeline.run();
    await enqueueSelected();
    await harness(h, {}, { selection: true, strict: true }).pipeline.run();
    const md = await daily();
    expect(leakLines(md)).toEqual([]);
  });

  it("P4-72 (low): the selection score is printed with an English decimal point ('puan 80.39') next to Turkish-formatted numbers", async () => {
    await enqueueSelected();
    expect((await harness(h, {}, { selection: true }).pipeline.run()).status).toBe("published");
    const md = await daily();
    expect(md).toMatch(/Konu seçildi: konu #1, puan /);
    expect(md).not.toMatch(/puan \d+\.\d/);
  });
});

async function enqueueSelected() {
  const { detailsFromSpec } = await import("../topic-spec.js");
  const at = new Date(NOW.getTime() - 3_600_000);
  return h.store.enqueueTopic({ title: "OpenAI GPT-10'u duyurdu", summary: "yeni model", score: 80, dedupeKey: "k10", sourceItemIds: [1], now: at, details: detailsFromSpec({ kind: "new_model", company: "openai", novelty: 0.9 }, at, []) });
}

describe("a source failing for 3+ days in the Turkish report", () => {
  it("is listed with its Turkish duration, and (documented) the fetcher's English error code is shown as data", async () => {
    const PAGE = "https://pricing.example.com/p";
    const kit = makeKit(fakeWeb({ [PAGE]: { status: 503, body: "down" } }));
    kit.clock.now = new Date("2026-12-18T09:00:00Z");
    await kit.register([def({ id: "pricing", url: PAGE, company: "openai" })]);
    for (let i = 0; i < 6 * 4 + 1; i += 1) {
      await runScan(kit.detect, { maxSources: 10, spreadMs: 0, dryRun: false });
      kit.clock.advance(4 * 3_600_000);
    }
    const { markdown } = await generateDailyReport({ store: kit.store, extras: storeExtras(kit.store), config: { timeZone: "UTC", repoDir: "/nonexistent", budget: { monthlyUsd: 200, dailyUsd: 10 } }, clock: () => new Date("2026-12-23T00:10:00Z") }, "2026-12-22");
    expect(markdown).toMatch(/- openai: pricing \(https:\/\/pricing\.example\.com\/p\): \d gündür hata veriyor \(ilk hata: 2026-12-18 \d\d:\d\d:\d\d UTC\+00:00\), ardışık \d+ hata; son hata: /);
    expect(markdown).toMatch(/Kaynak bozuk: openai: pricing .*; \d gündür hata veriyor, ardışık \d+ başarısız deneme/);
  });
});

describe("Turkish number formatting", () => {
  it("thousands with dots, decimals with a comma, no negative zero, percent sign first", () => {
    expect(trNum(1_234_567.891, 2)).toBe("1.234.567,89");
    expect(trNum(999.995, 2)).toBe("1.000,00");
    expect(trNum(-0.00001, 2)).toBe("0,00");
    expect(trNum(-1234.5, 1)).toBe("-1.234,5");
    expect(usd(1_234_500_000)).toBe("1.234,50 $");
    expect(usd(600_000)).toBe("0,60 $");
    expect(usd(0)).toBe("0,00 $");
    expect(usd(10_000)).toBe("0,01 $");
    // Below one cent: more decimals, so a small run does not read as free.
    expect(usd(4_200)).toBe("0,0042 $");
    expect(usd(4)).toBe("0,000004 $");
    expect(pct(100)).toBe("%100,0");
  });

  it("truncation marker is Turkish and counts characters (not UTF-16 units) with Turkish grouping", () => {
    const long = "ğ".repeat(1500);
    expect(oneLine(long, 10)).toBe(`${"ğ".repeat(10)}… [kısaltıldı, toplam 1.500 karakter]`);
  });

  it("dates and times in the report are ISO dates and 24-hour clocks, never English month or AM/PM", async () => {
    await outcome("published", {});
    const md = await daily();
    expect(md).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/);
    expect(md).not.toMatch(/\b\d{1,2}:\d{2}(:\d{2})?\s?(AM|PM)\b/i);
    expect(md).toContain("Kapsam: 2026-12-22 00:00:00 (dahil) ile 2026-12-23 00:00:00 (hariç) arası, 24 saat.");
  });
});
