/**
 * The writer's structured report: the schema it must answer with and a defensive parser.
 * The report is never trusted: it is used for bookkeeping (abandon reasons, entity changes in
 * the daily report) and handed to the verifier as untrusted data to re-check.
 */

export const WRITER_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["written", "abandoned"] },
    abandonReason: { type: "string" },
    files: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, change: { type: "string", enum: ["created", "updated"] } },
        required: ["path", "change"],
        additionalProperties: false,
      },
    },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: { url: { type: "string" }, title: { type: "string" }, retrievedAt: { type: "string" }, usedFor: { type: "string" } },
        required: ["url", "retrievedAt", "usedFor"],
        additionalProperties: false,
      },
    },
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          files: { type: "array", items: { type: "string" } },
          sourceUrl: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["claim", "sourceUrl", "evidence"],
        additionalProperties: false,
      },
    },
    entityChanges: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, field: { type: "string" }, before: { type: "string" }, after: { type: "string" }, sourceUrl: { type: "string" } },
        required: ["path", "field", "before", "after"],
        additionalProperties: false,
      },
    },
    doubts: { type: "array", items: { type: "string" } },
    injectionNotices: { type: "array", items: { type: "string" } },
  },
  required: ["status", "files", "sources", "claims", "entityChanges", "doubts", "injectionNotices"],
  additionalProperties: false,
} as const;

export interface WriterReport {
  status: "written" | "abandoned";
  abandonReason: string | null;
  files: Array<{ path: string; change: string }>;
  sources: Array<{ url: string; title: string | null; retrievedAt: string; usedFor: string }>;
  claims: Array<{ claim: string; files: string[]; sourceUrl: string; evidence: string }>;
  entityChanges: Array<{ path: string; field: string; before: string; after: string; sourceUrl: string | null }>;
  doubts: string[];
  injectionNotices: string[];
}

const CAP = { items: 300, text: 2_000 };
const s = (v: unknown, max = CAP.text): string => (typeof v === "string" ? v.slice(0, max) : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, CAP.items) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, CAP.text));

/** Parses the writer's structured output; null when absent or not the expected shape. Never trusted for anything but bookkeeping and as data for the verifier. */
export function parseWriterReport(v: unknown): WriterReport | null {
  const o = obj(v);
  if (o.status !== "written" && o.status !== "abandoned") return null;
  return {
    status: o.status,
    abandonReason: s(o.abandonReason) || null,
    files: arr(o.files).map((f) => ({ path: s(obj(f).path, 300), change: s(obj(f).change, 20) })),
    sources: arr(o.sources).map((x) => {
      const e = obj(x);
      return { url: s(e.url, 500), title: s(e.title, 300) || null, retrievedAt: s(e.retrievedAt, 40), usedFor: s(e.usedFor, 500) };
    }),
    claims: arr(o.claims).map((x) => {
      const e = obj(x);
      return { claim: s(e.claim, 600), files: strs(e.files), sourceUrl: s(e.sourceUrl, 500), evidence: s(e.evidence, 1_000) };
    }),
    entityChanges: arr(o.entityChanges).map((x) => {
      const e = obj(x);
      return { path: s(e.path, 300), field: s(e.field, 200), before: s(e.before, 500), after: s(e.after, 500), sourceUrl: s(e.sourceUrl, 500) || null };
    }),
    doubts: strs(o.doubts),
    injectionNotices: strs(o.injectionNotices),
  };
}
