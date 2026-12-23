import { evaluate } from "@mdx-js/mdx";
import type { MDXContent } from "mdx/types";
import * as jsxRuntime from "react/jsx-runtime";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import type { Lang } from "./config";
import { rehypeEntityLinks, type EntityLinkOptions } from "./entity-links";
import { analyzeMdx } from "./mdx-safety";
import { isDataFigure, mdTableRows, type MdNode } from "./figures/spec";

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/**
 * Adds `rel="noopener noreferrer"` to absolute http(s) links (no nofollow).
 * Internal links should be written as root-relative paths (`/blog/...`).
 */
export function rehypeExternalLinks() {
  return (tree: HastNode) => {
    const walk = (node: HastNode) => {
      if (node.type === "element" && node.tagName === "a") {
        const href = node.properties?.href;
        if (typeof href === "string" && /^https?:\/\//i.test(href)) {
          node.properties = { ...node.properties, rel: ["noopener", "noreferrer"] };
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

/**
 * GFM column alignment as `data-align="left|center|right"` on `th`/`td`
 * (styled in globals.css) instead of the default inline
 * `style="text-align:..."`, so the export needs no `style-src-attr
 * 'unsafe-inline'` in its Content-Security-Policy.
 */
export function rehypeTableAlign() {
  return (tree: HastNode) => {
    const walk = (node: HastNode) => {
      if (node.type === "element" && (node.tagName === "td" || node.tagName === "th") && node.properties) {
        const { align, ...rest } = node.properties;
        if (align !== undefined) {
          node.properties = typeof align === "string" && /^(left|center|right)$/.test(align) ? { ...rest, dataAlign: align } : rest;
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

/**
 * Data figures (`<BarChart>`, `<RangeChart>`, `<LineChart>`) wrap a Markdown table: this hands the
 * table's cells to the component as a JSON string prop `data` (header row first), so the chart is
 * drawn from exactly the numbers the reader sees in the table. Runs after the safety gate, which
 * rejects a `data` prop written by an author.
 */
export function remarkFigureData() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (node.type === "mdxJsxFlowElement" && node.name && isDataFigure(node.name)) {
        const table = node.children?.find((c) => c.type === "table");
        if (table) {
          node.attributes = [...(node.attributes ?? []), { type: "mdxJsxAttribute", name: "data", value: JSON.stringify(mdTableRows(table)) }];
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

const FOOTNOTE_LABELS: Record<Lang, { label: string; backLabel: string }> = {
  en: { label: "Footnotes", backLabel: "Back to reference" },
  tr: { label: "Dipnotlar", backLabel: "Referansa dön" },
};

/**
 * Compiles an MDX body (frontmatter already removed) to a component.
 * `entityLinks` turns the first mention of each tracked company and model
 * into a link (rules in entity-links.ts); without it the body renders as written.
 *
 * Re-runs the safety gate first and throws if it fails, so `evaluate` only
 * ever sees Markdown + allowlisted JSX with literal props.
 */
export async function compileMdx(
  body: string,
  lang: Lang,
  label = "post",
  options: { entityLinks?: EntityLinkOptions } = {},
): Promise<MDXContent> {
  const { issues } = analyzeMdx(body);
  if (issues.length > 0) {
    const lines = issues.map((i) => `  - ${i.line ? `line ${i.line}: ` : ""}${i.message}`);
    throw new Error(`Refusing to compile unsafe/invalid MDX in ${label}:\n${lines.join("\n")}`);
  }
  const labels = FOOTNOTE_LABELS[lang];
  const { default: Content } = await evaluate(body, {
    ...jsxRuntime,
    format: "mdx",
    development: false,
    remarkPlugins: [remarkGfm, remarkFigureData],
    rehypePlugins: [rehypeSlug, [rehypeEntityLinks, options.entityLinks], rehypeExternalLinks, rehypeTableAlign],
    remarkRehypeOptions: {
      footnoteLabel: labels.label,
      footnoteBackLabel: labels.backLabel,
    },
  });
  return Content;
}
