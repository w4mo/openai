/**
 * Length fitting for generated meta text. Generated titles and descriptions
 * interpolate entity names of any length, so each is written as an ordered
 * list of variants (most informative first) and the first one that fits is
 * used. The limits match `scripts/check-html.mjs`: `<title>` at most 60
 * characters, meta description 120-160.
 */

export const META_TITLE_MAX = 60;
export const META_DESCRIPTION_MIN = 120;
export const META_DESCRIPTION_MAX = 160;

/** First candidate of at most `max` characters; the shortest one when none fits. */
export function firstWithin(candidates: readonly string[], max: number): string {
  if (candidates.length === 0) throw new Error("firstWithin: no candidates");
  return candidates.find((c) => c.length <= max) ?? [...candidates].sort((a, b) => a.length - b.length)[0];
}

/**
 * First candidate whose length is within `[min, max]`. When none is, the
 * longest one that is still at most `max` (too short beats truncated), else
 * the shortest.
 */
export function firstInRange(candidates: readonly string[], min: number, max: number): string {
  if (candidates.length === 0) throw new Error("firstInRange: no candidates");
  const inRange = candidates.find((c) => c.length >= min && c.length <= max);
  if (inRange) return inRange;
  const under = candidates.filter((c) => c.length <= max).sort((a, b) => b.length - a.length);
  return under[0] ?? firstWithin(candidates, max);
}
