/**
 * Automatic entity links in article bodies. Pure (no Node or server-only
 * imports); runs as a rehype plugin in the MDX pipeline (`compileMdx`) and in
 * `listInternalLinks`, so what is counted is what is rendered.
 *
 * Rules:
 * - Candidates: every registered company and model whose page is indexable in
 *   the post's language (never a thin/noindex page, never the post itself).
 *   The entity's `name` is matched for all of them; its `aliases` only when
 *   the post lists the entity in its `companies`/`models` frontmatter.
 * - Matching is exact and case-sensitive, on whole words: the characters
 *   around a match must not be letters, digits or `_`, nor `.`/`-` glued to
 *   one ("GPT-6" does not match inside "GPT-6.3" or "GPT-6-mini"). An
 *   apostrophe ends a word, so "OpenAI'ın" and "OpenAI's" link "OpenAI" only.
 * - Longest match wins at a position ("GPT-6.3 Astra" before "GPT-6.3"); a
 *   longer match is consumed even when its entity was already linked, so a
 *   shorter name inside it is never linked.
 * - First mention only, at most one automatic link per entity per post; an
 *   entity the author already linked by hand gets no automatic link.
 * - Never inside headings, links, code, keyboard/abbr/sub/sup text, table
 *   header cells, footnotes (the post's source notes), or the KeyTakeaways and
 *   DataTable components. The summary box and source list are rendered
 *   outside the body, so they are never linked either.
 */

export interface LinkableEntity {
  /** `company:{id}` or `model:{id}`. */
  key: string;
  name: string;
  aliases: readonly string[];
  /** Target page in the post's language (root-relative, trailing slash). */
  href: string;
}

export interface EntityLinkOptions {
  entities: readonly LinkableEntity[];
  /** Keys of the entities in the post's frontmatter (their aliases are matched too). */
  frontmatter: ReadonlySet<string>;
  /** The post's own URL; never linked. */
  selfPath?: string;
}

/** Marker attribute on generated links (`data-entity-link="company:openai"`). */
export const ENTITY_LINK_ATTRIBUTE = "data-entity-link";

interface Matcher {
  surface: string;
  key: string;
  href: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Surface strings to match; a surface claimed by two entities is ambiguous and dropped. */
export function buildMatchers(options: EntityLinkOptions): Matcher[] {
  const bySurface = new Map<string, Matcher | null>();
  for (const e of options.entities) {
    if (options.selfPath && e.href === options.selfPath) continue;
    const surfaces = [e.name, ...(options.frontmatter.has(e.key) ? e.aliases : [])];
    for (const raw of surfaces) {
      const surface = raw.trim();
      if (!surface) continue;
      const prev = bySurface.get(surface);
      if (prev === undefined) bySurface.set(surface, { surface, key: e.key, href: e.href });
      else if (prev && prev.key !== e.key) bySurface.set(surface, null);
    }
  }
  return [...bySurface.values()].filter((m): m is Matcher => m !== null);
}

const WORD = "[\\p{L}\\p{N}\\p{M}_]";
const PATTERNS = new Map<string, RegExp>();

/**
 * One regex for all surfaces: longest first, whole words only (see module comment). The start
 * condition (no word character, nor a word character and "." or "-", before the surface) is checked
 * by `startsWord` on each match instead of a lookbehind in the regex: a lookbehind evaluated at every
 * position of every text node was the entity linker's hot spot. It depends on the position only, so
 * skipping a match whose start fails and searching on from the next character finds exactly what the
 * lookbehind regex finds.
 */
export function buildPattern(matchers: readonly Matcher[]): RegExp | null {
  if (matchers.length === 0) return null;
  const alternatives = [...matchers]
    .map((m) => m.surface)
    .sort((a, b) => b.length - a.length || a.localeCompare(b))
    .map(escapeRegExp);
  const source = `(?:${alternatives.join("|")})(?!${WORD}|[.\\-]${WORD})`;
  // Posts with the same linkable surfaces share one compiled regex (callers reset lastIndex before use).
  let re = PATTERNS.get(source);
  if (!re) {
    re = new RegExp(source, "gu");
    PATTERNS.set(source, re);
  }
  return re;
}

const NOT_WORD_START = new RegExp(`(?:${WORD}|${WORD}[.\\-])$`, "u");
/** Whether a surface may start at `index` (the former lookbehind `(?<!W|W[.-])`). */
const startsWord = (text: string, index: number) => !NOT_WORD_START.test(text.slice(Math.max(0, index - 3), index));

export interface TextMatch {
  start: number;
  end: number;
  key: string;
  href: string;
}

/**
 * Surfaces by their first character, each list in the regex's alternative order (longest first,
 * then localeCompare): built once per matcher list.
 */
const firstIndexes = new WeakMap<readonly Matcher[], Map<string, Matcher[]>>();
function firstIndex(matchers: readonly Matcher[]): Map<string, Matcher[]> {
  let index = firstIndexes.get(matchers);
  if (!index) {
    index = new Map();
    const sorted = [...matchers].sort((a, b) => b.surface.length - a.surface.length || a.surface.localeCompare(b.surface));
    for (const m of sorted) {
      const list = index.get(m.surface[0]!) ?? [];
      list.push(m);
      index.set(m.surface[0]!, list);
    }
    firstIndexes.set(matchers, index);
  }
  return index;
}

const NOT_WORD_END = new RegExp(`^(?:${WORD}|[.\\-]${WORD})`, "u");

/**
 * Matches in `text` for entities not yet `linked`; adds each matched key to
 * `linked` (first mention only). Pure apart from that set.
 *
 * Finds exactly what `pattern` (buildPattern) with the start condition finds: the leftmost position
 * where a surface starts a word, the first surface in alternative order that fits there and ends a
 * word, then on from the end of the match. Done as a scan over the text with a first-character index
 * instead of the regex: a regex with a few hundred alternatives tried at every position of every text
 * node was the entity linker's hot spot.
 */
export function findEntityMatches(text: string, matchers: readonly Matcher[], linked: Set<string>, pattern = buildPattern(matchers)): TextMatch[] {
  if (!pattern) return [];
  const byFirst = firstIndex(matchers);
  const out: TextMatch[] = [];
  for (let i = 0; i < text.length; i++) {
    const candidates = byFirst.get(text[i]!);
    if (!candidates || !startsWord(text, i)) continue;
    const matcher = candidates.find((m) => text.startsWith(m.surface, i) && !NOT_WORD_END.test(text.slice(i + m.surface.length, i + m.surface.length + 3)));
    if (!matcher) continue;
    const end = i + matcher.surface.length;
    if (!linked.has(matcher.key)) {
      linked.add(matcher.key);
      out.push({ start: i, end, key: matcher.key, href: matcher.href });
    }
    i = end - 1; // the search goes on from the end of the match
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* rehype plugin                                                               */
/* -------------------------------------------------------------------------- */

interface HastNode {
  type: string;
  tagName?: string;
  name?: string | null;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** HTML elements whose text is never linked. */
const SKIP_TAGS = new Set(["a", "h1", "h2", "h3", "h4", "h5", "h6", "code", "pre", "kbd", "samp", "th", "abbr", "sub", "sup", "script", "style", "button"]);
/** MDX components (and JSX-written elements) whose content is never linked. */
const SKIP_COMPONENTS = new Set(["KeyTakeaways", "DataTable", ...SKIP_TAGS]);

function isSkipped(node: HastNode): boolean {
  if (node.type === "element") {
    if (SKIP_TAGS.has(node.tagName ?? "")) return true;
    // GFM footnotes: <section data-footnotes class="footnotes">.
    const p = node.properties ?? {};
    if (node.tagName === "section" && (p.dataFootnotes !== undefined || (Array.isArray(p.className) && p.className.includes("footnotes")))) return true;
    return false;
  }
  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") return SKIP_COMPONENTS.has(node.name ?? "");
  return false;
}

function hrefsIn(node: HastNode, acc: Set<string>) {
  if (node.type === "element" && node.tagName === "a" && typeof node.properties?.href === "string") {
    acc.add(node.properties.href.split("#")[0]);
  }
  node.children?.forEach((c) => hrefsIn(c, acc));
}

/**
 * Applies the rules to a hast tree in place. Returns the keys it linked, in
 * document order.
 */
export function linkEntitiesInTree(tree: HastNode, options: EntityLinkOptions): string[] {
  const matchers = buildMatchers(options);
  const pattern = buildPattern(matchers);
  if (!pattern) return [];
  const linked = new Set<string>();
  const manual = new Set<string>();
  hrefsIn(tree, manual);
  for (const m of matchers) if (manual.has(m.href)) linked.add(m.key);
  const order: string[] = [];

  const visit = (node: HastNode) => {
    if (!node.children || isSkipped(node)) return;
    const next: HastNode[] = [];
    for (const child of node.children) {
      if (child.type !== "text" || !child.value) {
        visit(child);
        next.push(child);
        continue;
      }
      const matches = findEntityMatches(child.value, matchers, linked, pattern);
      if (matches.length === 0) {
        next.push(child);
        continue;
      }
      let at = 0;
      for (const m of matches) {
        if (m.start > at) next.push({ type: "text", value: child.value.slice(at, m.start) });
        next.push({
          type: "element",
          tagName: "a",
          properties: { href: m.href, dataEntityLink: m.key },
          children: [{ type: "text", value: child.value.slice(m.start, m.end) }],
        });
        order.push(m.key);
        at = m.end;
      }
      if (at < child.value.length) next.push({ type: "text", value: child.value.slice(at) });
    }
    node.children = next;
  };
  visit(tree);
  return order;
}

/** The rehype plugin: `rehypePlugins: [[rehypeEntityLinks, options]]`. No options, no links. */
export function rehypeEntityLinks(options?: EntityLinkOptions) {
  return (tree: HastNode) => {
    if (options) linkEntitiesInTree(tree, options);
  };
}
