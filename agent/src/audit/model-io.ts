/**
 * What the auditor model is given (task text + untrusted data blocks) and what it returns
 * (structured output, validated here). The model's output is untrusted as well: it is parsed
 * with a strict schema, bounded, and only used for bookkeeping and the report. Which files
 * changed is never taken from the model; it comes from the tree check.
 */
import { z } from "zod";
import type { UntrustedItem } from "../roles/prompts.js";
import { cleanUntrusted, type SearchResult } from "./search-data.js";
import type { ShareCandidate } from "./share.js";
import { visibleText, type PageFacts, type SiteScan } from "./site-scan.js";
import type { FindingRecord, NewFinding, Priority } from "./store.js";

export const AUDIT_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings", "changes", "shareSentences", "injectionAttempts", "affiliationClaims"],
  properties: {
    findings: {
      type: "array",
      maxItems: 60,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "category", "priority", "title", "evidence", "pages", "fixable"],
        properties: {
          ref: { type: ["integer", "null"] },
          category: { type: "string", maxLength: 60 },
          priority: { type: "string", enum: ["P0", "P1", "P2", "P3"] },
          title: { type: "string", maxLength: 200 },
          detail: { type: "string", maxLength: 1500 },
          evidence: { type: "array", maxItems: 12, items: { type: "string", maxLength: 400 } },
          pages: { type: "array", maxItems: 30, items: { type: "string", maxLength: 300 } },
          fixable: { type: "boolean" },
        },
      },
    },
    changes: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["finding", "files", "summary"],
        properties: {
          finding: { type: "integer", minimum: 0 },
          files: { type: "array", maxItems: 30, items: { type: "string", maxLength: 300 } },
          summary: { type: "string", maxLength: 600 },
        },
      },
    },
    shareSentences: {
      type: "array",
      maxItems: 3,
      items: { type: "object", additionalProperties: false, required: ["page", "sentence"], properties: { page: { type: "string", maxLength: 300 }, sentence: { type: "string", maxLength: 300 } } },
    },
    injectionAttempts: { type: "array", maxItems: 20, items: { type: "string", maxLength: 300 } },
    /** The explicit affiliation judgement: changed text that states or implies a tie between the site and a covered company (empty: none). Non-empty = the change is rejected. */
    affiliationClaims: { type: "array", maxItems: 20, items: { type: "string", maxLength: 400 } },
  },
} as const;

const OutputSchema = z.object({
  findings: z
    .array(
      z.object({
        ref: z.number().int().nullable(),
        category: z.string().max(60),
        priority: z.enum(["P0", "P1", "P2", "P3"]),
        title: z.string().max(200),
        detail: z.string().max(1500).optional(),
        evidence: z.array(z.string().max(400)).max(12),
        pages: z.array(z.string().max(300)).max(30),
        fixable: z.boolean(),
      }),
    )
    .max(60),
  changes: z.array(z.object({ finding: z.number().int().min(0), files: z.array(z.string().max(300)).max(30), summary: z.string().max(600) })).max(10),
  shareSentences: z.array(z.object({ page: z.string().max(300), sentence: z.string().max(300) })).max(3),
  injectionAttempts: z.array(z.string().max(300)).max(20),
  // Required by AUDIT_OUTPUT_SCHEMA (the runtime enforces it for the real model); test fakes written before it parse as "none".
  affiliationClaims: z.array(z.string().max(400)).max(20).default([]),
});

export type AuditOutput = z.infer<typeof OutputSchema>;

export function parseAuditOutput(raw: unknown): { ok: true; value: AuditOutput } | { ok: false; error: string } {
  const r = OutputSchema.safeParse(raw);
  if (!r.success) return { ok: false, error: r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: true, value: r.data };
}

/** The model's sharing sentences, cleaned (one line each, bounded). Which pages count is decided by share.ts. */
export function shareSentences(out: AuditOutput | undefined): Array<{ page: string; sentence: string }> {
  return (out?.shareSentences ?? []).map((s) => ({ page: cleanUntrusted(s.page, 300), sentence: cleanUntrusted(s.sentence, 300) }));
}

/**
 * The model's findings as records to persist (bounded, cleaned). `changed` are the indexes it SAYS
 * it fixed; that claim only becomes "proposed" when the run really changed files (`filesChanged`,
 * from the tree check, never from the model). Otherwise such a finding is "suggested" (reported as
 * "öneri (değişiklik yapılmadı)").
 */
export function modelFindings(out: AuditOutput, known: readonly FindingRecord[], opts: { filesChanged: boolean }): { findings: NewFinding[]; refs: Array<number | null>; changed: Set<number> } {
  const changed = new Set(out.changes.map((c) => c.finding));
  const refs: Array<number | null> = [];
  const findings: NewFinding[] = [];
  out.findings.forEach((f, i) => {
    const ref = f.ref !== null && known.some((k) => k.id === f.ref) ? f.ref : null;
    refs.push(ref);
    findings.push({
      key: `model:${ref ?? `new-${i}`}:${cleanUntrusted(f.category, 40)}`,
      source: "model",
      category: cleanUntrusted(f.category, 60) || "other",
      priority: f.priority as Priority,
      title: cleanUntrusted(f.title, 200),
      detail: cleanUntrusted(f.detail ?? "", 1500),
      evidence: f.evidence.map((e) => cleanUntrusted(e, 400)),
      pages: f.pages.map((p) => cleanUntrusted(p, 300)),
      fixable: f.fixable,
      status: changed.has(i) ? (opts.filesChanged ? "proposed" : "suggested") : f.fixable ? "open" : f.category === "injection" ? "reported" : "routed_to_content",
    });
  });
  return { findings, refs, changed };
}

/** Pages shown to the model: both homes, the OpenAI hubs, pricing, the newest posts, a model, plus pages named by findings. */
export function samplePages(scan: SiteScan, findingPages: readonly string[], max = 14): PageFacts[] {
  const want = ["/", "/tr/", "/openai/", "/tr/openai/", "/pricing/", "/tr/pricing/", "/blog/", "/models/", "/compare/"];
  const posts = [...scan.pages.keys()].filter((p) => /^\/(?:tr\/)?blog\/[^/]+\/$/.test(p) && !p.includes("/page/")).slice(0, 2);
  const models = [...scan.pages.keys()].filter((p) => /^\/models\/[^/]+\/$/.test(p)).slice(0, 1);
  const ordered = [...want, ...posts, ...models, ...findingPages.filter((p) => p.startsWith("/"))];
  const out: PageFacts[] = [];
  for (const p of ordered) {
    const f = scan.pages.get(p);
    if (f && !out.includes(f)) out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

/** A compact, bounded text description of a page for the model (untrusted data). */
export function describePage(f: PageFacts, html: string | null): string {
  const main = html ? (/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? "") : "";
  const h2 = html ? [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => visibleText(m[1] ?? "")).slice(0, 12) : [];
  return [
    `path: ${f.path}`,
    `lang: ${f.lang}`,
    `title (${(f.title ?? "").length} chars): ${f.title}`,
    `description (${(f.description ?? "").length} chars): ${f.description}`,
    `canonical: ${f.canonical}`,
    `robots: ${f.robots}`,
    `hreflang: ${Object.entries(f.hreflang).map(([k, v]) => `${k}=${v}`).join(" ")}`,
    `h1: ${f.h1.join(" | ")}`,
    `h2: ${h2.join(" | ")}`,
    `words in main: ${f.words}`,
    `internal links (${f.internalLinks.length}): ${f.internalLinks.slice(0, 40).join(" ")}`,
    `external link hosts: ${f.externalLinkHosts.join(" ")}`,
    `JSON-LD types: ${f.jsonLdTypes.join(", ")} (${f.jsonLdValid}/${f.jsonLdBlocks} valid)`,
    `statements: independence=${f.independence} ai_disclosure=${f.aiDisclosure}`,
    `start of main text: ${visibleText(main).slice(0, 1200)}`,
  ].join("\n");
}

export interface AuditTaskInput {
  maxChanges: number;
  today: string;
  findings: readonly FindingRecord[];
  pages: Array<{ facts: PageFacts; html: string | null }>;
  search: SearchResult;
  /** The pages chosen for this week's share list (share.ts); the model writes one sentence each. */
  share: readonly ShareCandidate[];
  /** Gate failure of the previous round, when this is a repair round. */
  repair?: { failedStep: string; output: string; round: number };
  baseCommit: string;
}

export function buildAuditTask(input: AuditTaskInput): { task: string; data: UntrustedItem[] } {
  const lines = [
    `Weekly audit of Model Ledger, ${input.today}. Base commit ${input.baseCommit.slice(0, 12)}. MAX_CHANGES = ${input.maxChanges}.`,
    input.repair
      ? `REPAIR ROUND ${input.repair.round}: your previous change failed the code gate at "${input.repair.failedStep}". The gate output is in the data block "gate-failure". Your previous edits are still in the working tree. Fix the cause with the smallest possible edit, or revert your own edit for the finding that caused it. Then return the structured output again (same findings; changes = what the tree now contains).`
      : "Follow the steps in your instructions: review, choose at most MAX_CHANGES fixes in web/src, apply them, return the structured output.",
    "The deterministic findings, the sampled pages and the search data are in the data blocks below. Refer to a deterministic finding by its id in `ref`.",
    input.search.available ? "Search data is available (stored Search Console snapshots)." : `Search data is not available (${cleanUntrusted(input.search.reason, 200) || "no provider"}); audit without it.`,
    input.share.length
      ? `The data block "share-candidates" lists the ${input.share.length} page(s) chosen for this week's share list. Write exactly one Turkish sentence for each of them in shareSentences (use the page path as given). Do not propose other pages.`
      : "No page was chosen for this week's share list: return shareSentences as an empty list.",
  ];
  const data: UntrustedItem[] = [];
  data.push({
    source: "deterministic-findings",
    content: JSON.stringify(
      input.findings.map((f) => ({ id: f.id, source: f.source, category: f.category, priority: f.priority, title: f.title, evidence: f.evidence.slice(0, 6), pages: f.pages.slice(0, 12), fixable: f.fixable })),
      null,
      1,
    ),
  });
  for (const p of input.pages) data.push({ source: `rendered-page ${p.facts.path}`, content: describePage(p.facts, p.html) });
  if (input.share.length) data.push({ source: "share-candidates", content: JSON.stringify(input.share.map((c) => ({ page: c.page, title: c.title, lang: c.lang, reasons: c.reasons })), null, 1) });
  if (input.search.available) {
    const s = input.search;
    const window = { from: s.from, to: s.to, storedDays: s.days, note: "sums of the stored daily top lists; lower bounds" };
    if (s.target.length) data.push({ source: "search-console-target-query", content: JSON.stringify({ window, rows: s.target }) });
    if (s.pages.length) data.push({ source: "search-console-top-pages", content: JSON.stringify({ window, rows: s.pages.slice(0, 100) }) });
    if (s.topQueries.length) data.push({ source: "search-console-top-queries", content: JSON.stringify({ window, rows: s.topQueries.slice(0, 100) }) });
    const index = [...s.index].sort((a, b) => Number(a.verdict.toUpperCase() === "PASS") - Number(b.verdict.toUpperCase() === "PASS"));
    if (index.length) data.push({ source: "search-console-index-status", content: JSON.stringify(index.slice(0, 50)) });
  }
  if (input.repair) data.push({ source: "gate-failure", content: input.repair.output.slice(-6000) });
  return { task: lines.join("\n"), data };
}
