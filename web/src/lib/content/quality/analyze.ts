import { parseMdxTree } from "../mdx-parse";
import { isDataFigure, isFigureName } from "../figures/spec";
import { countWords } from "./text";

/**
 * Structural view of an MDX post body, built once per post and shared by all
 * rules. Pure: depends only on the body text (plus the frontmatter line offset
 * so reported lines are file lines).
 */

export interface Heading {
  depth: number;
  text: string;
  line: number;
}

export interface Section {
  heading: Heading;
  /** Number of content nodes directly under the heading (paragraphs, lists, tables, ...). */
  contentNodes: number;
  words: number;
  hasSubsection: boolean;
}

export type BlockKind = "paragraph" | "listItem" | "tableRow" | "heading" | "callout" | "footnote";

/** A unit of prose that pattern rules scan, with what is needed to scope a claim to it. */
export interface TextBlock {
  kind: BlockKind;
  text: string;
  line: number;
  inQuote: boolean;
  /** Has an external link or footnote reference (a citation in the same paragraph). */
  hasCitation: boolean;
  /** Cells for table rows. */
  cells?: string[];
  /** `text` without inline code spans (`gpt-4o-2024-08-06`), for rules about prose style. */
  prose: string;
}

export interface TableInfo {
  source: "gfm" | "DataTable";
  line: number;
  columns: number;
  dataRows: number;
  header: string[];
  rows: string[][];
  /** All text of the table (header + cells). */
  text: string;
  /** Data cells with their link targets appended (GFM tables): two cells reading "pricing page" that link to different pages differ here. */
  cellKeys?: string[][];
}

export interface ListInfo {
  ordered: boolean;
  line: number;
  items: { text: string; line: number }[];
}

export interface LinkInfo {
  url: string;
  text: string;
  line: number;
}

export interface BodyAnalysis {
  headings: Heading[];
  sections: Section[];
  /** First paragraph before the first heading. */
  lead: { text: string; words: number; line: number } | null;
  blocks: TextBlock[];
  tables: TableInfo[];
  lists: ListInfo[];
  links: LinkInfo[];
  strongSpans: { text: string; line: number }[];
  codeBlocks: { value: string; line: number }[];
  /** Prose words outside code (headings, paragraphs, lists, table cells). */
  proseWords: number;
  /** Plain text of all prose blocks, newline separated. */
  proseText: string;
  hasFootnotes: boolean;
  /** Figure components (charts). Only posts whose figures passed the content check reach the gate. */
  figures: { name: string; line: number }[];
}

interface Pt {
  line: number;
}
interface Node {
  type: string;
  children?: Node[];
  value?: string;
  depth?: number;
  url?: string;
  ordered?: boolean;
  name?: string | null;
  attributes?: Node[];
  data?: { estree?: EsNode | null };
  position?: { start: Pt };
}
interface EsNode {
  type: string;
  [k: string]: unknown;
}

/** The shared, cached parse (../mdx-parse.ts; the safety check reads the same tree). */
function parse(body: string): Node | null {
  try {
    return parseMdxTree(body) as Node;
  } catch {
    return null; // MDX syntax errors are reported by the safety gate
  }
}

/** Link targets inside an inline subtree. */
function linkTargets(node: Node, out: string[] = []): string[] {
  if (node.type === "link" && node.url) out.push(node.url);
  node.children?.forEach((c) => linkTargets(c, out));
  return out;
}

/** Plain text of an inline subtree (code blocks excluded by the caller); `noCode`: inline code spans left out. */
function inlineText(node: Node, noCode = false): string {
  switch (node.type) {
    case "text":
      return node.value ?? "";
    case "inlineCode":
      return noCode ? " " : (node.value ?? "");
    case "break":
      return " ";
    case "image":
    case "footnoteReference":
    case "mdxjsEsm":
    case "mdxFlowExpression":
    case "mdxTextExpression":
      return "";
    default:
      return (node.children ?? []).map((c) => inlineText(c, noCode)).join("");
  }
}

function literalsOf(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  const n = node as EsNode;
  if (n.type === "Literal") {
    if (typeof n.value === "string" || typeof n.value === "number") out.push(String(n.value));
    return;
  }
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach((x) => literalsOf(x, out));
    else if (v && typeof v === "object") literalsOf(v, out);
  }
}

function attrExpression(node: Node, name: string): EsNode | null {
  const attr = (node.attributes ?? []).find((a) => a.type === "mdxJsxAttribute" && (a as unknown as { name: string }).name === name);
  const value = (attr as unknown as { value?: Node } | undefined)?.value;
  const body = value?.data?.estree?.body as EsNode[] | undefined;
  const stmt = body?.[0];
  return stmt && stmt.type === "ExpressionStatement" ? (stmt.expression as EsNode) : null;
}

function stringAttr(node: Node, name: string): string | null {
  const attr = (node.attributes ?? []).find((a) => a.type === "mdxJsxAttribute" && (a as unknown as { name: string }).name === name);
  const value = (attr as unknown as { value?: unknown } | undefined)?.value;
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null;
}

export function analyzeBody(body: string, lineOffset = 0): BodyAnalysis {
  const empty: BodyAnalysis = {
    figures: [],
    headings: [],
    sections: [],
    lead: null,
    blocks: [],
    tables: [],
    lists: [],
    links: [],
    strongSpans: [],
    codeBlocks: [],
    proseWords: 0,
    proseText: "",
    hasFootnotes: false,
  };
  const tree = parse(body);
  if (!tree) return empty;
  const a = empty;
  const L = (n: Node) => (n.position?.start.line ?? 0) + lineOffset;
  const proseParts: string[] = [];

  const scanInline = (node: Node, state: { cited: boolean }) => {
    if (node.type === "link") {
      const url = node.url ?? "";
      a.links.push({ url, text: inlineText(node), line: L(node) });
      if (/^https?:\/\//i.test(url)) state.cited = true;
    } else if (node.type === "footnoteReference") {
      state.cited = true;
      a.hasFootnotes = true;
    } else if (node.type === "strong") {
      a.strongSpans.push({ text: inlineText(node), line: L(node) });
    }
    node.children?.forEach((c) => scanInline(c, state));
  };

  const addBlock = (kind: BlockKind, node: Node, inQuote: boolean) => {
    const state = { cited: false };
    scanInline(node, state);
    const text = inlineText(node).replace(/\s+/g, " ").trim();
    if (!text) return;
    a.blocks.push({ kind, text, line: L(node), inQuote, hasCitation: state.cited, prose: inlineText(node, true).replace(/\s+/g, " ").trim() });
    proseParts.push(text);
    a.proseWords += countWords(text);
  };

  /** Visits a flow node (paragraph, list, table, ...) collecting blocks. */
  const flow = (node: Node, inQuote: boolean) => {
    switch (node.type) {
      case "paragraph":
        addBlock("paragraph", node, inQuote);
        break;
      case "heading": {
        addBlock("heading", node, inQuote);
        break;
      }
      case "blockquote":
        node.children?.forEach((c) => flow(c, true));
        break;
      case "list": {
        const items: ListInfo["items"] = [];
        for (const item of node.children ?? []) {
          const first = (item.children ?? []).find((c) => c.type === "paragraph");
          if (first) items.push({ text: inlineText(first).replace(/\s+/g, " ").trim(), line: L(first) });
          item.children?.forEach((c) => flow(c, inQuote));
          // Re-tag the paragraph blocks just added for this item as list items.
        }
        a.lists.push({ ordered: !!node.ordered, line: L(node), items });
        break;
      }
      case "listItem":
        node.children?.forEach((c) => flow(c, inQuote));
        break;
      case "table": {
        const rows = (node.children ?? []).map((tr) =>
          (tr.children ?? []).map((td) => inlineText(td).replace(/\s+/g, " ").trim()),
        );
        const [header = [], ...data] = rows;
        const columns = Math.max(header.length, ...data.map((r) => r.length), 0);
        a.tables.push({
          source: "gfm",
          line: L(node),
          columns,
          dataRows: data.length,
          header,
          rows: data,
          text: rows.map((r) => r.join(" | ")).join("\n"),
          cellKeys: (node.children ?? []).slice(1).map((tr, i) =>
            (tr.children ?? []).map((td, j) => [data[i]![j] ?? "", ...linkTargets(td)].join(" ")),
          ),
        });
        (node.children ?? []).forEach((tr, i) => {
          const state = { cited: false };
          scanInline(tr, state);
          const cells = rows[i]!;
          const text = cells.join(" | ");
          if (i === 0) {
            proseParts.push(text);
            a.proseWords += countWords(text);
            return; // header row is not scanned for claims
          }
          const prose = (tr.children ?? []).map((td) => inlineText(td, true).replace(/\s+/g, " ").trim()).join(" | ");
          a.blocks.push({ kind: "tableRow", text, line: L(tr), inQuote, hasCitation: state.cited, cells, prose });
          proseParts.push(text);
          a.proseWords += countWords(text);
        });
        break;
      }
      case "code": {
        a.codeBlocks.push({ value: node.value ?? "", line: L(node) });
        break;
      }
      case "footnoteDefinition":
        a.hasFootnotes = true;
        node.children?.forEach((c) => {
          if (c.type === "paragraph") {
            const state = { cited: false };
            scanInline(c, state);
            const text = inlineText(c).replace(/\s+/g, " ").trim();
            if (text) {
              a.blocks.push({ kind: "footnote", text, line: L(c), inQuote, hasCitation: true, prose: inlineText(c, true).replace(/\s+/g, " ").trim() });
              proseParts.push(text);
              a.proseWords += countWords(text);
            }
          }
        });
        break;
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement": {
        if (node.name === "DataTable") {
          const cols = attrExpression(node, "columns");
          const rowsExpr = attrExpression(node, "rows");
          const colEls = (cols?.elements as EsNode[] | undefined) ?? [];
          const rowEls = (rowsExpr?.elements as EsNode[] | undefined) ?? [];
          const header: string[] = [];
          const rows: string[][] = [];
          for (const c of colEls) {
            const lit: string[] = [];
            const props = (c?.properties as EsNode[] | undefined) ?? [];
            for (const p of props) {
              const key = (p.key as EsNode | undefined);
              const keyName = key?.type === "Identifier" ? (key.name as string) : String((key as EsNode | undefined)?.value ?? "");
              if (keyName === "label") literalsOf(p.value, lit);
            }
            header.push(lit.join(" "));
          }
          for (const r of rowEls) {
            const cells: string[] = [];
            for (const p of ((r?.properties as EsNode[] | undefined) ?? [])) literalsOf(p.value, cells);
            rows.push(cells);
          }
          a.tables.push({
            source: "DataTable",
            line: L(node),
            columns: colEls.length,
            dataRows: rowEls.length,
            header,
            rows,
            text: [header.join(" | "), ...rows.map((r) => r.join(" | "))].join("\n"),
          });
          for (const r of rows) {
            const text = r.join(" | ");
            a.blocks.push({ kind: "tableRow", text, line: L(node), inQuote, hasCitation: false, cells: r, prose: text });
            proseParts.push(text);
            a.proseWords += countWords(text);
          }
        } else if (node.name === "Callout") {
          node.children?.forEach((c) => flow(c, inQuote));
        } else if (node.name && isFigureName(node.name)) {
          // A figure is an original contribution (originality rule). A data figure's table is an
          // ordinary table: its rows are scanned like any other (price contradictions, claims), and
          // its caption is scanned as prose.
          a.figures.push({ name: node.name, line: L(node) });
          const caption = stringAttr(node, "caption");
          if (caption) {
            a.blocks.push({ kind: "paragraph", text: caption, line: L(node), inQuote, hasCitation: isDataFigure(node.name), prose: caption });
            proseParts.push(caption);
          }
          if (isDataFigure(node.name)) node.children?.forEach((c) => flow(c, inQuote));
        }
        break;
      }
      default:
        break;
    }
  };

  // Sections and the lead come from the top level only.
  let current: Section | null = null;
  let leadFound = false;
  for (const node of tree.children ?? []) {
    if (node.type === "heading") {
      const h: Heading = { depth: node.depth ?? 2, text: inlineText(node).replace(/\s+/g, " ").trim(), line: L(node) };
      a.headings.push(h);
      if (current && h.depth > current.heading.depth) current.hasSubsection = true;
      current = { heading: h, contentNodes: 0, words: 0, hasSubsection: false };
      a.sections.push(current);
      flow(node, false);
      continue;
    }
    if (node.type === "mdxjsEsm" || node.type === "mdxFlowExpression") continue;
    const before = a.proseWords;
    flow(node, false);
    if (current) {
      current.contentNodes++;
      current.words += a.proseWords - before;
    } else if (!leadFound && node.type === "paragraph") {
      const text = inlineText(node).replace(/\s+/g, " ").trim();
      if (text) {
        a.lead = { text, words: countWords(text), line: L(node) };
        leadFound = true;
      }
    }
  }
  // A section directly followed by a deeper heading counts as having a subsection (set while walking);
  // sections whose parent heading is followed by a *shallower or equal* heading with no content are empty.
  a.proseText = proseParts.join("\n");
  return a;
}
