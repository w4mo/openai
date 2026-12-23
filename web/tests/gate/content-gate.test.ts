/**
 * D: the content gate end to end, through the real CLI (`npm run content:check`
 * = tsx src/lib/content/check-cli.ts), on tests/fixtures/content/quality-base
 * plus one edit per case. For each ERROR rule an autonomous writer is likely
 * to hit there is a failing case (exit 1, the rule reported as an error on the
 * right file) and at least one near miss that must NOT trigger that rule (to
 * pin false positives). The JSON report's shape is snapshotted, because the
 * agent orchestrator parses it; `--changed` scoping and text output are
 * checked through the same CLI.
 *
 * Run: npm run test:gate (vitest, config vitest.gate.config.ts).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WEB = path.resolve(__dirname, "../..");
const BASE = path.join(WEB, "tests/fixtures/content/quality-base");
const EN = "posts/en/orbit-2-vs-mini-prices.mdx";
const TR = "posts/tr/orbit-2-mini-fiyat-karsilastirmasi.mdx";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "content-gate-"));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

type Edit = (dir: string) => void;
type Case = { name: string; edits: Edit[]; rule: string; file: string; expect: "error" | "pass"; args?: (dir: string) => string[] };

/** Replaces `from` with `to` in a file of the case tree; throws if `from` is absent (no silent no-op). */
const replace = (rel: string, from: string, to: string): Edit => (dir) => {
  const f = path.join(dir, rel);
  const s = fs.readFileSync(f, "utf8");
  if (!s.includes(from)) throw new Error(`content-gate fixture: "${from}" not found in ${rel}`);
  fs.writeFileSync(f, s.replace(from, to));
};
/** Appends a paragraph to the section "## <heading>" (before the next ##) of a post. */
const addTo = (rel: string, heading: string, para: string): Edit => (dir) => {
  const f = path.join(dir, rel);
  const s = fs.readFileSync(f, "utf8");
  const at = s.indexOf(`## ${heading}\n`);
  if (at < 0) throw new Error(`content-gate fixture: no "## ${heading}" in ${rel}`);
  const next = s.indexOf("\n## ", at + 3);
  const cut = next < 0 ? s.length : next;
  fs.writeFileSync(f, `${s.slice(0, cut).trimEnd()}\n\n${para}\n${s.slice(cut)}`);
};
const writeFile = (rel: string, text: string): Edit => (dir) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
/** A new English post from the base one with frontmatter/body changes. */
const variant = (rel: string, fm: Record<string, string>, body?: string): Edit => (dir) => {
  let s = fs.readFileSync(path.join(dir, EN), "utf8");
  for (const [k, v] of Object.entries(fm)) s = s.replace(new RegExp(`^${k}: .*$`, "m"), `${k}: ${v}`);
  if (body !== undefined) s = s.slice(0, s.indexOf("\n---\n", 4) + 5) + "\n" + body;
  writeFile(rel, s)(dir);
};

const GENERIC_BODY = (links: string) => `Token prices are quoted per million tokens, and a request is billed for the tokens it sends and the tokens it receives, which makes the arithmetic simple once the counts are known.

## How a bill is computed

A request with 3,000 input tokens and 800 output tokens at $2 and $8 per million costs 3,000 / 1,000,000 × $2 = $0.006 plus 800 / 1,000,000 × $8 = $0.0064, so $0.0124 in total.${links}

## What the arithmetic leaves out

Rate limits, latency and the quality of the answer are not part of the price, and none of them can be read from a rate card.
`;

const CASES: Case[] = [
  // sourcing/price-contradiction
  { name: "price contradiction in English prose", rule: "sourcing/price-contradiction", file: EN, expect: "error",
    edits: [replace(EN, "Orbit 2 is priced at $2 per million input tokens", "Orbit 2 is priced at $2.50 per million input tokens")] },
  { name: "price contradiction in an English table row", rule: "sourcing/price-contradiction", file: EN, expect: "error",
    edits: [replace(EN, "| Orbit 2 Mini | $0.25 / $1 |", "| Orbit 2 Mini | $0.35 / $1 |")] },
  { name: "price contradiction in Turkish prose with a decimal comma", rule: "sourcing/price-contradiction", file: TR, expect: "error",
    // The Turkish twin of the English prose case above (same sentence of the base post, same wrong value).
    edits: [replace(TR, "Orbit 2'nin fiyatı milyon girdi tokeni için 2 $", "Orbit 2'nin fiyatı milyon girdi tokeni için 2,50 $")] },
  { name: "near miss: the launch price from the price history, with its date", rule: "sourcing/price-contradiction", file: EN, expect: "pass",
    edits: [addTo(EN, "How the prices changed", "On 1 September 2026 Orbit 2 cost $3 per million input tokens and $12 per million output tokens.")] },
  { name: "near miss: a batch rate next to the model name", rule: "sourcing/price-contradiction", file: EN, expect: "pass",
    edits: [addTo(EN, "A worked example", "The batch tier of Orbit 2 lists $1 per million input tokens for jobs that can wait.")] },
  { name: "near miss: Turkish thousands separator and decimal comma for the correct price", rule: "sourcing/price-contradiction", file: TR, expect: "pass",
    edits: [addTo(TR, "Çalışılmış örnek", "Orbit 2 Mini'nin fiyatı milyon girdi tokeni için 0,25 $; 1.000.000 token için de aynı 0,25 $ ödenir.")] },
  // translation/table-numbers-mismatch
  { name: "en/tr table mismatch on a non-price number (context ratio)", rule: "translation/table-numbers-mismatch", file: TR, expect: "error",
    edits: [replace(TR, "| Fark | 8 kat | 3,1 kat | 14 gün |", "| Fark | 8 kat | 3,4 kat | 14 gün |")] },
  { name: "near miss: the Turkish table writes 400K as `400.000`", rule: "translation/table-numbers-mismatch", file: TR, expect: "pass",
    edits: [replace(TR, "| Orbit 2 | 2 $ / 8 $ | 400 bin |", "| Orbit 2 | 2 $ / 8 $ | 400.000 |")] },
  // language/body-mismatch
  { name: "near miss: a Turkish body quoting an English page title", rule: "language/body-mismatch", file: TR, expect: "pass",
    edits: [addTo(TR, "İki model yan yana", 'Sağlayıcının sayfası İngilizce "Pricing for developers and teams" başlığını kullanıyor; tablo bu sayfadaki değerleri aktarır.')] },
  // claims/winner-verdict
  { name: "verdict language in a comparison", rule: "claims/winner-verdict", file: EN, expect: "error",
    edits: [addTo(EN, "What this comparison does not establish", "On price alone, Orbit 2 Mini is the clear winner.")] },
  { name: "near miss: negated verdict (`neither`)", rule: "claims/winner-verdict", file: EN, expect: "pass",
    edits: [addTo(EN, "What this comparison does not establish", "Neither model is presented as the winner here.")] },
  { name: "near miss: negated verdict (`no clear leader`)", rule: "claims/winner-verdict", file: EN, expect: "pass",
    edits: [addTo(EN, "What this comparison does not establish", "There is no clear leader on these pages, only two price lists.")] },
  { name: "near miss: Turkish negated verdict (`kazanan seçmiyor`)", rule: "claims/winner-verdict", file: TR, expect: "pass",
    edits: [addTo(TR, "Bu karşılaştırmanın kanıtlamadığı şeyler", "Bu karşılaştırma bir kazanan seçmiyor.")] },
  // claims/first-person-experience
  { name: "first-person testing claim", rule: "claims/first-person-experience", file: EN, expect: "error",
    edits: [addTo(EN, "A worked example", "We tested both models on this request and the bill matched.")] },
  { name: "near miss: a quoted first-person sentence from the vendor", rule: "claims/first-person-experience", file: EN, expect: "pass",
    edits: [addTo(EN, "A worked example", 'The vendor\'s changelog says "we tested Orbit 2 on long documents" without giving numbers.')] },
  { name: "near miss: first person inside a block quotation", rule: "claims/first-person-experience", file: EN, expect: "pass",
    edits: [addTo(EN, "A worked example", "> We tested Orbit 2 Mini on short prompts before release.")] },
  { name: "near miss: a disclaimer that nothing was tested (`we did not test`)", rule: "claims/first-person-experience", file: EN, expect: "pass",
    edits: [addTo(EN, "What this comparison does not establish", "We did not test either model ourselves; every figure comes from the vendor pages.")] },
  // originality/missing
  { name: "near miss: no table, but a worked calculation and a dated timeline remain", rule: "originality/missing", file: EN, expect: "pass",
    edits: [
      replace(EN, "| Model | Input / output per 1M tokens | Context window | Released |\n| --- | --- | --- | --- |\n| Orbit 2 | $2 / $8 | 400K | 1 September 2026 |\n| Orbit 2 Mini | $0.25 / $1 | 128K | 15 September 2026 |\n| Difference | 8 times | 3.1 times | 14 days |\n", ""),
    ] },
  // links/misleading-anchor
  { name: "English link text names the company's pricing page but links to this site", rule: "links/misleading-anchor", file: EN, expect: "error",
    edits: [addTo(EN, "A worked example", "The rates are in [OpenAI's pricing page](/pricing/).")] },
  { name: "Turkish link text names the company's pricing page but links to this site", rule: "links/misleading-anchor", file: TR, expect: "error",
    edits: [addTo(TR, "İki model yan yana", "Oranlar [OpenAI'ın fiyat sayfasında](/tr/pricing/) yer alıyor.")] },
  { name: "near miss: the same text linking to OpenAI's own host", rule: "links/misleading-anchor", file: EN, expect: "pass",
    edits: [addTo(EN, "A worked example", "The rates are in [OpenAI's pricing page](https://developers.openai.com/api/docs/pricing).")] },
  { name: "near miss: this site's page named as ours", rule: "links/misleading-anchor", file: EN, expect: "pass",
    edits: [addTo(EN, "A worked example", "The rates are in [our pricing table](/pricing/), not on [OpenAI](/openai/)'s side.")] },
  // links/internal-min
  { name: "a post with no internal links and no entity mention", rule: "links/internal-min", file: "posts/en/token-bill-arithmetic.mdx", expect: "error",
    edits: [variant("posts/en/token-bill-arithmetic.mdx", { title: '"Token bill arithmetic for API requests"', translationKey: "token-bill-arithmetic", type: "analysis", description: '"How an API bill follows from token counts and per-million rates, with one worked request and the parts of the cost that a rate card leaves out."' }, GENERIC_BODY(""))] },
  { name: "near miss: the same post with two root-relative internal links", rule: "links/internal-min", file: "posts/en/token-bill-arithmetic.mdx", expect: "pass",
    edits: [variant("posts/en/token-bill-arithmetic.mdx", { title: '"Token bill arithmetic for API requests"', translationKey: "token-bill-arithmetic", type: "analysis", description: '"How an API bill follows from token counts and per-million rates, with one worked request and the parts of the cost that a rate card leaves out."' }, GENERIC_BODY(" The [pricing table](/pricing/) and the [model list](/models/) carry the current rates."))] },
  // duplication/identical-description
  { name: "two posts with an identical description", rule: "duplication/identical-description", file: "posts/en/token-bill-arithmetic.mdx", expect: "error",
    edits: [variant("posts/en/token-bill-arithmetic.mdx", { title: '"Token bill arithmetic for API requests"', translationKey: "token-bill-arithmetic", type: "analysis" }, GENERIC_BODY(" The [pricing table](/pricing/) and the [model list](/models/) carry the current rates."))] },
  { name: "near miss: descriptions that differ by one word", rule: "duplication/identical-description", file: "posts/en/token-bill-arithmetic.mdx", expect: "pass",
    edits: [variant("posts/en/token-bill-arithmetic.mdx", { title: '"Token bill arithmetic for API requests"', translationKey: "token-bill-arithmetic", type: "analysis", description: '"A sourced comparison of the fixture models Orbit 2 and Orbit 2 Mini: input and output prices, context windows, release dates and the cost of a request."' }, GENERIC_BODY(" The [pricing table](/pricing/) and the [model list](/models/) carry the current rates."))] },
  // duplication/near-duplicate
  { name: "near miss: a different post on the same two models is not a near-duplicate", rule: "duplication/near-duplicate", file: "posts/en/token-bill-arithmetic.mdx", expect: "pass",
    edits: [variant("posts/en/token-bill-arithmetic.mdx", { title: '"Token bill arithmetic for Orbit 2 requests"', translationKey: "token-bill-arithmetic", type: "analysis", description: '"How an Orbit 2 bill follows from token counts and per-million rates, with one worked request and the parts of the cost a rate card leaves out."' }, GENERIC_BODY(" The [pricing table](/pricing/) and [Orbit 2](/models/orbit-2/) carry the current rates."))] },
  // content/affiliation-claim (cases shared with the agent: agent/test/fixtures/affiliation-cases.json)
  { name: "an appositive affiliation claim", rule: "content/affiliation-claim", file: EN, expect: "error",
    edits: [addTo(EN, "What this comparison does not establish", "OpenAI's official partner, Model Ledger, checked these prices.")] },
  { name: "a Turkish affiliation claim with the site not first", rule: "content/affiliation-claim", file: TR, expect: "error",
    edits: [addTo(TR, "Bu karşılaştırmanın kanıtlamadığı şeyler", "OpenAI'ın resmi ortağı Model Ledger'dır.")] },
  { name: "near miss: the About page's independence statement", rule: "content/affiliation-claim", file: EN, expect: "pass",
    edits: [addTo(EN, "What this comparison does not establish", "Model Ledger is not affiliated with, endorsed by or sponsored by OpenAI or any other company it covers.")] },
  { name: "near miss: the Turkish About page's independence statement", rule: "content/affiliation-claim", file: TR, expect: "pass",
    edits: [addTo(TR, "Bu karşılaştırmanın kanıtlamadığı şeyler", "Model Ledger; OpenAI ile ya da ele aldığı başka hiçbir şirketle bağlantılı değildir, bu şirketlerce onaylanmamıştır ve sponsorluk almamaktadır.")] },
  // structure/word-count-min
  { name: "near miss: the base comparison is above the 500-word minimum", rule: "structure/word-count-min", file: EN, expect: "pass", edits: [] },
];

type Report = {
  schemaVersion: number;
  ok: boolean;
  mode: string;
  counts: { errors: number; warnings: number; byRule: Record<string, { errors: number; warnings: number }> };
  stats: Record<string, number>;
  issues: { ruleId: string; severity: string; file: string; line: number | null; field: string | null; message: string; hint: string }[];
};
type Result = { code: number; stdout: string; stderr: string; report?: Report; dir: string };

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(path.join(WEB, "node_modules/.bin/tsx"), ["src/lib/content/check-cli.ts", ...args], { cwd: WEB });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d));
    child.stderr.on("data", (d: Buffer) => (stderr += d));
    child.on("close", (code: number | null) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const results = new Map<string, Result>();
const assemble = (name: string, edits: Edit[]) => {
  const dir = path.join(tmpRoot, name.replace(/[^a-z0-9]+/gi, "-").toLowerCase());
  fs.cpSync(BASE, dir, { recursive: true });
  for (const e of edits) e(dir);
  return dir;
};

beforeAll(async () => {
  const jobs = [{ name: "base", edits: [] as Edit[] }, ...CASES];
  await pool(jobs, Math.max(2, Math.min(8, os.cpus().length - 1)), async (c) => {
    const dir = assemble(c.name, c.edits);
    const r = await cli([dir, "--json"]);
    let report: Report | undefined;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      /* asserted below */
    }
    results.set(c.name, { ...r, report, dir });
  });
}, 240_000);

const describeIssues = (r: Result) => (r.report?.issues ?? []).filter((i) => i.severity === "error").map((i) => `${i.ruleId} ${path.basename(i.file)}:${i.line} ${i.message.slice(0, 140)}`);

describe("content:check --json on quality-base + one edit", () => {
  it("the unedited base passes (exit 0, ok: true, no errors)", () => {
    const r = results.get("base")!;
    expect(r.report, r.stderr.slice(-2000)).toBeTruthy();
    expect(describeIssues(r)).toEqual([]);
    expect(r.code).toBe(0);
  });

  for (const c of CASES) {
    it(`${c.expect === "error" ? "ERROR" : "passes"}: ${c.name} [${c.rule}]`, () => {
      const r = results.get(c.name)!;
      expect(r.report, `--json output did not parse; stderr: ${r.stderr.slice(-2000)}`).toBeTruthy();
      const hits = r.report!.issues.filter((i) => i.ruleId === c.rule && i.file.endsWith(c.file.split("/").join(path.sep)));
      if (c.expect === "error") {
        expect(hits.map((h) => h.severity), `expected ${c.rule} as an error on ${c.file}; got: ${describeIssues(r).join(" | ") || "(no errors)"}`).toContain("error");
        expect(r.code, "exit code").toBe(1);
        expect(r.report!.ok).toBe(false);
        const hit = hits.find((h) => h.severity === "error")!;
        expect(hit.line ?? 1, "a file line is reported").toBeGreaterThan(0);
        expect(hit.hint.length, "a fix hint is given").toBeGreaterThan(10);
      } else {
        expect(hits.filter((h) => h.severity === "error").map((h) => `${h.ruleId}: ${h.message}`), "false positive").toEqual([]);
      }
    });
  }
});

describe("JSON report shape (parsed by the agent orchestrator)", () => {
  it("keys and value types are stable (schemaVersion 1)", () => {
    const r = results.get("verdict language in a comparison")!.report!;
    const shape = (v: unknown): unknown =>
      Array.isArray(v) ? [v.length ? shape(v[0]) : "empty"] : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape((v as Record<string, unknown>)[k])])) : v === null ? "null" : typeof v;
    const byRule = r.counts.byRule;
    expect(Object.keys(byRule).length).toBeGreaterThan(0);
    expect({ ...(shape({ ...r, counts: { ...r.counts, byRule: {} } }) as object) }).toEqual({
      counts: { byRule: {}, errors: "number", warnings: "number" },
      issues: [{ field: "string", file: "string", hint: "string", line: "number", message: "string", ruleId: "string", severity: "string" }],
      mode: "string",
      ok: "boolean",
      root: "string",
      schemaVersion: "number",
      stats: { comparisons: "number", companies: "number", durationMs: "number", models: "number", posts: "number", topics: "number" },
    });
    for (const v of Object.values(byRule)) expect(Object.keys(v).sort()).toEqual(["errors", "warnings"]);
    expect(r.schemaVersion).toBe(1);
    expect(r.mode).toBe("all");
    expect(r.counts.errors).toBe(r.issues.filter((i) => i.severity === "error").length);
    expect(r.counts.warnings).toBe(r.issues.filter((i) => i.severity === "warning").length);
    for (const i of r.issues) {
      expect(["error", "warning"]).toContain(i.severity);
      expect(i.line === null || Number.isInteger(i.line)).toBe(true);
      expect(i.field === null || typeof i.field === "string").toBe(true);
    }
  });
});

describe("--changed and text mode through the CLI", () => {
  it("--changed on an untouched file ignores another file's per-file error (exit 0); on the bad file it fails (exit 1)", async () => {
    const dir = results.get("first-person testing claim")!.dir;
    const other = await cli([dir, "--json", "--changed", path.join(dir, TR)]);
    const bad = await cli([dir, "--json", "--changed", path.join(dir, EN)]);
    expect(other.code, other.stdout.slice(-1500)).toBe(0);
    expect(JSON.parse(other.stdout).mode).toBe("changed");
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).issues.map((i: { ruleId: string }) => i.ruleId)).toContain("claims/first-person-experience");
  }, 60_000);

  it("text mode prints `ERROR <file>:<line> [field]: <message> (rule: <id>)`, a hint and the totals, exit 1", async () => {
    const dir = results.get("price contradiction in an English table row")!.dir;
    const r = await cli([dir]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^ERROR \S*orbit-2-vs-mini-prices\.mdx:\d+ \[[^\]]+\]: .*\(rule: sourcing\/price-contradiction\)$/m);
    expect(r.stderr).toMatch(/^ {4}hint: \S/m);
    expect(r.stdout).toMatch(/\d+ error\(s\), \d+ warning\(s\)/);
  }, 60_000);

  it("a schema error (invalid frontmatter) is reported with rule id `schema` and exit 1 in --json mode", async () => {
    const dir = assemble("schema-error", [replace(EN, "type: comparison", "type: opinion")]);
    const r = await cli([dir, "--json"]);
    expect(r.code).toBe(1);
    const issues = JSON.parse(r.stdout).issues as Report["issues"];
    expect(issues.some((i) => i.ruleId === "schema" && i.severity === "error" && i.field === "type")).toBe(true);
  }, 60_000);
});
