import { parseDocument } from "yaml";

export interface SplitFrontmatter {
  /** Parsed YAML value (usually an object). */
  data: unknown;
  /** MDX body after the closing `---`. */
  body: string;
  /** Number of lines before the body (to map body line numbers back to the file). */
  bodyLineOffset: number;
}

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Splits `---` YAML frontmatter from an MDX file and parses it.
 *
 * Uses the `yaml` package with the YAML 1.2 core schema: no custom tags, no
 * code-executing engines (unlike gray-matter's `---js`), duplicate keys are an
 * error, and dates stay strings (validated by the zod schema).
 */
export function splitFrontmatter(source: string): SplitFrontmatter {
  const text = source.replace(/^\uFEFF/, "");
  const match = FRONTMATTER.exec(text);
  if (!match) {
    throw new Error("missing YAML frontmatter: the file must start with a `---` block");
  }
  const doc = parseDocument(match[1], {
    schema: "core",
    uniqueKeys: true,
    strict: true,
    prettyErrors: true,
  });
  // Treat warnings (e.g. unknown `!!tags`) as errors too.
  const problems = [...doc.errors, ...doc.warnings];
  if (problems.length > 0) {
    throw new Error(`invalid YAML frontmatter: ${problems.map((p) => p.message).join("; ")}`);
  }
  const data = doc.toJS({ maxAliasCount: 0 }) as unknown;
  const consumed = match[0];
  return {
    data,
    body: text.slice(consumed.length),
    bodyLineOffset: consumed.split("\n").length - 1,
  };
}
