import { parseMdxTree } from "./mdx-parse";
import { checkFigureElement, FIGURE_COMPONENTS, isFigureName, type FigureUse, type MdNode } from "./figures/spec";

/**
 * MDX safety gate.
 *
 * Posts are written by an LLM, so the body is treated as untrusted-ish input.
 * Only plain Markdown (+ GFM) and a fixed allowlist of JSX elements with
 * literal attribute values are accepted. Everything else is a hard error, so
 * nothing executable ever reaches the MDX compiler:
 *
 * - `import` / `export` (mdxjsEsm)                       -> error
 * - `{expression}` in text or blocks (comments allowed)  -> error
 * - JSX elements not in the allowlist (e.g. `<script>`)  -> error
 * - spread attributes `{...x}`                           -> error
 * - attribute expressions that are not JSON-like literals -> error
 * - event handlers, `style`, `ref`, `dangerouslySetInnerHTML` -> error
 * - `javascript:`/`data:`/other non-http(s) URLs         -> error
 * - `# h1` headings (the page renders the title as h1)   -> error
 * - figure components (figures/spec.ts) with anything but their own plain-string props,
 *   or with the wrong children (entity figures: none; data figures: one Markdown table) -> error
 */

/** Custom components a post may use. The caller of `<PostBody>` must supply each one it needs. */
export const ALLOWED_MDX_COMPONENTS = ["KeyTakeaways", "DataTable", "Callout", ...FIGURE_COMPONENTS] as const;

/** Lowercase HTML elements a post may write as JSX. Prefer Markdown syntax for everything else. */
export const ALLOWED_MDX_INTRINSIC_ELEMENTS = [
  "abbr",
  "br",
  "kbd",
  "mark",
  "small",
  "sub",
  "sup",
] as const;

export type AllowedMdxComponent = (typeof ALLOWED_MDX_COMPONENTS)[number];

const ALLOWED_ELEMENTS = new Set<string>([
  ...ALLOWED_MDX_COMPONENTS,
  ...ALLOWED_MDX_INTRINSIC_ELEMENTS,
]);

const FORBIDDEN_ATTRIBUTES = new Set(["style", "ref", "key", "dangerouslysetinnerhtml"]);
const URL_ATTRIBUTES = new Set(["href", "src", "cite", "action", "formaction", "poster", "srcset"]);

export interface MdxIssue {
  message: string;
  /** 1-based line in the MDX body (add the frontmatter offset for file lines). */
  line?: number;
  column?: number;
}

export interface MdxAnalysis {
  issues: MdxIssue[];
  wordCount: number;
  /** Allowlisted custom components the body uses (caller must provide them). */
  componentsUsed: string[];
  /** Figure components with a sound structure (entity and source checks happen in the content check). */
  figures: FigureUse[];
}

/* Minimal structural types so we don't depend on @types/mdast directly. */
interface Point {
  line: number;
  column: number;
}
interface AstNode {
  type: string;
  children?: AstNode[];
  value?: string;
  depth?: number;
  url?: string;
  name?: string | null;
  attributes?: AstNode[];
  data?: { estree?: EsNode | null };
  position?: { start: Point };
}
interface EsNode {
  type: string;
  [key: string]: unknown;
}

// Same syntax extensions as the compile pipeline (MDX + GFM), parse only: mdx-parse.ts (shared, cached).

/** True for relative URLs, fragments and http(s)/mailto URLs. */
export function isSafeUrl(raw: string): boolean {
  // Browsers ignore control chars and whitespace inside the scheme; do the same.
  const url = raw.replace(/[\u0000- \u007f]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (!scheme) return true;
  return ["http", "https", "mailto"].includes(scheme[1].toLowerCase());
}

function isLiteralExpression(node: EsNode | undefined | null): boolean {
  if (!node) return false;
  switch (node.type) {
    case "Literal":
      return !("regex" in node && node.regex);
    case "TemplateLiteral":
      return (node.expressions as unknown[]).length === 0;
    case "UnaryExpression":
      return (
        (node.operator === "-" || node.operator === "+") &&
        (node.argument as EsNode).type === "Literal" &&
        typeof (node.argument as EsNode).value === "number"
      );
    case "ArrayExpression":
      return (node.elements as (EsNode | null)[]).every((el) => isLiteralExpression(el));
    case "ObjectExpression":
      return (node.properties as EsNode[]).every(
        (p) =>
          p.type === "Property" &&
          p.kind === "init" &&
          !p.computed &&
          !p.method &&
          !p.shorthand &&
          ((p.key as EsNode).type === "Identifier" || (p.key as EsNode).type === "Literal") &&
          isLiteralExpression(p.value as EsNode),
      );
    default:
      return false;
  }
}

function isEmptyProgram(estree: EsNode | null | undefined): boolean {
  return !!estree && Array.isArray(estree.body) && estree.body.length === 0;
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Parses an MDX body (without frontmatter) and reports disallowed constructs. */
export function analyzeMdx(body: string): MdxAnalysis {
  const issues: MdxIssue[] = [];
  let tree: AstNode;
  try {
    tree = parseMdxTree(body) as AstNode;
  } catch (error) {
    const e = error as { reason?: string; message?: string; line?: number; column?: number };
    issues.push({
      message:
        `MDX syntax error: ${e.reason ?? e.message}. ` +
        "Hint: a literal `{`, `}` or `<` in prose must be escaped as `\\{`, `\\}` or `&lt;`.",
      line: e.line ?? undefined,
      column: e.column ?? undefined,
    });
    return { issues, wordCount: 0, componentsUsed: [], figures: [] };
  }

  let wordCount = 0;
  const componentsUsed = new Set<string>();
  const figures: FigureUse[] = [];
  const at = (node: AstNode) => ({
    line: node.position?.start.line,
    column: node.position?.start.column,
  });

  const visit = (node: AstNode) => {
    switch (node.type) {
      case "text":
      case "inlineCode":
        wordCount += countWords(node.value ?? "");
        break;
      case "mdxjsEsm":
        issues.push({ message: "`import`/`export` statements are not allowed in posts", ...at(node) });
        break;
      case "mdxFlowExpression":
      case "mdxTextExpression":
        if (!isEmptyProgram(node.data?.estree)) {
          issues.push({
            message: `JavaScript expressions are not allowed in posts: \`{${(node.value ?? "").trim()}}\`. Escape literal braces as \`\\{\``,
            ...at(node),
          });
        }
        break;
      case "heading":
        if (node.depth === 1) {
          issues.push({
            message: "`# h1` headings are not allowed in the body; the page renders the title as h1. Use `##`",
            ...at(node),
          });
        }
        break;
      case "link":
      case "image":
      case "definition":
        if (node.url && !isSafeUrl(node.url)) {
          issues.push({ message: `unsafe URL \`${node.url}\` (only http(s), mailto and relative URLs)`, ...at(node) });
        }
        break;
      case "html":
        issues.push({ message: "raw HTML is not allowed", ...at(node) });
        break;
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement":
        checkJsxElement(node);
        break;
    }
    node.children?.forEach(visit);
  };

  const checkJsxElement = (node: AstNode) => {
    const name = node.name;
    if (name == null) return; // fragment <>...</>
    if (!ALLOWED_ELEMENTS.has(name)) {
      issues.push({
        message: `JSX element <${name}> is not allowed. Allowed: ${[...ALLOWED_ELEMENTS].join(", ")}`,
        ...at(node),
      });
      return;
    }
    if (/^[A-Z]/.test(name)) componentsUsed.add(name);
    if (isFigureName(name)) {
      // Figures take only plain-string props from their own schema (stricter than the generic rules below).
      const { errors, use } = checkFigureElement(node as unknown as MdNode);
      for (const message of errors) issues.push({ message, ...at(node) });
      if (use) figures.push(use);
      return;
    }
    for (const attr of node.attributes ?? []) {
      if (attr.type === "mdxJsxExpressionAttribute") {
        issues.push({ message: `spread/expression attributes are not allowed on <${name}>`, ...at(node) });
        continue;
      }
      const attrName = String(attr.name ?? "");
      const lower = attrName.toLowerCase();
      if (lower.startsWith("on") || FORBIDDEN_ATTRIBUTES.has(lower)) {
        issues.push({ message: `attribute \`${attrName}\` is not allowed on <${name}>`, ...at(node) });
        continue;
      }
      const value = attr.value as unknown;
      if (value == null) continue; // boolean attribute
      if (typeof value === "string") {
        if (URL_ATTRIBUTES.has(lower) && !isSafeUrl(value)) {
          issues.push({ message: `unsafe URL in \`${attrName}\` on <${name}>`, ...at(node) });
        }
        continue;
      }
      if (URL_ATTRIBUTES.has(lower)) {
        issues.push({ message: `\`${attrName}\` on <${name}> must be a plain string`, ...at(node) });
        continue;
      }
      const estree = (value as AstNode).data?.estree;
      const body = (estree?.body as EsNode[] | undefined) ?? [];
      const ok =
        body.length === 1 &&
        body[0].type === "ExpressionStatement" &&
        isLiteralExpression(body[0].expression as EsNode);
      if (!ok) {
        issues.push({
          message: `attribute \`${attrName}\` on <${name}> must be a string or a JSON-like literal (no variables, calls or templates with expressions)`,
          ...at(node),
        });
      }
    }
  };

  visit(tree);
  return { issues, wordCount, componentsUsed: [...componentsUsed].sort(), figures };
}
