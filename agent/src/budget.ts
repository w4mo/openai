/**
 * Budget arithmetic. Money is kept in integer micro-dollars (1e-6 USD) everywhere it
 * is stored or summed, so totals are exact and identical in both stores.
 *
 * Three layers:
 * 1. Per run: the SDK stops the run at maxBudgetUsd (set below the reservation to
 *    leave headroom, since the SDK's estimate can pass it).
 * 2. Daily: a run reserves its full per-run cap before it starts; it is refused if
 *    spent + reserved + cap would pass the daily cap. Roles marked dailyCapExempt
 *    (the scout) skip this check but still count toward the totals.
 * 3. Monthly: same check for every role; a refusal also halts the whole system.
 * Reservation and settlement are single transactions in the store, so concurrent
 * runs cannot overshoot the caps between check and spend.
 */

export type Micros = number;

export const toMicros = (usd: number): Micros => Math.round(usd * 1_000_000);

/**
 * The amount a settlement books: a non-negative safe integer. Anything else (NaN,
 * infinite, negative, fractional, absurdly large) is not a cost anyone can trust, so the
 * full reservation is charged instead. Both stores apply it, so a hostile or broken cost
 * can never poison the totals or make a settlement fail.
 */
export function settleAmount(costMicros: unknown, reservedMicros: Micros): Micros {
  if (typeof costMicros !== "number" || !Number.isSafeInteger(costMicros) || costMicros < 0) return reservedMicros;
  return costMicros;
}
export const toUsd = (micros: Micros): number => micros / 1_000_000;
export const formatUsd = (micros: Micros): string => `$${toUsd(micros).toFixed(4)}`;

/**
 * Per-model list prices in USD per million tokens: base input, 5-minute cache write,
 * 1-hour cache write, cache read (hits and refreshes) and output. The most specific (longest)
 * match wins; see priceFor.
 *
 * Source: Anthropic, "Pricing", https://platform.claude.com/docs/en/about-claude/pricing
 * (model pricing table), retrieved 2026-12-22. Claude Haiku 5.5 has two rows (prompts up to
 * and over 100,000 tokens); the table holds the lower one, because this table only decides
 * whether a reported cost is implausibly LOW, and the lower estimate makes that verdict more
 * conservative (it never pushes a plausible SDK figure aside). Batch, fast mode, data
 * residency and web search charges are not modelled: they only raise the real cost.
 */
export interface ModelPrice {
  match: RegExp;
  inputPerMTok: number;
  cacheWrite5mPerMTok: number;
  cacheWrite1hPerMTok: number;
  cacheReadPerMTok: number;
  outputPerMTok: number;
}

const price = (match: RegExp, input: number, write5m: number, write1h: number, read: number, output: number): ModelPrice => ({
  match,
  inputPerMTok: input,
  cacheWrite5mPerMTok: write5m,
  cacheWrite1hPerMTok: write1h,
  cacheReadPerMTok: read,
  outputPerMTok: output,
});

export const PRICING_SOURCE = { url: "https://platform.claude.com/docs/en/about-claude/pricing", retrieved: "2026-12-22" } as const;

export const MODEL_PRICES: readonly ModelPrice[] = [
  price(/(?:fable|mythos)-5-2(?!\d)/i, 8, 10, 16, 0.2, 40),
  price(/(?:fable|mythos)-5-1(?!\d)/i, 10, 12.5, 20, 0.25, 50),
  price(/fable-5|mythos-5/i, 10, 12.5, 20, 1, 50),
  price(/opus-5-[56](?!\d)/i, 4, 5, 8, 0.2, 20),
  price(/opus-5|opus-4-[5-9](?!\d)/i, 5, 6.25, 10, 0.5, 25),
  price(/opus-4|opus-3/i, 15, 18.75, 30, 1.5, 75),
  price(/sonnet-5-[56](?!\d)/i, 2, 2.5, 4, 0.1, 10),
  price(/sonnet-5/i, 2, 2.5, 4, 0.2, 10),
  price(/sonnet/i, 3, 3.75, 6, 0.3, 15),
  price(/haiku-5-5(?!\d)/i, 0.1, 0.125, 0.2, 0.01, 0.5),
  price(/haiku/i, 1, 1.25, 2, 0.1, 5),
];
/** An unknown model is priced like Claude Opus 5 (5 / 25): high, so a near-zero report is still caught. */
const FALLBACK_PRICE = price(/.*/, 5, 6.25, 10, 0.5, 25);

/**
 * The row whose pattern matches the LONGEST part of the id wins (ties: the earlier row), so a
 * version-specific row beats its family row whatever the table order. A minor version is never
 * followed by a digit, so a date suffix is not read as one ("claude-fable-5-20260301" is Fable 5,
 * not 5.2).
 */
export function priceFor(model: string): ModelPrice {
  let best: ModelPrice | null = null;
  let bestLen = 0;
  for (const row of MODEL_PRICES) {
    const m = row.match.exec(model);
    if (m && m[0].length > bestLen) {
      best = row;
      bestLen = m[0].length;
    }
  }
  return best ?? FALLBACK_PRICE;
}

/**
 * A reported cost below this fraction of the token-based estimate is not believed. The
 * substitution exists for missing, zero or broken cost figures, not to second-guess the
 * SDK: the estimate uses list prices and the run's actual token counts (per model, cache
 * reads and writes included), so a genuine SDK figure lands near 1.0x of it. Only a report
 * below a quarter of it is replaced.
 */
export const IMPLAUSIBLY_LOW_FRACTION = 0.25;

type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; byModel?: ReadonlyArray<{ model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; cacheWrite1hTokens?: number }> };

const n = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

function costAt(p: ModelPrice, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; cacheWrite1hTokens?: number }): number {
  const w1h = Math.min(n(u.cacheWrite1hTokens), n(u.cacheCreationTokens));
  const w5m = n(u.cacheCreationTokens) - w1h;
  return (n(u.inputTokens) * p.inputPerMTok + w5m * p.cacheWrite5mPerMTok + w1h * p.cacheWrite1hPerMTok + n(u.cacheReadTokens) * p.cacheReadPerMTok + n(u.outputTokens) * p.outputPerMTok) / 1_000_000;
}

/**
 * List-price cost of a run's tokens. With a per-model breakdown each model's tokens are
 * priced at its own rates (a writer run on Opus also uses a small model for WebFetch);
 * without one, every token is priced at the role's model.
 */
export function estimateCostUsd(model: string, usage: Usage): number {
  if (usage.byModel && usage.byModel.length > 0) return usage.byModel.reduce((sum, m) => sum + costAt(priceFor(m.model), m), 0);
  return costAt(priceFor(model), usage);
}

/**
 * The cost a run is charged, in micros. Unknown or invalid (null, NaN, infinite, negative)
 * means the full reservation; a cost below IMPLAUSIBLY_LOW_FRACTION of the token-based
 * estimate (e.g. zero after a crash while tokens were used) is replaced by the estimate.
 * Anything else is the SDK's figure, as reported.
 */
export function chargeableMicros(reportedUsd: number | null, reservedMicros: Micros, model: string, usage: Usage): { micros: Micros; basis: "reported" | "reservation" | "estimate"; estimateUsd: number } {
  const estimate = estimateCostUsd(model, usage);
  if (reportedUsd === null || typeof reportedUsd !== "number" || !Number.isFinite(reportedUsd) || reportedUsd < 0) return { micros: reservedMicros, basis: "reservation", estimateUsd: estimate };
  if (estimate > 0 && reportedUsd < estimate * IMPLAUSIBLY_LOW_FRACTION) return { micros: toMicros(estimate), basis: "estimate", estimateUsd: estimate };
  const micros = toMicros(reportedUsd) || 0; // never -0
  return Number.isSafeInteger(micros) ? { micros, basis: "reported", estimateUsd: estimate } : { micros: reservedMicros, basis: "reservation", estimateUsd: estimate };
}

/** Fraction of the reservation handed to the SDK as maxBudgetUsd. */
export const SDK_BUDGET_HEADROOM = 0.8;

export interface BudgetPeriods {
  /** e.g. "2026-12-22" in the configured time zone */
  day: string;
  /** e.g. "2026-12" */
  month: string;
}

export function periodsFor(now: Date, timeZone: string): BudgetPeriods {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return { day, month: day.slice(0, 7) };
}

export interface BudgetCaps {
  dailyMicros: Micros;
  monthlyMicros: Micros;
}

export interface PeriodTotals {
  spentMicros: Micros;
  reservedMicros: Micros;
}

export type ReservationDecision = { ok: true } | { ok: false; reason: "daily_cap" | "monthly_cap" };

/** Pure check used inside the stores' reservation transaction. */
export function decideReservation(
  amount: Micros,
  day: PeriodTotals,
  month: PeriodTotals,
  caps: BudgetCaps,
  dailyCapExempt: boolean,
): ReservationDecision {
  if (month.spentMicros + month.reservedMicros + amount > caps.monthlyMicros) return { ok: false, reason: "monthly_cap" };
  if (!dailyCapExempt && day.spentMicros + day.reservedMicros + amount > caps.dailyMicros) {
    return { ok: false, reason: "daily_cap" };
  }
  return { ok: true };
}
