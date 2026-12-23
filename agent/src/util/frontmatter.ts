/**
 * Frontmatter exactly as the site reads it: web/src/lib/content/frontmatter.ts parses the
 * `---` block with the `yaml` package (YAML 1.2 core schema, unique keys, strict, warnings
 * are errors, no aliases). Safety checks on the agent side must see the same values the site
 * will render ("draft: True" is true; a block scalar `>-` is its folded text), so they use
 * this parser with the same options, never a hand-rolled subset.
 */
import { parseDocument } from "yaml";

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export interface ParsedFrontmatter {
  /** The parsed YAML value (usually an object). */
  data: unknown;
  /** The MDX body after the closing `---`. */
  body: string;
}

/** Splits and parses frontmatter like the site; throws on what the site would refuse. */
export function splitFrontmatter(source: string): ParsedFrontmatter {
  const text = source.replace(/^\uFEFF/, "");
  const match = FRONTMATTER.exec(text);
  if (!match) throw new Error("missing YAML frontmatter: the file must start with a `---` block");
  const doc = parseDocument(match[1]!, { schema: "core", uniqueKeys: true, strict: true, prettyErrors: true });
  const problems = [...doc.errors, ...doc.warnings];
  if (problems.length > 0) throw new Error(`invalid YAML frontmatter: ${problems.map((p) => p.message).join("; ")}`);
  return { data: doc.toJS({ maxAliasCount: 0 }) as unknown, body: text.slice(match[0].length) };
}

/** Every public text of a parsed post or hub: title, description, summary items, FAQ, body (ids, dates and URLs left out). */
export function publicText(fm: Record<string, unknown>, body: string): string {
  const strings: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 5) return;
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (!/^(?:url|sourceUrl|retrievedAt|publishedAt|updatedAt|lang|slug|translationKey|company|companies|models|topics|type|image)$/.test(k)) walk(x, depth + 1);
      }
    }
  };
  walk(fm, 0);
  return `${strings.join("\n")}\n${body}`;
}

/** Like splitFrontmatter, but null instead of throwing (and null when the value is not a mapping). */
export function readFrontmatter(source: string): { data: Record<string, unknown>; body: string } | null {
  try {
    const { data, body } = splitFrontmatter(source);
    return data && typeof data === "object" && !Array.isArray(data) ? { data: data as Record<string, unknown>, body } : null;
  } catch {
    return null;
  }
}
