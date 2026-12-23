/**
 * The JSX a post body may contain: the site's allowlist (web/src/lib/content/mdx-safety.ts, which
 * spreads the figure components of web/src/lib/content/figures/spec.ts). Kept as a copy because the
 * agent does not import web code; test/mdx-allowlist.test.ts fails when the two drift.
 *
 * The site's gate is the authority on what compiles; the screen uses this list to refuse any other
 * element a writer run adds (an injected component name never reaches the verifier).
 */
export const FIGURE_COMPONENTS = [
  "PriceBars",
  "PriceHistory",
  "PriceRanges",
  "ContextScale",
  "ReleaseTimeline",
  "LifespanBars",
  "ModalityMatrix",
  "BarChart",
  "RangeChart",
  "LineChart",
] as const;

export const ALLOWED_MDX_COMPONENTS = ["KeyTakeaways", "DataTable", "Callout", ...FIGURE_COMPONENTS] as const;

export const ALLOWED_MDX_INTRINSIC_ELEMENTS = ["abbr", "br", "kbd", "mark", "small", "sub", "sup"] as const;

const ALLOWED = new Set<string>([...ALLOWED_MDX_COMPONENTS, ...ALLOWED_MDX_INTRINSIC_ELEMENTS]);

export const isAllowedJsx = (name: string): boolean => ALLOWED.has(name);
