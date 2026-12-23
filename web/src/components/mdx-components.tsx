import type { ComponentProps } from "react";
import type { MDXComponents } from "mdx/types";
import type { AllowedMdxComponent } from "@/lib/content/mdx-safety";
import type { PostSource } from "@/lib/content/schemas";
import { getFigureComponents } from "./charts/mdx-figures";
import { getDictionary, type Lang } from "@/lib/i18n";
import { Callout } from "./Callout";
import { DataTable, type DataColumn } from "./DataTable";
import { KeyTakeaways } from "./KeyTakeaways";

/*
 * Maps MDX output to the design system, for `<PostBody components={...}>`.
 * Render the body inside `<Prose>`: plain Markdown elements (p, h2, lists,
 * blockquote, code...) are styled by the `.prose` rules in globals.css, so
 * only elements that need structure, not just styling, are mapped here.
 *
 * Custom components a post may use (allowlist in lib/content/mdx-safety.ts),
 * with the prop names authors must write:
 *
 *   <KeyTakeaways title="..." items={["...", "..."]} />      title optional
 *   <DataTable caption="..." columns={[{ key: "model", label: "Model" },
 *              { key: "in", label: "Input / 1M", numeric: true }]}
 *              rows={[{ model: "...", in: "$1.00" }]} />
 *   <Callout title="...">Markdown content</Callout>          title optional
 *
 * plus the figure components (charts), documented in docs/figures.md.
 */

function invalid(component: string, message: string): never {
  throw new Error(`MDX <${component}>: ${message}`);
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** GFM table in the approved DataTable look, scrolling inside its own focusable region. */
function MdxTable({ label, className, ...props }: ComponentProps<"table"> & { label: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="not-prose relative max-w-full overflow-x-auto font-sans">
      <table
        {...props}
        className={
          "w-full min-w-[480px] text-left text-base tabular-nums " +
          "[&_thead]:text-sm [&_thead]:text-soft [&_thead_tr]:border-b [&_thead_tr]:border-neutral-300 " +
          "[&_tbody]:divide-y [&_tbody]:divide-line [&_th]:py-3 [&_th]:font-medium [&_td]:py-3 " +
          "[&_tr>*:not(:last-child)]:pr-4 [&_a]:underline [&_a]:underline-offset-4 [&_code]:text-sm " +
          (className ?? "")
        }
      />
    </div>
  );
}

/** Fenced code block: a keyboard-focusable, named scroll region. */
function MdxPre({ label, ...props }: ComponentProps<"pre"> & { label: string }) {
  return <pre {...props} tabIndex={0} role="region" aria-label={label} />;
}

/**
 * Component map for one language (labels for accessible names and defaults come from the dictionary).
 * `sources`: the post's frontmatter sources, so data figures can name the source they cite.
 */
export function getMdxComponents(lang: Lang, options: { sources?: readonly PostSource[] } = {}): MDXComponents {
  const t = getDictionary(lang);
  const custom: Record<AllowedMdxComponent, MDXComponents[string]> = {
    // Figures (charts): docs/figures.md; props and checks in lib/content/figures/spec.ts.
    ...getFigureComponents(lang, options.sources),
    KeyTakeaways({ title, items }: { title?: string; items?: unknown }) {
      if (!isStringArray(items) || items.length === 0) invalid("KeyTakeaways", "`items` must be a non-empty array of strings");
      return <KeyTakeaways title={title ?? t.post.shortVersion} items={items} />;
    },
    DataTable({ caption, columns, rows }: { caption?: unknown; columns?: unknown; rows?: unknown }) {
      if (typeof caption !== "string") invalid("DataTable", "`caption` must be a string");
      const cols = columns as DataColumn[];
      if (!Array.isArray(cols) || cols.length === 0 || !cols.every((c) => typeof c?.key === "string" && typeof c?.label === "string")) {
        invalid("DataTable", "`columns` must be a non-empty array of { key, label, numeric? }");
      }
      if (!Array.isArray(rows) || !rows.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
        invalid("DataTable", "`rows` must be an array of objects keyed by column key");
      }
      return <DataTable caption={caption} columns={cols} rows={rows as Record<string, string>[]} />;
    },
    Callout,
  };
  return {
    ...custom,
    pre: (props: ComponentProps<"pre">) => <MdxPre label={t.post.codeLabel} {...props} />,
    table: (props: ComponentProps<"table">) => <MdxTable label={t.post.tableLabel} {...props} />,
  };
}
