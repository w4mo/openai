import type { PostType } from "../schemas";

/**
 * Every threshold of the content quality gate lives here (and only here).
 * Override per run with `runQualityGate(snapshot, { config: { ... } })`.
 *
 * Each number has a reason, noted next to it. When you tune one, keep the
 * reason true: the gate encodes what Google's guidance on scaled/AI content
 * and the site's own Methodology promises require, not style preferences.
 */
export interface QualityConfig {
  words: {
    /** Minimum body words per post type (thin content: Google "little effort, originality or added value"). */
    min: Record<PostType, number>;
    /** Turkish is agglutinative and needs fewer words for the same content; min is multiplied by this. */
    langFactor: Record<"en" | "tr", number>;
    /** Above this: warning (probably padded). */
    warnMax: number;
    /** Above this: error (runaway output). */
    hardMax: number;
  };
  structure: {
    minH2: number;
    /** Lead paragraph (before the first heading): outside this word range is a warning. */
    minLeadWords: number;
    maxLeadWords: number;
  };
  originality: {
    tableMinDataRows: number;
    tableMinColumns: number;
    timelineMinItems: number;
  };
  sourcing: {
    /** retrievedAt older than updatedAt by more than this many days: warning. */
    maxRetrievalAgeDays: number;
    /** Pricing `asOf` older than this many days (vs now): warning. */
    stalePricingDays: number;
    /** Allowed absolute difference when comparing a body price with entity data (USD). */
    priceTolerance: number;
  };
  tells: {
    /** Error when (tells per 1,000 words) >= this and at least minCountForError tells exist. */
    errorPerThousandWords: number;
    minCountForError: number;
    /** Bold spans: warning above max(boldMinSpans, words * boldSpansPerWord) spans. */
    boldMinSpans: number;
    boldSpansPerWord: number;
    exclamationsAllowed: number;
  };
  language: {
    /** Body: error when the other language reaches this share of function words AND beats the declared one by dominanceFactor. */
    minForeignShare: number;
    /** Other-language share must exceed declared share times this factor. */
    dominanceFactor: number;
    /** Translation pairs: h2 count may differ by max(min, round(fraction * larger)). */
    sectionTolerance: { min: number; fraction: number };
  };
  duplication: {
    shingleSize: number;
    /** Jaccard similarity of word shingles at or above which two posts are near-duplicates (error). */
    nearDuplicateJaccard: number;
    /** Lower similarity that still deserves a warning. */
    similarWarnJaccard: number;
    titleSimilarityWarn: number;
    /** Same primary company + type + title similarity >= titleCompanySimilarity within this many days: warning. */
    cannibalDays: number;
    titleCompanySimilarity: number;
  };
  metadata: {
    titleMin: number;
    /** Title above this needs a seoTitle (error). The site appends " | Model Ledger" only when the result fits 60. */
    titleSeoRequired: number;
    /** Description: error outside [descriptionErrorMin, descriptionMax]; warning below descriptionIdealMin. */
    descriptionErrorMin: number;
    descriptionIdealMin: number;
    descriptionMax: number;
    slugMax: number;
    slugMinSharedWithTitle: number;
    summaryItemMin: number;
    summaryItemWarnMax: number;
  };
  links: {
    /** Minimum distinct internal pages a post links to (manual + automatic entity links, `listInternalLinks`). */
    minInternal: number;
    severity: "warning" | "error";
  };
  hubs: {
    /**
     * Minimum body words of a company hub overview (English; Turkish uses `words.langFactor`).
     * Lower than an article's: the page around it already carries the models table,
     * timeline and article list, but an overview shorter than this answers nothing.
     */
    minWords: number;
  };
}

export const DEFAULT_QUALITY_CONFIG: QualityConfig = {
  words: {
    // 500 is the floor for analysis/comparison/explainer/guide. Benchmarks and timelines are denser
    // (tables/lists carry the content), so 350.
    min: { analysis: 500, comparison: 500, explainer: 500, guide: 500, benchmark: 350, timeline: 350 },
    langFactor: { en: 1, tr: 0.85 },
    warnMax: 2800,
    hardMax: 4000,
  },
  structure: { minH2: 2, minLeadWords: 15, maxLeadWords: 120 },
  originality: { tableMinDataRows: 3, tableMinColumns: 3, timelineMinItems: 3 },
  sourcing: { maxRetrievalAgeDays: 30, stalePricingDays: 45, priceTolerance: 0.0005 },
  tells: {
    errorPerThousandWords: 5,
    minCountForError: 3,
    boldMinSpans: 15,
    boldSpansPerWord: 1 / 60,
    exclamationsAllowed: 0,
  },
  language: {
    minForeignShare: 0.08,
    dominanceFactor: 1.5,
    sectionTolerance: { min: 1, fraction: 0.25 },
  },
  duplication: {
    shingleSize: 5,
    nearDuplicateJaccard: 0.5,
    similarWarnJaccard: 0.3,
    titleSimilarityWarn: 0.8,
    cannibalDays: 14,
    titleCompanySimilarity: 0.5,
  },
  metadata: {
    titleMin: 20,
    titleSeoRequired: 60,
    descriptionErrorMin: 110,
    descriptionIdealMin: 120,
    descriptionMax: 160,
    slugMax: 75,
    slugMinSharedWithTitle: 2,
    summaryItemMin: 15,
    summaryItemWarnMax: 200,
  },
  links: { minInternal: 2, severity: "error" },
  hubs: { minWords: 300 },
};

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

export function mergeConfig(base: QualityConfig, override?: DeepPartial<QualityConfig>): QualityConfig {
  if (!override) return base;
  const merge = (a: unknown, b: unknown): unknown => {
    if (b === undefined) return a;
    if (a && typeof a === "object" && !Array.isArray(a) && b && typeof b === "object") {
      const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
      for (const [k, v] of Object.entries(b)) out[k] = merge((a as Record<string, unknown>)[k], v);
      return out;
    }
    return b;
  };
  return merge(base, override) as QualityConfig;
}
