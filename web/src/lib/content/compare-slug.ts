/**
 * Canonical comparison slug for a pair of entity slugs: the two slugs sorted
 * (plain code-unit order) and joined with `-vs-`. Both `a`/`b` orders give the
 * same result, so `a-vs-b` and `b-vs-a` can never both exist.
 *
 * Pure (no Node or server-only imports): shared by the content layer and `lib/routes`.
 */
export function comparisonSlug(a: string, b: string): string {
  const [first, second] = a <= b ? [a, b] : [b, a];
  return `${first}-vs-${second}`;
}
