/**
 * `output: "export"` refuses a dynamic route whose `generateStaticParams`
 * returns `[]` (Next 16: "at least one route must be generated"). An empty
 * list is legitimate here (e.g. no comparisons registered yet, or no Turkish
 * posts), so such routes emit one placeholder param instead. Its slug can never
 * be a real one (real slugs are kebab-case), the view calls `notFound()` for
 * it, and `scripts/prune-placeholders.mjs` (npm `postbuild`) deletes its output.
 */
export const PLACEHOLDER_PARAM = "__none__";

export function staticParams<K extends string>(key: K, values: string[]): Record<K, string>[] {
  const list = values.length > 0 ? values : [PLACEHOLDER_PARAM];
  return list.map((value) => ({ [key]: value }) as Record<K, string>);
}
