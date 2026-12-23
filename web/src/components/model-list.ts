/**
 * Pure helpers for model lists and model/company pages: ordering, price
 * ranges, the thin-page rule and length-bounded meta text. No React, no
 * server-only imports, so they are unit-testable and reusable (pricing page).
 */
import type { Model, ModelStatus } from "@/lib/content/schemas";

/** Status order in lists: what you can use today first, gone models last. */
export const STATUS_RANK: Record<ModelStatus, number> = {
  current: 0,
  announced: 1,
  deprecated: 2,
  retired: 3,
};

type Sortable = { status: ModelStatus; releaseDate?: string; name: string };

/**
 * Sorted copy: by status (current, announced, deprecated, retired), then
 * newest release first (models without a release date after dated ones),
 * then by name.
 */
export function sortModels<T extends Sortable>(models: readonly T[]): T[] {
  return [...models].sort((a, b) => {
    const s = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (s !== 0) return s;
    const da = a.releaseDate ? Date.parse(a.releaseDate) : null;
    const db = b.releaseDate ? Date.parse(b.releaseDate) : null;
    if (da !== db) {
      if (da === null) return 1;
      if (db === null) return -1;
      return db - da;
    }
    return a.name.localeCompare(b.name);
  });
}

/** Deprecated and retired models: the "earlier models" of a lineup. */
export function isEarlierModel(m: { status: ModelStatus }): boolean {
  return m.status === "deprecated" || m.status === "retired";
}

/** `sortModels` order, split into current/announced models and earlier (deprecated, retired) ones. */
export function splitModels<T extends Sortable>(models: readonly T[]): { current: T[]; earlier: T[] } {
  const sorted = sortModels(models);
  return { current: sorted.filter((m) => !isEarlierModel(m)), earlier: sorted.filter(isEarlierModel) };
}

/** The newest recorded price of a model: its current price, else its last price-history entry. */
export function lastRecordedPrice(m: Pick<Model, "pricing" | "priceHistory">): {
  inputPerMTok: number;
  outputPerMTok: number;
  date: string;
  historical: boolean;
} | null {
  if (m.pricing) {
    return { inputPerMTok: m.pricing.inputPerMTok, outputPerMTok: m.pricing.outputPerMTok, date: m.pricing.asOf, historical: false };
  }
  const last = m.priceHistory.at(-1);
  return last ? { inputPerMTok: last.inputPerMTok, outputPerMTok: last.outputPerMTok, date: last.date, historical: true } : null;
}

/** Min and max input price per 1M tokens over the priced models, or null when none is priced. */
export function inputPriceRange(
  models: readonly { pricing?: { inputPerMTok: number } }[],
): { min: number; max: number } | null {
  const prices = models.flatMap((m) => (m.pricing ? [m.pricing.inputPerMTok] : []));
  if (prices.length === 0) return null;
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/* -------------------------------------------------------------------------- */
/* Thin-page rule for model pages                                             */
/* -------------------------------------------------------------------------- */

export type ModelPageSignals = {
  hasPricing: boolean;
  hasReleaseDate: boolean;
  hasContextWindow: boolean;
  /** A retirement (or scheduled shutdown) date is recorded. */
  hasRetirementDate: boolean;
  priceHistoryEntries: number;
  /** Posts in the page's language that mention the model. */
  articles: number;
  /** Registered comparisons involving the model. */
  comparisons: number;
};

export type ModelPageAssessment = {
  /** Recorded data points beyond the always-present ones (0 to 4). */
  facts: number;
  /** Editorial pieces about the model (articles + comparisons). */
  editorial: number;
  thin: boolean;
};

/** Minimum number of data points that makes a model page worth a visit without any editorial. */
export const MIN_FACTS_WITHOUT_EDITORIAL = 3;

/**
 * Every model page always renders: the localized summary, the spec list
 * (company, status and modalities are required fields), a pricing section
 * (the price or an explicit "not recorded" statement), the company link and
 * the sibling models. On top of that a page is *thin* when nothing editorial
 * covers the model (no article in the page's language, no comparison) and it
 * records fewer than three of: price, release date, context window,
 * retirement date, price history. Thin pages show a coverage note saying so;
 * the list of thin pages is the content backlog.
 *
 * Retired and deprecated models carry a sourced `priceHistory` instead of a
 * `pricing`, so that history is substantive on its own: a model with at least
 * one sourced price entry and any lifecycle date (release or retirement) is
 * never thin, even when its context window is unknown.
 */
export function assessModelPage(s: ModelPageSignals): ModelPageAssessment {
  const hasHistory = s.priceHistoryEntries > 0;
  const facts =
    Number(s.hasPricing) +
    Number(s.hasReleaseDate) +
    Number(s.hasContextWindow) +
    Number(s.hasRetirementDate) +
    Number(hasHistory);
  const editorial = s.articles + s.comparisons;
  const datedHistory = hasHistory && (s.hasReleaseDate || s.hasRetirementDate);
  return { facts, editorial, thin: editorial === 0 && !datedHistory && facts < MIN_FACTS_WITHOUT_EDITORIAL };
}

/* -------------------------------------------------------------------------- */
/* Meta text                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Longest title budget before the " | Model Ledger" suffix (15 characters)
 * that `buildMetadata` adds, so the full title stays at or under 60.
 */
export const TITLE_MAX = 45;
export const DESCRIPTION_MAX = 160;

/** First candidate that fits `max` characters; the last candidate otherwise. */
export function pickTitle(candidates: readonly string[], max = TITLE_MAX): string {
  if (candidates.length === 0) throw new Error("pickTitle: no candidates");
  return candidates.find((c) => c.length <= max) ?? candidates[candidates.length - 1];
}

/**
 * Joins sentences with spaces: the first always, each later one only if the
 * total still fits `max`. Empty parts are skipped. Order is priority.
 */
export function fitSentences(parts: readonly (string | null | undefined | false)[], max = DESCRIPTION_MAX): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    const next = out ? `${out} ${part}` : part;
    if (!out || next.length <= max) out = next;
  }
  return out;
}

/** Release timeline entries: tracked models with a release date, newest first. */
export function releaseTimeline(models: readonly Model[]): Model[] {
  return models
    .filter((m) => m.releaseDate)
    .sort((a, b) => Date.parse(b.releaseDate!) - Date.parse(a.releaseDate!) || a.name.localeCompare(b.name));
}

/** Every recorded price change of the company's models, newest first. */
export function priceChanges(models: readonly Model[]) {
  return models
    .flatMap((m) => m.priceHistory.map((h) => ({ model: m, ...h })))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || a.model.name.localeCompare(b.model.name));
}

